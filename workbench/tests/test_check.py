"""Every mistake in a project folder is found before anything is solved, and named by its file."""

import json
from pathlib import Path

import pytest
from conftest import DISPATCH, PATHWAY

from workbench import Project
from workbench.cli import main
from workbench.project import Tile

SETTINGS = (PATHWAY / 'project.yaml').read_text()


def checked(project: Project, capsys: pytest.CaptureFixture) -> list[dict]:
    """What ``workbench check --json`` reports, which exits 1 where it reports anything."""
    try:
        main(['check', '--project', str(project.root), '--json'])
        code = 0
    except SystemExit as stop:
        code = stop.code
    report = json.loads(capsys.readouterr().out)
    assert code == (1 if report['problems'] else 0), 'the exit code says whether the project holds'
    return report['problems']


@pytest.mark.parametrize('name', ['pathway', 'regions'])
def test_a_project_as_committed_has_no_problem(name: str, capsys):
    assert checked(Project(PATHWAY.parent / name), capsys) == []


def test_what_a_sweep_goes_along_has_a_unit_too(pathway, capsys):
    settings = SETTINGS.replace('hour: h', 'hour: h\n  year: a')
    assert checked(pathway({'project.yaml': settings}), capsys) == [], (
        'no spec declares year, and p has it all the same'
    )


@pytest.mark.parametrize('axis', ['[null, 5]', '[20, null]', '[20.5, 30]', '[-3, 0]'])
def test_an_axis_that_a_line_can_have(pathway, capsys, axis: str):
    board = f'title: M\ntiles: [{{title: T, view: headline, mark: line, x: scenario, y: cost, axis: {axis}}}]'
    assert checked(pathway({'dashboards/mine.yaml': board}), capsys) == []


def test_a_text_and_a_place_are_no_problem(pathway, capsys):
    tiles = '{text: "# Why", place: {left: 8}}, {title: T, view: headline, place: {left: 2, width: 10, height: 9}}'
    board = f'title: M\nfilters: {{scenario: many}}\ntiles: [{tiles}]'
    assert checked(pathway({'dashboards/mine.yaml': board}), capsys) == []


def test_a_single_solve_with_dates_and_a_relation_has_no_problem(dispatch, capsys):
    assert checked(dispatch({'views/out.sql': 'select time, unit, value from p'}), capsys) == []


