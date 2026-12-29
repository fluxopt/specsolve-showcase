"""A run is named by its question, so the same question is one run however it was asked."""

import shutil
from pathlib import Path

import polars as pl
import pytest
from specsolve.errors import SpecsolveError

from workbench import ProjectError, compare, query, run, runs


def test_a_question_asked_again_is_read_back(dispatch, tmp_path: Path):
    project = dispatch({})
    first, solved = run(project, 'base', runs=tmp_path / 'runs')
    archive = tmp_path / 'runs' / first.run / 'answer' / 'record.parquet'
    written = archive.stat().st_mtime_ns
    again, solved_again = run(project, 'base', runs=tmp_path / 'runs')
    assert (solved, solved_again, again.run) == (True, False, first.run)
    assert archive.stat().st_mtime_ns == written, 'the archive is left as it was'


def test_two_scenarios_with_one_question_are_one_run(solved, tmp_path: Path):
    project, shared = solved
    folder = shutil.copytree(shared, tmp_path / 'runs')
    scenario, _ = run(project, 'cheap_solar', runs=folder)
    by_hand, solved_now = run(project, 'base', {'solar_cost': 0.6}, runs=folder)
    assert (by_hand.run, solved_now) == (scenario.run, False)
    assert {'cheap_solar', 'base solar_cost=0.6'} <= by_hand.asked.keys(), 'the run lists everyone who asked'


@pytest.mark.parametrize(
    ('files', 'same'),
    [
        pytest.param({'data/demand.csv': 'time,mw\n2030-01-01 00:00:00,40\n2030-01-01 01:00:00,90\n'}, True, id='rows in another order'),
        pytest.param({'bindings/load.sql': 'select mw * $demand as value, time, 1 as spare from raw.demand'}, False, id='refused: another column'),
        pytest.param({'bindings/load.sql': 'select mw * $demand as value, time from raw.demand order by mw'}, True, id='a query written differently'),
        pytest.param({'model.yaml': None}, False, id='refused: no spec'),
        pytest.param({'data/demand.csv': 'time,mw\n2030-01-01 00:00:00,40\n2030-01-01 01:00:00,91\n'}, False, id='another value'),
        pytest.param({'bindings/unit.sql': 'select unit from raw.units order by unit desc'}, False, id='labels in another order'),
        pytest.param({'project.yaml': 'levers: {demand: {default: 1.0}}\nsolver: {options: {time_limit: 60.0}}'}, False, id='another solver option'),
    ],
)  # fmt: skip
def test_the_name_follows_the_question(dispatch, tmp_path: Path, files: dict, same: bool):
    first, _ = run(dispatch({}), 'base', runs=tmp_path / 'runs')
    try:
        second, _ = run(dispatch(files), 'base', runs=tmp_path / 'runs')
    except ProjectError:
        assert not same
        return
    assert (second.run == first.run) is same


def test_an_infeasible_scenario_is_a_run_that_says_what_conflicts(dispatch, tmp_path: Path):
    project = dispatch({})
    found, _ = run(project, 'impossible', runs=tmp_path / 'runs')
    assert found.status == 'infeasible'
    assert 'balance[time=2030-01-01 01:00:00] == 180' in found.conflict, found.conflict
    _, solved_again = run(project, 'impossible', runs=tmp_path / 'runs')
    assert not solved_again, 'having no solution is an answer, and is not asked for twice'


def test_a_sweep_that_stops_is_a_run_and_the_others_stay_readable(pathway, tmp_path: Path):
    """Each period starts from the last one's fleet, so the sweep ends at the period without a solution."""
    project = pathway({'data/co2_cap.csv': 'policy,year,tonnes\ntightening,2040,-1\n'})
    run(project, 'base', runs=tmp_path / 'runs')
    stopped, _ = run(project, 'carbon_cap', runs=tmp_path / 'runs')
    assert stopped.status == 'infeasible'
    assert stopped.conflict.startswith('year 2040:\ncarbon'), stopped.conflict
    ended = query(project, 'select year, termination_condition from solves join scenarios using (run) '
                           "where scenario = 'carbon_cap' order by year", runs=tmp_path / 'runs')  # fmt: skip
    assert ended.rows() == [(2030, 'optimal'), (2035, 'optimal'), (2040, 'infeasible')], 'and 2045 was never solved'
    fleet = query(project, 'fleet', runs=tmp_path / 'runs')
    assert fleet.filter(pl.col('scenario') == 'base').height == 4, 'one row per year of the run that finished'


@pytest.mark.parametrize(
    ('cost', 'message'),
    [
        pytest.param("select unit, cost as value from raw.units where unit = 'gas'", "parameter 'cost' has no row at unit=coal", id='a missing row'),
        pytest.param("select unit, if(unit = 'gas', 1.0, null) as value from raw.units", "parameter 'cost'", id='an empty value'),
        pytest.param('select unit, cost as value from raw.units union all select unit, 1 from raw.units', "'cost' has more than one row", id='a repeated row'),
        pytest.param("select unit || '1' as unit, cost as value from raw.units", "'cost' has label\\(s\\) in dimension 'unit' that are not labels of it", id='an unknown label'),
        pytest.param('select unit, site::double as value from raw.units', 'bindings/cost.sql: Conversion Error', id='a query that fails on its rows'),
    ],
)  # fmt: skip
def test_data_the_spec_refuses_leaves_no_run(dispatch, tmp_path: Path, cost: str, message: str):
    """What only the rows can show passes the check, and stops the run instead."""
    project, folder = dispatch({'bindings/cost.sql': cost}), tmp_path / 'runs'
    with pytest.raises((ProjectError, SpecsolveError), match=message):
        run(project, 'base', runs=folder)
    assert not folder.exists() or list(folder.iterdir()) == [], 'neither a run nor a half-written one is left'


