"""The server answers what the command line prints, and survives what it is asked."""

import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from workbench import dashboards, run
from workbench.serve import create_app


@pytest.fixture
def client(solved) -> Iterator[TestClient]:
    """A server over the solved pathway. It solves nothing itself, because the runs are every test's."""
    project, runs = solved
    with TestClient(create_app(project.root, runs), base_url='http://localhost') as client:
        yield client


@pytest.fixture
def fresh(pathway, tmp_path: Path) -> Iterator[tuple[TestClient, Path]]:
    """A server over a pathway of its own with nothing solved, and that project's folder."""
    root = pathway({}).root
    with TestClient(create_app(root, tmp_path / 'runs'), base_url='http://localhost') as client:
        yield client, root


def settled(client: TestClient, job: int, *, state: str | None = None) -> dict:
    """The job once it is in *state*, or once it has ended."""
    for _ in range(300):
        found = next(one for one in client.get('/api/jobs').json() if one['id'] == job)
        if found['state'] == state or (state is None and found['ended']):
            return found
        time.sleep(0.1)
    raise AssertionError(f'job {job} is still {found["state"]} after 30 seconds')


def states(client: TestClient) -> dict[str, str]:
    return {one['scenario']: one['state'] for one in client.get('/api/status').json()}


@pytest.mark.parametrize(
    'path',
    [
        'project', 'check', 'status', 'runs', 'jobs', 'dashboards/pathway', 'dashboards/dispatch?year=2045',
        'compare?one=base&other=no_new_gas', 'model/no_new_gas', 'entries', 'figures', 'changes', 'changes?since=main',
        'dashboards/overview', 'differences', 'differences?case=nope',
    ],
)  # fmt: skip
def test_every_page_is_answered(client, path: str):
    assert client.get(f'/api/{path}').status_code == 200


def test_the_differences_are_those_of_the_cases_asked_for(client):
    found = client.get('/api/differences?case=no_new_gas&case=base').json()
    assert found['first'] == 'base', 'whichever is asked for first'
    assert list(found['others']) == ['no_new_gas']
    opex = next(one for one in found['others']['no_new_gas']['quantities'] if one['tile']['show'] == 'expression.opex')
    assert (opex['at'], opex['after'] < opex['before']) == ({'generator': 'gas'}, True)
    assert client.get('/api/differences?case=base').json() == {'first': 'base', 'others': {}}
    assert list(client.get('/api/differences').json()['others']) == [
        'carbon_cap',
        'cheap_solar',
        'high_demand',
        'no_new_gas',
    ]


def test_a_project_that_names_no_figures_has_the_objective(dispatch, tmp_path: Path):
    root = dispatch({}).root
    with TestClient(create_app(root, tmp_path / 'runs'), base_url='http://localhost') as client:
        settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'])
        found = client.get('/api/figures').json()
    assert (found['rows'], found['note']) == (
        [{'scenario': 'base', 'objective': 3620}],
        'The objective of each scenario.',
    )


def test_a_tile_is_drawn_and_kept_on_a_board(fresh):
    client, _ = fresh
    settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'])
    tile = {'title': 'CO2', 'show': 'emissions', 'mark': 'line', 'x': 'year', 'at': {'scenario': 'base'}}
    drawn = client.post('/api/tile', json={'tile': tile}).json()
    assert (len(drawn['rows']), drawn['columns']) == (4, {'year': 'number', 'value': 'number'}), 'a row a year'
    run = client.get('/api/runs').json()[0]['run']
    again = client.post(
        '/api/tile', json={'tile': tile | {'at': {}, 'color': 'scenario'}, 'cases': {'now': run}}
    ).json()
    assert {row['scenario'] for row in again['rows']} == {'now'}
    board = {'digest': None, 'title': 'Mine', 'tiles': [{'tile': tile}]}
    saved = client.put('/api/dashboards/mine', json=board).json()
    kept = client.get('/api/dashboards/mine').json()
    assert kept['tiles'][0]['rows'] == drawn['rows']
    refused = client.put('/api/dashboards/mine', json=board)
    assert refused.status_code == 422 and 'exists already' in refused.json()['problems'][0]
    assert saved == {'digest': kept['digest']}, 'what the next change of the file is saved over'
    assert client.put('/api/dashboards/mine', json=board | saved | {'title': 'My own'}).is_success
    assert client.get('/api/project').json()['dashboards']['mine'] == 'My own'


def test_the_model_is_read_changed_and_saved(fresh):
    client, _ = fresh
    settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'])
    read = client.get('/api/model').json()
    text = read['text'].replace('p <= total * avail', 'p <= 0.9 * total * avail')
    saved = client.put('/api/model', json=read | {'text': text}).json()
    assert client.get('/api/model').json() == {'digest': saved['digest'], 'text': text}
    assert '0.9 * avail' in client.get('/api/model/base').json()['yaml'], 'every scenario starts from it'
    assert states(client)['base'] == 'changed', 'it was solved with the model before'
    refused = client.put('/api/model', json=read)
    assert refused.status_code == 422 and 'has changed' in refused.json()['problems'][0], 'the first text is no more'