@pytest.mark.parametrize(
    ('files', 'message'),
    [
        pytest.param({'bindings/rate.sql': None}, "bindings/rate.sql does not exist, and model.yaml declares 'rate'", id='missing'),
        pytest.param({'bindings/rate.sql': 'select generator as tech, 1.0 as value from raw.technology'}, 'bindings/rate.sql: returns the columns tech, value. It has to return generator, value', id='wrong column'),
        pytest.param({'bindings/rate.sql': 'select generator, generator as value from raw.technology'}, "bindings/rate.sql: column 'value' is String, and model.yaml declares it as float", id='wrong type'),
        pytest.param({'bindings/rate.sql': 'select generator, co2 as value from raw.technology'}, 'Referenced column "co2" not found', id='no such raw column'),
        pytest.param({'bindings/rate.sql': 'select generator, 1.0 as value from raw.technologies'}, 'technologies does not exist', id='no such raw table'),
        pytest.param({'bindings/rate.sql': 'select generator, $rate as value from raw.technology'}, '$rate is no lever in project.yaml', id='no such lever in a binding'),
        pytest.param({'bindings/rate.sql': 'selec 1'}, 'syntax error', id='not SQL'),
        pytest.param({'bindings/rate.sql': "copy (select 1) to 'x.csv'"}, 'Write one SELECT', id='a write'),
        pytest.param({'bindings/rate.sql': 'select 1; select 2'}, 'Write one SELECT', id='two statements'),
        pytest.param({'bindings/rate.sql': "select content as generator, 1.0 as value from read_text('/etc/hostname')"}, 'Cannot access file', id='a file outside data'),
        pytest.param({'bindings/generator.sql': 'select generator from raw.technology'}, "the query needs an 'order by'", id='labels in no order'),
        pytest.param({'bindings/rate.py': 'def rate(raw, levers): ...'}, 'bindings/rate is both .py and .sql. Keep one', id='bound twice'),
        pytest.param({'data/technology.parquet': ''}, 'data/technology is both .csv and .parquet. Keep one', id='a raw table twice'),
        pytest.param({'data/weather.parquet': 'not parquet'}, 'data/weather.parquet: Invalid Input Error', id='a raw file that does not read'),
        pytest.param({'bindings/avail.py': "def avail(raw, levers): return raw['weather']"}, "bindings/avail.py: 'weather'", id='polars raises'),
        pytest.param({'bindings/avail.py': "def avail(raw, levers): return raw['capacity_factor']"}, 'bindings/avail.py: returns the columns day, hour, solar, wind', id='polars returns other columns'),
        pytest.param({'bindings/rates.sql': 'select 1'}, "bindings/rates: no scenario's spec declares 'rates'", id='a binding of nothing'),
        pytest.param({'project.yaml': SETTINGS.replace('hour: h', 'hours: h')}, "project.yaml: units: no scenario's spec has 'hours'", id='units: of nothing'),
        pytest.param({'project.yaml': SETTINGS.replace('hour: h', 'balance: EUR/MWh')}, "project.yaml: units: no scenario's spec has 'balance'. Its price is 'dual.balance'", id='units: a constraint without its schema'),
        pytest.param({'views/fleet.sql': 'select capacity from total'}, 'views/fleet.sql: Binder Error: Referenced column "capacity" not found', id='view: no such column'),
        pytest.param({'views/fleet.sql': 'select value from totals'}, 'totals does not exist', id='view: no such quantity'),
        pytest.param({'views/fleet.sql': 'from fleet'}, 'views/fleet.sql reads itself', id='view: reads itself'),
        pytest.param({'views/fleet.sql': 'delete from total'}, 'Write one SELECT', id='view: a write'),
        pytest.param({'scenarios/base.yaml': 'levers: {solar: 1.0}'}, "scenarios/base.yaml: project.yaml declares no lever 'solar'", id='scenario: no such lever'),
        pytest.param({'scenarios/base.yaml': 'levers: {solar_cost: cheap}'}, "lever 'solar_cost' is 'cheap', and its default in project.yaml is 1.0. Write a float", id='scenario: wrong type'),
        pytest.param({'scenarios/base.yaml': 'lever: {}'}, 'scenarios/base.yaml: lever: Extra inputs are not permitted', id='scenario: no such key'),
        pytest.param({'scenarios/base.yaml': 'patches: [none]'}, 'patches/none.yaml does not exist', id='scenario: no such patch'),
        pytest.param({'model.yaml': 'version: 0\nparameters: {load: {dims: [}\n'}, 'model.yaml: this is not YAML: while parsing', id='a spec that is no YAML'),
        pytest.param({'patches/no_new_gas.yaml': 'constraints: {no_new_gas: {dims: [generator], expression: built <= 0}}'}, 'model.yaml with patches/no_new_gas.yaml:', id='a patch that does not load'),
        pytest.param({'project.yaml': 'levers: {solar_cost: {}}'}, 'project.yaml: levers.solar_cost.default: Field required', id='a lever without a default'),
        pytest.param({'project.yaml': 'levers: {policy: {default: a, choices: [b, c]}}'}, "project.yaml: levers.policy: the default 'a' is none of the choices ['b', 'c']", id='a default that is no choice'),
        pytest.param({'scenarios/base.yaml': 'levers: {co2_policy: strict}'}, "scenarios/base.yaml: lever 'co2_policy' is 'strict'. project.yaml lets it be: none, tightening", id='scenario: a value that is no choice'),
        pytest.param({'dashboards/mine.yaml': 'title: Mine\ntiles: [{title: T, view: nope}]'}, 'dashboards/mine.yaml: tiles.0: views/nope.sql does not exist', id='tile: no such view'),
        pytest.param({'dashboards/mine.yaml': 'title: Mine\ntiles: [{title: T, view: capacity, mark: line, x: period, y: mw}]'}, "tiles.0: x: views/capacity.sql returns no column 'period'. It returns: scenario, year, generator, mw", id='tile: no such column'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T}]'}, "tiles.0: a tile names a view, an entry of the spec as 'show', a 'summary' or a 'text', and one of them alone", id='tile: of nothing'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, summary: figures, view: headline}]'}, 'and one of them alone', id='tile: of two things'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, summary: figures, x: cost}]'}, "tiles.0: a summary is laid out by the page, so leave 'x' out", id='tile: a summary that says how it is drawn'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{text: Hello, mark: line}]'}, "tiles.0: a text is laid out by the page, so leave 'mark' out", id='tile: a text that says how it is drawn'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{text: ""}]'}, 'tiles.0.text: String should have at least 1 character', id='tile: an empty text'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{view: headline}]'}, 'tiles.0: a tile has a title, unless it is a text', id='tile: no title'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, place: {left: 8, width: 6}}]'}, 'tiles.0.place: 8 columns on the left and 6 of its own are more than the 12 there are', id='tile: off the board'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, mark: line, x: scenario, y: cost, axis: [5, 5]}]'}, 'tiles.0: axis: 5 is not below 5', id='tile: an axis of no length'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, mark: bar, x: cost, y: scenario, axis: [20, null]}]'}, "tiles.0: axis: a bar and an area start at 0, so '20' cuts them off. Draw a line instead", id='tile: a bar without its foot'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, mark: area, x: scenario, y: cost, axis: [null, -1]}]'}, "tiles.0: axis: a bar and an area start at 0, so '-1' cuts them off. Draw a line instead", id='tile: an area without its foot'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, axis: [0, 5]}]'}, "tiles.0: a table has no 'axis'", id='tile: a table with an axis'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, mark: line, x: scenario, y: cost, order: size}]'}, "tiles.0: a line has no 'order': only bars and cells can stand by their size", id='tile: a line in order of size'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, mark: line, x: scenario, y: cost, axis: [.nan, 5]}]'}, 'Input should be a finite number', id='tile: an axis from nowhere'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: headline, place: {height: 0}}]'}, 'tiles.0.place.height: Input should be greater than or equal to 1', id='tile: no height'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, summary: totals}]'}, "tiles.0.summary: Input should be 'figures' or 'differences'", id='tile: no such summary'),
        pytest.param({'project.yaml': SETTINGS + 'reference: today'}, 'project.yaml: reference: scenarios/today.yaml does not exist', id='reference: no such scenario'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: capacity, at: {year: 2030}}]'}, "tiles.0: 'at', 'range', 'every', 'over' and 'duration' go with 'show'", id='tile: a view held at a label'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, view: capacity, mark: line, y: capacity, duration: [year]}]'}, "tiles.0: 'at', 'range', 'every', 'over' and 'duration' go with 'show'", id='tile: a duration curve of a view'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: load, mark: bar, duration: [hour]}]'}, "tiles.0: 'duration' is drawn as a line, so 'mark' is 'line' and not 'bar'", id='tile: a duration curve of bars'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: load, mark: line, x: hour, duration: [hour]}]'}, 'tiles.0: how long a number lasts is drawn as x, so leave x out', id='tile: a duration curve with an x'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: load, mark: line, color: day, duration: [hour, day]}]'}, "tiles.0: 'day' is sorted along 'duration', so it is on no channel and not in 'over'", id='tile: a duration curve with one of its own dimensions in colour'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: load, mark: line, duration: [hour, scenario]}]'}, 'tiles.0: scenarios are alternatives, so none lasts longer than another', id='tile: scenarios sorted'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: load, mark: line, duration: [hour], over: {scenario: mean}}]'}, "tiles.0: a duration curve is of one scenario. Name 'scenario' as color or facet, or hold it with 'at'", id='tile: a duration curve of all scenarios together'),
        pytest.param({'dashboards/mine.yaml': 'title: M\nfilters: {scenario: one}\ntiles: [{title: T, show: load, mark: line, color: year, duration: [time]}]'}, "tiles.0: duration: load has no dimension 'time'", id='tile: a duration curve over nothing'),
        pytest.param({'dashboards/mine.yaml': 'title: M\nfilters: {scenario: one, year: one}\ntiles: [{title: T, show: p, mark: line, color: day, duration: [hour, generator]}]'}, "tiles.0: duration: the labels of 'generator' are names, and nothing says how long one lasts. Say so with 'weights' in project.yaml, or put it together with 'over'", id='tile: a duration of names'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: load, mark: line, duration: [hour], every: {hour: 6}}]'}, "tiles.0: 'every' cuts 'hour' into steps to draw, so name it as x, y, color or facet", id='tile: a duration of steps'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, y: value}]'}, "tiles.0: the value of 'p' is drawn as y, so leave y out", id='tile: an entry with its value named'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, color: scenario, facet: generator, at: {year: 2030}, over: {day: sum}, every: {hour: day}}]'}, "tiles.0: every: 'hour' is a number and no time. Say how many go together, as {hour: 24}", id='tile: steps of time of a number'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, color: scenario, facet: generator, at: {year: 2030}, every: {day: 2}}]'}, "tiles.0: 'every' cuts 'day' into steps to draw, so name it as x, y, color or facet", id='tile: steps of what is not drawn'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, color: scenario, facet: generator, at: {year: 2030}, over: {day: sum}, range: {hour: [noon, 14]}}]'}, "tiles.0: range: 'noon' is not a number, which the labels of 'hour' are", id='tile: a range of no number'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, color: scenario, facet: generator, at: {year: 2030}, over: {day: sum}, range: {day: [winter, summer]}}]'}, "tiles.0: range: the labels of 'day' are names, in no order of size. Keep some of them with 'at'", id='tile: a range of names'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, color: scenario, facet: generator, at: {year: 2030}, over: {day: sum}, range: {hour: [3]}}]'}, 'tiles.0.range.hour: ', id='tile: a range with one end'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, color: scenario, facet: generator, at: {year: 2030}, range: {day: [a, b]}, at: {day: winter}}]'}, "tiles.0: 'at' and 'range' both say which labels of 'day' to keep. Name one of them", id='tile: held and ranged'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: emissions, mark: line, x: year, over: {scenario: sum}}]'}, 'tiles.0: scenarios are alternatives, so they do not add up', id='tile: scenarios added up'),
        pytest.param({'project.yaml': 'levers: {demand_outlook: {default: reference}, solar_cost: {default: 1.0}, co2_policy: {default: none}}\nsweep: {each: label, dim: year, carry: {existing: total}}\nweights: {year: weight}'}, "project.yaml: weights: the spec has no dimension 'year'", id='weights: the sweep'),
        pytest.param({'project.yaml': 'levers: {demand_outlook: {default: reference}, solar_cost: {default: 1.0}, co2_policy: {default: none}}\nsweep: {each: label, dim: year, carry: {existing: total}}\nweights: {day: heft}'}, "project.yaml: weights: the spec has no parameter 'heft'", id='weights: no such parameter'),
        pytest.param({'project.yaml': 'levers: {demand_outlook: {default: reference}, solar_cost: {default: 1.0}, co2_policy: {default: none}}\nsweep: {each: label, dim: year, carry: {existing: total}}\nweights: {day: load}'}, "project.yaml: weights: 'load' has the dimensions day, hour, and has to have day alone", id='weights: of more than one dimension'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: p, mark: line, x: hour, over: {hour: sum}}]'}, "tiles.0: 'hour' is on a channel, so 'over' cannot put it together, unless 'every' cuts it into steps", id='tile: drawn and added up'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: power, mark: line, x: hour}]'}, "tiles.0: show: the spec has no 'power'", id='tile: no such entry'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: balance, mark: line, x: hour}]'}, "tiles.0: show: the spec has no 'balance'. Its price is 'dual.balance'", id='tile: a constraint without its schema'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: generator}]'}, "tiles.0: show: 'generator' is a list of labels, and has no value to draw", id='tile: a dimension'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: emissions, mark: line, x: hour, color: scenario, over: {year: sum}}]'}, "tiles.0: x: emissions has no dimension 'hour'. It has: scenario, year", id='tile: a dimension the entry has not'),
        pytest.param({'dashboards/mine.yaml': 'title: M\ntiles: [{title: T, show: emissions, mark: line, x: year, color: scenario, at: {hour: 1}}]'}, "tiles.0: at: emissions has no dimension 'hour'", id='tile: held at a dimension the entry has not'),
        pytest.param({'dashboards/mine.yaml': 'title: M\nfilters: {scenario: one}\ntiles: [{title: T, show: total, mark: bar, x: year}]'}, "tiles.0: nothing says what to do with 'generator'", id='tile: a dimension left open'),
        pytest.param({'project.yaml': SETTINGS.replace('figures: headline', 'figures: nope')}, 'project.yaml: figures: views/nope.sql does not exist', id='figures: no such view'),
        pytest.param({'views/headline.sql': 'select status from scenarios', 'dashboards/pathway.yaml': None}, "project.yaml: figures: views/headline.sql returns no column 'scenario'", id='figures: rows that belong to no scenario'),
        pytest.param({'dashboards/mine.yaml': 'title: Mine\ntiles: [{title: T, view: capacity, mark: line, x: year, y: generator}]'}, "tiles.0: a tile with mark 'line' needs a number as y, and 'generator' is text", id='tile: text drawn as a number'),
        pytest.param({'dashboards/mine.yaml': 'title: Mine\ntiles: [{title: T, view: capacity, mark: line, x: year}]'}, "dashboards/mine.yaml: tiles.0: a tile with mark 'line' names a column as y", id='tile: no y'),
        pytest.param({'dashboards/mine.yaml': 'title: Mine\ntiles: [{title: T, view: capacity, mark: pie}]'}, 'dashboards/mine.yaml: tiles.0.mark: Input should be', id='tile: no such mark'),
        pytest.param({'dashboards/mine.yaml': 'title: Mine\ntiles: [{title: T, view: capacity}]\nfilters: {period: one}'}, "dashboards/mine.yaml: filters: none of its tiles has a column 'period'", id='filter: no such column'),
    ],
)  # fmt: skip
def test_a_mistake_is_named_by_its_file(pathway, capsys, files: dict, message: str):
    problems = checked(pathway(files), capsys)
    assert any(message in one['problem'] for one in problems), f'{message!r} is not among {problems}'


