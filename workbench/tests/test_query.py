"""SQL over the runs reads the runs and nothing else, and writes nothing."""

import json
from pathlib import Path

import pytest

from workbench import ProjectError, query, run
from workbench.cli import main


@pytest.mark.parametrize(
    ('sql', 'message'),
    [
        pytest.param("copy (select 1) to '{runs}/x.csv'", 'Write one SELECT', id='a write into the runs'),
        pytest.param('create table x as select 1', 'Write one SELECT', id='a table'),
        pytest.param("set allowed_directories = ['/']", 'Write one SELECT', id='a setting'),
        pytest.param("from read_text('/etc/hostname')", 'Cannot access file', id='a file outside the runs'),
        pytest.param("from glob('/etc/*')", 'Cannot access file', id='a folder outside the runs'),
        pytest.param("from read_parquet('https://example.com/x.parquet')", 'disabled', id='the network'),
        pytest.param('select nope from total', 'Referenced column "nope" not found', id='no such column'),
        pytest.param('from totl', 'totl does not exist', id='no such table'),
    ],
)
def test_a_query_that_is_not_a_read_of_the_runs_is_refused(solved, sql: str, message: str):
    project, runs = solved
    before = sorted(runs.rglob('*'))
    with pytest.raises(ProjectError, match=message):
        query(project, sql.format(runs=runs), runs=runs)
    assert sorted(runs.rglob('*')) == before, 'no file appears'


def test_every_kind_of_table_joins_on_the_run(solved):
    project, runs = solved
    rows = query(project, """
        select count(*) as n from scenarios
        join solves using (run)
        join primal.p as p using (run, year)
        join dual.balance as price using (run, year, day, hour)
        join expression.capex as capex using (run, year, generator)
        join source.load as load using (run, year, day, hour)
        where scenario = 'base'
        """, runs=runs)  # fmt: skip
    assert rows['n'][0] == 4 * 3 * 24 * 3, 'one row per year, day, hour and generator of one run'


def test_a_lever_is_a_column(solved):
    project, runs = solved
    capped = query(project, "select scenario from scenarios where levers.co2_policy = 'tightening'", runs=runs)
    assert capped['scenario'].to_list() == ['carbon_cap']


def test_a_view_reads_another_view(pathway, solved):
    _, runs = solved
    project = pathway({'views/solar.sql': 'select scenario, max(solar) as solar from fleet group by scenario'})
    assert query(project, 'solar', runs=runs).height == query(project, 'headline', runs=runs).height


def test_a_single_solve_has_no_slice(dispatch, tmp_path: Path):
    project = dispatch({'views/bill.sql': 'select scenario, sum(p.value * cost.value) as bill from p '
                                          'join source.cost as cost using (run, unit) join scenarios using (run) group by all'})  # fmt: skip
    for scenario in ('base', 'peak'):
        run(project, scenario, runs=tmp_path / 'runs')
    bill = dict(query(project, 'bill', runs=tmp_path / 'runs').iter_rows())
    objective = dict(query(project, 'select scenario, objective from solves join scenarios using (run)',
                           runs=tmp_path / 'runs').iter_rows())  # fmt: skip
    assert bill == pytest.approx(objective), "the bill a view adds up is the solver's objective"
    assert bill['base'] == pytest.approx(40 * 20 + 50 * 20 + 40 * 45.5)


def test_a_folder_without_a_run_says_how_to_get_one(dispatch, tmp_path: Path):
    with pytest.raises(ProjectError, match='has no run yet'):
        query(dispatch({}), 'select 1', runs=tmp_path / 'none')


def test_a_program_reads_every_command_as_json(dispatch, tmp_path: Path, capsys):
    project = dispatch({})

    def answered(*command: str):
        main([command[0], '--project', str(project.root), '--json', *command[1:]])
        return json.loads(capsys.readouterr().out)

    first, _, _ = answered('run', 'base', 'peak', 'impossible')
    assert (first['scenario'], first['status'], first['solved']) == ('base', 'optimal', True)
    assert answered('run', 'base', '--set', 'demand=1.4')[0]['solved'] is False, 'peak asked the same'
    assert answered('query', 'select count(*) as n from scenarios') == [{'n': 4}], 'four labels, over three runs'
    assert answered('inputs', 'peak', 'load')[1]['value'] == pytest.approx(126)
    found = answered('compare', 'base', 'peak')
    assert found['levers'] == {'demand': [1.0, 1.4]}
    (output,) = found['quantities']
    assert (output['tile']['show'], output['before'], output['after']) == ('primal.p', 130, pytest.approx(182))
    main(['compare', '--project', str(project.root), 'base', 'peak'])
    assert 'p: 130 -> 182, added up' in capsys.readouterr().out, 'a person reads it on one line'


@pytest.mark.parametrize(
    ('command', 'message'),
    [
        pytest.param(['run', 'bas'], 'scenarios/bas.yaml does not exist. The scenarios are: base,', id='no such scenario'),
        pytest.param(['run', 'base', '--set', 'demand'], "--set demand has no '='", id='no value'),
        pytest.param(['run', 'base', '--set', 'demand=high'], "lever 'demand' is 'high'", id='wrong type'),
        pytest.param(['inputs', 'base', 'loads'], "model.yaml declares no 'loads'", id='no such name'),
    ],
)  # fmt: skip
def test_a_command_that_cannot_run_says_why(dispatch, command: list[str], message: str):
    with pytest.raises(SystemExit) as stop:
        main([command[0], '--project', str(dispatch({}).root), *command[1:]])
    assert message in str(stop.value)