def test_a_scenario_kept_from_the_page_is_one_like_the_others(fresh):
    client, _ = fresh
    assert client.put('/api/scenarios/mine', json={'levers': {'solar_cost': 1}}).status_code == 204
    assert states(client)['mine'] == 'unsolved'


def settled_digits(found: object) -> object:
    """*found* without row order and without the last digits, which DuckDB's threads leave open in a sum."""
    if isinstance(found, dict):
        return {key: settled_digits(value) for key, value in found.items()}
    if isinstance(found, list):
        return sorted(map(settled_digits, found), key=str)
    return float(f'{found:.9g}') if isinstance(found, float) else found


def test_requests_at_the_same_time_do_not_read_each_others_answers(client):
    """They shared DuckDB's own connection, and one read the tables of another's query."""
    paths = ['dashboards/pathway', 'dashboards/dispatch?year=2045', 'compare?one=base&other=high_demand', 'check'] * 4
    alone = {path: client.get(f'/api/{path}').json() for path in set(paths)}
    with ThreadPoolExecutor(8) as pool:
        together = list(pool.map(lambda path: client.get(f'/api/{path}'), paths))
    assert [answer.status_code for answer in together] == [200] * len(paths)
    for path, answer in zip(paths, together, strict=True):
        assert settled_digits(answer.json()) == settled_digits(alone[path]), f'{path} answers as it does alone'


def test_a_scenario_is_solved_and_then_changed(fresh):
    client, root = fresh
    assert set(states(client).values()) == {'unsolved'}
    job = client.post('/api/jobs', json={'scenario': 'base'}).json()
    ended = settled(client, job['id'])
    assert (ended['state'], len(ended['run'])) == ('done', 12), 'a solve ends in a run, named by 12 digits'
    assert states(client)['base'] == 'current'
    weather = root / 'data' / 'typical_day.csv'
    weather.write_text(weather.read_text().replace('winter,120.0', 'winter,121.0'))
    assert states(client)['base'] == 'changed'


def test_a_lever_moved_on_the_page_is_the_run_of_the_scenario_that_sets_it(solved, tmp_path: Path):
    """A browser has one kind of number, so it sends 1 for 1.0."""
    project, _ = solved
    with TestClient(create_app(project.root, tmp_path)) as client:
        job = client.post('/api/jobs', json={'scenario': 'cheap_solar', 'levers': {'solar_cost': 1}}).json()
        found = settled(client, job['id'])['run']
    known, solved_now = run(project, 'base', runs=tmp_path)
    assert (found, solved_now) == (known.run, False)


def test_a_solve_that_fails_says_why_and_the_next_one_runs(fresh):
    client, root = fresh
    broken = root / 'bindings' / 'cost.sql'
    text = broken.read_text()
    broken.write_text('select nope from raw.technology')
    failed = settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'])
    assert failed['state'] == 'failed' and 'bindings/cost.sql' in failed['error']
    broken.write_text(text)
    assert settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'])['state'] == 'done'


def test_a_cancelled_solve_leaves_nothing_and_the_next_one_runs(fresh, tmp_path: Path):
    """The binding of the first never returns, so only the cancel can end it."""
    client, root = fresh
    sql = root / 'bindings' / 'cost.sql'
    text = sql.read_text()
    sql.unlink()
    slow = root / 'bindings' / 'cost.py'
    slow.write_text('import time\n\ndef cost(raw, levers):\n    time.sleep(600)\n')
    running = client.post('/api/jobs', json={'scenario': 'base'}).json()['id']
    again = client.post('/api/jobs', json={'scenario': 'base'}).json()['id']
    assert again == running, 'the same question waits once'
    waiting = client.post('/api/jobs', json={'scenario': 'cheap_solar'}).json()['id']
    settled(client, running, state='running')
    client.delete(f'/api/jobs/{waiting}')
    client.delete(f'/api/jobs/{running}')
    slow.unlink()
    sql.write_text(text)
    assert settled(client, client.post('/api/jobs', json={'scenario': 'carbon_cap'}).json()['id'])['state'] == 'done'
    assert {settled(client, job)['state'] for job in (running, waiting)} == {'cancelled'}
    assert [one['asked'].keys() for one in client.get('/api/runs').json()] == [{'carbon_cap'}]


def test_what_a_killed_solve_wrote_is_cleared(fresh, tmp_path: Path):
    client, root = fresh
    (root / 'bindings' / 'existing.sql').unlink()
    (root / 'bindings' / 'existing.py').write_text(
        'import os, pathlib, time\n\ndef existing(raw, levers):\n'
        f'    pathlib.Path({str(tmp_path / "runs")!r}, f".solving-{{os.getpid()}}-x").mkdir(parents=True)\n'
        '    time.sleep(600)\n'
    )
    job = client.post('/api/jobs', json={'scenario': 'base'}).json()['id']
    until(lambda: any((tmp_path / 'runs').glob('.solving-*')))
    client.delete(f'/api/jobs/{job}')
    until(lambda: not any((tmp_path / 'runs').glob('.solving-*')))