def test_a_problem_of_one_scenario_names_it(pathway, capsys):
    project = pathway({'patches/no_new_gas.yaml': 'parameters: {limit: {dims: []}}'})
    (problem,) = checked(project, capsys)
    assert problem['problem'].startswith('bindings/limit.sql does not exist')
    assert problem['scenarios'] == ['no_new_gas'], 'the other scenarios have no such parameter'


def test_a_check_writes_nothing(pathway, capsys):
    project = pathway({})
    before = {file: file.stat().st_mtime_ns for file in project.root.rglob('*')}
    checked(project, capsys)
    after = {file: file.stat().st_mtime_ns for file in project.root.rglob('*')}
    assert after.keys() == before.keys(), 'no run folder and no other file appears'


def test_a_folder_without_a_project_file_is_refused(tmp_path: Path):
    with pytest.raises(SystemExit, match=r'has no project\.yaml'):
        main(['check', '--project', str(tmp_path)])


def test_a_dimension_called_duration_keeps_its_name_to_itself(dispatch, capsys):
    files = {name.replace('unit', 'duration'): text.replace('unit', 'duration') for name, text in DISPATCH.items()}
    files |= {name: None for name in DISPATCH if 'unit' in name}
    curve = 'title: M\nfilters: {scenario: one}\ntiles: [{title: T, show: p, mark: line, duration: [time], color: duration}]'
    project = dispatch(files | {'dashboards/mine.yaml': curve})
    assert "p has a dimension 'duration' of its own" in str(checked(project, capsys))