def test_a_sweep_with_bad_data_in_a_later_slice_leaves_no_run(pathway, tmp_path: Path):
    """The periods before it solved, and a run of those alone would read as an optimal pathway."""
    without_late_gas = """
        select year, generator, 0.0 as value
        from raw.build_cost
        where year < 2040 or generator <> 'gas'
        """
    project, folder = pathway({'bindings/cost.sql': without_late_gas}), tmp_path / 'runs'
    with pytest.raises(SpecsolveError, match='generator=gas'):
        run(project, 'base', runs=folder)
    assert list(folder.iterdir()) == [], 'neither a run nor a half-written one is left'


def test_a_run_that_stopped_before_it_was_listed_is_solved_again(dispatch, tmp_path: Path):
    project = dispatch({})
    first, _ = run(project, 'base', runs=tmp_path / 'runs')
    (tmp_path / 'runs' / f'{first.run}.json').unlink()
    again, solved = run(project, 'base', runs=tmp_path / 'runs')
    assert (again.run, solved) == (first.run, True)


def test_a_run_keeps_the_bindings_that_made_its_data(dispatch, tmp_path: Path):
    found, _ = run(dispatch({}), 'base', runs=tmp_path / 'runs')
    assert found.bindings['load'] == 'select time, mw * $demand as value from raw.demand'
    assert found.asked['base'].levers == {'demand': 1.0}


def test_a_scenario_names_the_run_that_answered_it_last(dispatch, tmp_path: Path):
    """After the data changes and changes back, the scenario is the first run again."""
    folder, high = tmp_path / 'runs', {'data/demand.csv': 'time,mw\n2030-01-01 00:00:00,41\n2030-01-01 01:00:00,91\n'}
    first, _ = run(dispatch({}), 'base', runs=folder)
    second, _ = run(dispatch(high), 'base', runs=folder)
    project = dispatch({})
    listed = 'select run from scenarios'
    assert (runs.find(folder, 'base').run, *query(project, listed, runs=folder)['run']) == (second.run, second.run)
    run(project, 'base', runs=folder)
    assert (runs.find(folder, 'base').run, *query(project, listed, runs=folder)['run']) == (first.run, first.run)


def test_compare_names_the_lever_and_the_rows_that_moved(solved):
    _, folder = solved
    found = compare(folder, 'base', 'cheap_solar')
    assert found['levers'] == {'solar_cost': (1.0, 0.6)}
    assert found['spec'] == [], 'only data differs'
    assert list(found['sources']) == ['invest'], 'one input moved'
    assert found['sources']['invest']['generator'].unique().to_list() == ['solar'], 'and only its rows for solar'
    assert found['objective'].height == 4, 'one row per period'


def test_compare_shows_what_a_patch_added(solved):
    _, folder = solved
    found = compare(folder, 'base', 'no_new_gas')
    assert found['sources'] == {}, 'only the spec differs'
    assert '+    expression: build <= 0' in found['spec']


def test_a_name_that_no_run_or_several_answer_to_is_refused(solved):
    _, folder = solved
    with pytest.raises(ProjectError, match="0 runs are named 'nope'"):
        runs.find(folder, 'nope')
    with pytest.raises(ProjectError, match=r"\d+ runs are named ''"):
        runs.find(folder, '')


def test_a_run_outlives_the_project_that_asked_it(dispatch, tmp_path: Path):
    """The archive holds the spec and every input, so specsolve alone solves it again."""
    import specsolve as sps

    project = dispatch({})
    found, _ = run(project, 'peak', runs=tmp_path / 'runs')
    shutil.rmtree(project.root)
    archived = sps.read_archive(tmp_path / 'runs' / found.run)
    assert sps.solve(archived.spec, archived.sources).objective == pytest.approx(archived.objective)


def test_a_scenario_is_unsolved_current_changed_or_refused(dispatch, tmp_path: Path):
    folder = tmp_path / 'runs'
    run(dispatch({}), 'base', runs=folder)
    run(dispatch({}), 'peak', runs=folder)
    project = dispatch({'scenarios/peak.yaml': 'levers: {demand: 1.3}'})
    found = {one['scenario']: (one['state'], one['status']) for one in runs.status(project, folder)}
    assert found == {'base': ('current', 'optimal'), 'impossible': ('unsolved', None), 'peak': ('changed', 'optimal')}
    (one, *_) = runs.status(dispatch({'bindings/cost.sql': 'select nope from raw.units'}), folder)
    assert (one['state'], one['status']) == ('refused', 'optimal'), 'the run it had stays readable'
    assert 'bindings/cost.sql' in one['problems'][0]


def test_a_question_put_back_is_current_again_without_a_solve(dispatch, tmp_path: Path):
    """The run is still there, though another one answered the scenario last."""
    folder = tmp_path / 'runs'
    first, _ = run(dispatch({}), 'base', runs=folder)
    run(dispatch({'project.yaml': 'levers: {demand: {default: 1.1}}'}), 'base', runs=folder)
    again, solved = run(dispatch({}), 'base', runs=folder)
    assert (again.run, solved) == (first.run, False)
    assert runs.status(dispatch({}), folder)[0]['state'] == 'current'