def until(true) -> None:
    for _ in range(200):
        if true():
            return
        time.sleep(0.05)
    raise AssertionError('it did not happen within 10 seconds')


@pytest.mark.parametrize(
    ('asked', 'problem'),
    [
        pytest.param({'scenario': 'nope'}, 'scenarios/nope.yaml does not exist', id='no such scenario'),
        pytest.param({'scenario': 'base', 'levers': {'nope': 1}}, "no lever 'nope'", id='no such lever'),
        pytest.param({'scenario': 'base', 'levers': {'solar_cost': 'x'}}, 'Write a float', id='text for a number'),
        pytest.param(
            {'scenario': 'base', 'levers': {'co2_policy': 'x'}}, 'lets it be: none, tightening', id='no choice'
        ),
    ],
)
def test_what_cannot_run_is_refused_before_it_waits(client, asked: dict, problem: str):
    refused = client.post('/api/jobs', json=asked)
    assert refused.status_code == 422 and problem in refused.json()['problems'][0]
    assert client.get('/api/jobs').json() == [], 'nothing is queued'


def test_a_query_gets_its_first_rows_and_a_tile_its_problem(client):
    answer = client.post('/api/query', json={'sql': 'from p'}).json()
    assert (len(answer['rows']), answer['more']) == (1000, True), 'the page gets a thousand rows and is told of more'
    tile = {'title': 't', 'view': 'v', 'mark': 'bar', 'x': 'year', 'y': 'value'}
    answer = client.post('/api/query', json={'sql': 'from total', 'tile': tile}).json()
    assert 'several rows for year 2030' in answer['problem']


def test_a_number_json_has_no_word_for_is_text_and_every_other_is_a_number(client):
    """A decimal, which is what DuckDB makes of ``1.5``, came as text and could not be drawn."""
    rows = client.post('/api/query', json={'sql': "select 'inf'::double as a, -0.0::double as b, 1.5 as c"}).json()[
        'rows'
    ]
    assert str(rows) == "[{'a': 'inf', 'b': 0.0, 'c': 1.5}]", 'infinity is text, and a zero has no minus'


def test_a_query_that_takes_too_long_is_stopped(client, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr('workbench.serve.SECONDS', 0.5)
    refused = client.post('/api/query', json={'sql': 'select count(*) from range(100000000000) a, range(1000) b'})
    assert refused.json() == {'problems': ['The query was stopped after 0.5 seconds']}


def test_a_page_elsewhere_cannot_reach_a_server_on_this_machine(solved):
    """A name an attacker points at this machine is refused, and so is a form, which needs no permission to be sent."""
    project, runs = solved
    with TestClient(create_app(project.root, runs, ['localhost']), base_url='http://localhost') as client:
        assert client.get('/api/project').status_code == 200
        assert client.get('/api/project', headers={'host': 'evil.example'}).status_code == 400
        form = {'content-type': 'text/plain'}
        assert client.post('/api/jobs', content='{"scenario": "base"}', headers=form).status_code == 422


def test_the_solve_ends_with_the_server(fresh):
    client, root = fresh
    (root / 'bindings' / 'cost.sql').unlink()
    (root / 'bindings' / 'cost.py').write_text('import time\n\ndef cost(raw, levers):\n    time.sleep(600)\n')
    settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'], state='running')
    client.__exit__(None, None, None)
    assert not [one for one in threading.enumerate() if one.name == 'workbench-solve'], 'no worker is left waiting'
    client.__enter__()


def test_a_board_is_drawn_again_only_once_its_files_or_the_runs_change(fresh, monkeypatch):
    client, root = fresh
    drawn, read = [], dashboards.read
    monkeypatch.setattr(dashboards, 'read', lambda *a, **k: drawn.append(a[1]) or read(*a, **k))

    def cost(query: str = '') -> tuple[list[dict], int]:
        before = len(drawn)
        tiles = client.get(f'/api/dashboards/pathway{query}').json()['tiles']
        return tiles[0]['rows'], len(drawn) - before

    settled(client, client.post('/api/jobs', json={'scenario': 'base'}).json()['id'])
    (first, times), again = cost(), cost()
    assert (len(first), times, again) == (1, 1, (first, 0)), 'the second visit has the same rows, and draws nothing'
    assert cost('?scenario=base') == (first, 1), 'another selection is another drawing'
    settled(client, client.post('/api/jobs', json={'scenario': 'no_new_gas'}).json()['id'])
    assert (len(cost()[0]), cost()[1]) == (2, 0), 'the new run is on the board at once'
    view = root / 'views' / 'headline.sql'
    view.write_text(view.read_text().replace('sum(', '2 * sum('))
    rows, times = cost()
    assert (times, rows[0]['cost'] / first[0]['cost']) == (1, pytest.approx(2)), 'and so is the edited view'
    (root / 'places').mkdir()
    (root / 'places' / 'generator.sql').write_text('select 1')
    assert cost()[1] == 1, 'and a place that is written, for the maps'