@pytest.mark.parametrize(
    ('board', 'message'),
    [
        pytest.param('title: M\nfilters: {scenario: one, bus: one}\ntiles: [{title: T, show: load, mark: cells, x: snapshot, y: snapshot.hour}]', "tiles.0: 'snapshot' is on a channel beside a part of it, so cut it into steps with 'every', as {snapshot: day}", id='a part beside its whole'),
        pytest.param('title: M\nfilters: {scenario: one, bus: one}\ntiles: [{title: T, show: load, mark: line, x: snapshot.minute}]', "tiles.0: x: 'snapshot' has no part 'minute'. It has: hour, weekday, month", id='no such part'),
        pytest.param('title: M\nfilters: {scenario: one, bus: one}\ntiles: [{title: T, show: load, mark: bar, x: bus.hour, over: {snapshot: mean}}]', "tiles.0: x: 'bus' is no time, so it has no hour", id='a part of a name'),
        pytest.param('title: M\nfilters: {scenario: one, bus: one}\ntiles: [{title: T, show: load, mark: bar, x: time.hour, over: {snapshot: mean}}]', "tiles.0: x: load has no dimension 'time.hour'. It has: scenario, snapshot, bus", id='a part of nothing'),
        pytest.param('title: M\nfilters: {scenario: one, bus: one}\ntiles: [{title: T, show: load, mark: line, x: snapshot, every: {snapshot: day}, at: {snapshot.hour: 5}}]', "tiles.0: at: load has no dimension 'snapshot.hour'", id='held at a part'),
        pytest.param('title: M\nfilters: {scenario: one, bus: one}\ntiles: [{title: T, show: load, mark: line, color: snapshot.month, duration: [snapshot]}]', "tiles.0: 'snapshot' is sorted along 'duration', so it is on no channel and not in 'over'", id='a part of what is sorted'),
    ],
)  # fmt: skip
def test_a_part_of_a_time_is_one_of_those_there_are(regions, capsys, board: str, message: str):
    problems = checked(regions({'dashboards/mine.yaml': board}), capsys)
    assert len(problems) == 1
    assert message in str(problems[0])


