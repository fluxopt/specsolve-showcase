"""A change is its files, the scenarios it reaches, and what it does to their results."""

import subprocess
from pathlib import Path

import pytest

from workbench import Project, changes, effects, run
from workbench.runs import find


def git(root: Path, *command: str) -> None:
    who = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
    subprocess.run(['git', *who, *command], cwd=root, check=True, capture_output=True)


@pytest.fixture
def committed(pathway) -> Path:
    """The pathway project in a folder of a repository of its own, all of it committed."""
    root = pathway({}).root
    git(root.parent, 'init', '-b', 'main')
    git(root.parent, 'add', 'pathway')
    git(root.parent, 'commit', '-m', 'start')
    return root


def test_nothing_changed(committed, tmp_path: Path):
    found = changes.read(Project(committed), tmp_path / 'runs')
    assert (found['files'], found['scenarios'], found['branch']) == ([], [], False)


def test_a_folder_outside_git_has_no_changes_to_tell(pathway, tmp_path: Path):
    assert changes.read(pathway({}), tmp_path / 'runs') is None


def test_a_lever_moved_reaches_its_scenario_alone(committed, tmp_path: Path):
    runs = tmp_path / 'runs'
    before, _ = run(Project(committed), 'cheap_solar', runs=runs)
    (committed / 'scenarios' / 'cheap_solar.yaml').write_text('levers: {solar_cost: 0.5}\n')
    (committed / 'scenarios' / 'new.yaml').write_text('levers: {solar_cost: 0.9}\n')
    (committed / 'scenarios' / 'high_demand.yaml').unlink()
    found = changes.read(Project(committed), runs)
    assert {file['path']: file['state'] for file in found['files']} == {
        'scenarios/cheap_solar.yaml': 'changed',
        'scenarios/high_demand.yaml': 'removed',
        'scenarios/new.yaml': 'added',
    }
    assert '+levers: {solar_cost: 0.5}' in found['files'][0]['diff']
    states = {one['scenario']: one for one in found['scenarios']}
    assert {name: one['state'] for name, one in states.items()} == {
        'cheap_solar': 'changed', 'new': 'added', 'high_demand': 'removed',
    }  # fmt: skip
    assert states['cheap_solar']['before'] == {'run': before.run, 'solved': True}
    assert states['cheap_solar']['now']['solved'] is False
    now, _ = run(Project(committed), 'cheap_solar', runs=runs)
    found = changes.read(Project(committed), runs)
    assert found['scenarios'][0]['now'] == {'run': now.run, 'solved': True}, (
        'the run that answers it is the one it names'
    )


def test_what_only_draws_reaches_no_scenario(committed, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """And no binding runs to find that out, which would take a second."""
    monkeypatch.setattr(changes, 'named', None)
    (committed / 'views' / 'headline.sql').write_text('select scenario from scenarios')
    found = changes.read(Project(committed), tmp_path / 'runs')
    assert ([file['path'] for file in found['files']], found['scenarios']) == (['views/headline.sql'], [])


def test_a_scenario_that_no_longer_loads_says_why(committed, tmp_path: Path):
    (committed / 'patches' / 'no_new_gas.yaml').unlink()
    (one,) = changes.read(Project(committed), tmp_path / 'runs')['scenarios']
    assert (one['scenario'], one['now']) == (
        'no_new_gas',
        {'problems': ['patches/no_new_gas.yaml does not exist, and a scenario names it']},
    )


def test_a_branch_is_compared_with_where_it_left_main(committed, tmp_path: Path):
    git(committed, 'checkout', '-b', 'mine')
    (committed / 'scenarios' / 'new.yaml').write_text('levers: {solar_cost: 0.9}\n')
    git(committed, 'add', '.')
    git(committed, 'commit', '-m', 'one more')
    project = Project(committed)
    assert changes.read(project, tmp_path / 'runs')['files'] == [], 'all of it is committed'
    found = changes.read(project, tmp_path / 'runs', 'main')
    assert ([file['path'] for file in found['files']], found['branch']) == (['scenarios/new.yaml'], True)


def test_the_effect_is_the_figures_and_what_moved_most(solved):
    project, runs = solved
    found = effects.read(project, runs, 'base', 'no_new_gas')
    figures = {row['scenario']: row['cost'] for row in found['figures'].to_dicts()}
    assert figures.keys() == {'one', 'other'} and figures['one'] < figures['other']
    moved = {one['table']: one for one in found['moved']}
    built = moved['primal.build']
    warehouse = {(row['year'], row['generator']): row['value'] for row in rows(project, runs, 'base', 'build')}
    after = {(row['year'], row['generator']): row['value'] for row in rows(project, runs, 'no_new_gas', 'build')}
    apart = {at: abs(after[at] - warehouse[at]) for at in after}
    most = max(apart, key=apart.get)
    assert (built['at']['year'], built['at']['generator']) == most, 'where it differs most'
    assert (built['before'], built['after']) == pytest.approx((warehouse[most], after[most]))
    assert built['share'] == pytest.approx(sum(apart.values()) / max(sum(warehouse.values()), sum(after.values())))
    assert [one['share'] for one in found['moved']] == sorted((one['share'] for one in found['moved']), reverse=True)


def rows(project: Project, runs: Path, scenario: str, name: str) -> list[dict]:
    from workbench import query

    named = find(runs, scenario).run
    return query(project, f"from primal.{name} where run = '{named}'", runs=runs).to_dicts()


def test_a_run_compared_with_itself_moves_nothing(solved):
    assert effects.read(*solved, 'base', 'base')['moved'] == []


def test_a_run_without_an_answer_has_no_effect_to_tell(dispatch, tmp_path: Path):
    project = dispatch({'project.yaml': 'levers: {demand: {default: 1.0}}\nfigures: bill',
                        'views/bill.sql': 'select scenario, objective from scenarios join solves using (run)'})  # fmt: skip
    for scenario in ('base', 'impossible'):
        run(project, scenario, runs=tmp_path / 'runs')
    assert effects.read(project, tmp_path / 'runs', 'base', 'impossible') == {'figures': None, 'moved': []}