def test_a_view_can_have_a_column_with_a_dot():
    tile = Tile(title='T', view='v', mark='cells', x='low', y='low.voltage', color='value')
    assert tile.parts == {}, 'only an entry has times that have parts'


PLACES = "select * from (values ('Alster', 10.0, 53.6), ('Bode', 11.4, 51.8)) as t(bus, lon, lat)"


@pytest.mark.parametrize(
    ('query', 'message'),
    [
        pytest.param('select bus, lon from raw.region', 'returns the columns bus, lon. It has to return bus, lon, lat', id='a column is missing'),
        pytest.param('select bus, lon, lat from raw.regions', 'Catalog Error: Table with name regions does not exist!', id='no such table'),
        pytest.param('delete from raw.region', 'Write one SELECT.', id='a statement that writes'),
        pytest.param(PLACES.replace('10.0', "'10°'").replace('11.4', "'11°'"), "column 'lon' is String, and has to be a number", id='text for a number'),
        pytest.param(PLACES.replace('Bode', 'Alster'), "'Alster' is in more than one place", id='two places'),
        pytest.param(PLACES.replace('11.4', '4468000'), "'Bode' is at lon 4468000.0 and lat 51.8, which are no degrees", id='metres'),
        pytest.param(PLACES.replace('51.8', '151.8'), "'Bode' is at lon 11.4 and lat 151.8, which are no degrees", id='over the pole'),
        pytest.param(PLACES.replace('51.8', 'null'), "'Bode' is at lon 11.4 and lat None, which are no degrees", id='no number'),
        pytest.param(PLACES.replace('51.8', "'nan'::double"), "'Bode' is at lon 11.4 and lat nan, which are no degrees", id='not a number'),
    ],
)  # fmt: skip
def test_a_place_is_one_point_on_the_globe(regions, capsys, query: str, message: str):
    problems = checked(regions({'places/bus.sql': query}), capsys)
    assert len(problems) == 1, 'said once, and not by every scenario'
    assert str(problems[0]['problem']).startswith(f'places/bus.sql: {message}')


@pytest.mark.parametrize(
    ('tile', 'message'),
    [
        pytest.param('mark: map, x: tech, over: {snapshot: sum, bus: sum}', 'x: places/tech.sql does not exist, so nothing says where each tech is', id='no places'),
        pytest.param('mark: map, color: tech, over: {snapshot: sum, bus: sum}', "a tile with mark 'map' names a column as x", id='nothing to place'),
        pytest.param('mark: map, x: bus, color: scenario, over: {snapshot: sum, tech: sum}', 'a pie has the parts of a whole, and scenarios are alternatives', id='a pie of scenarios'),
        pytest.param('mark: map, x: bus, axis: [0, 5], over: {snapshot: sum, tech: sum}', "a map has no 'axis'", id='an axis'),
        pytest.param('mark: map, x: bus, order: size, over: {snapshot: sum, tech: sum}', "a map has no 'order'", id='an order'),
    ],
)  # fmt: skip
def test_what_a_map_cannot_draw(regions, capsys, tile: str, message: str):
    board = f'title: M\nfilters: {{scenario: one}}\ntiles: [{{title: T, show: p, {tile}}}]'
    problems = checked(regions({'dashboards/mine.yaml': board}), capsys)
    assert len(problems) == 1
    assert message in str(problems[0])


def test_a_map_of_a_view_goes_by_its_column(regions, capsys):
    view = 'select scenario, bus, sum(value) as mw from scenarios join p using (run) group by all'
    board = 'title: M\ntiles: [{title: T, view: mine, mark: map, x: bus, y: mw, facet: scenario}]'
    assert checked(regions({'views/mine.sql': view, 'dashboards/mine.yaml': board}), capsys) == []
