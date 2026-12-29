"""What the page writes is a file a person would have written, and nothing but the change."""

import difflib
from pathlib import Path

import pytest

from workbench import Project, ProjectError, saving
from workbench.check import check
from workbench.project import Place, Scenario, Tile

BOARD = """\
# What the board meeting looks at.
title: Mine
filters: {scenario: many}   # every case that is ticked
tiles:
  # The first question anyone asks.
  - {title: Cost, view: headline, mark: bar, x: cost, y: scenario}

  - title: Emissions   # tonnes
    show: emissions
    mark: line
    x: year
    color: scenario
"""
NEW = Tile(title='Winter: noon', show='p', mark='bar', x='generator', facet='scenario',
           at={'year': 2045, 'day': 'winter', 'hour': 12})  # fmt: skip


@pytest.fixture
def mine(pathway) -> Path:
    return pathway({'dashboards/mine.yaml': BOARD}).root


def save(root: Path, tiles, *, title: str = 'Mine', name: str = 'mine', digest: str | None = 'read', **more) -> None:
    project = Project(root)
    digest = saving.digest(project, f'dashboards/{name}.yaml') if digest == 'read' else digest
    saving.dashboard(project, name, saving.Board(digest=digest, title=title, tiles=tiles, **more))


def kept(root: Path) -> list[saving.Placed]:
    return [saving.Placed(was=at, tile=tile) for at, tile in enumerate(Project(root).dashboards['mine'].tiles)]


def changed(root: Path) -> list[str]:
    now = (root / 'dashboards' / 'mine.yaml').read_text()
    return [line for line in difflib.ndiff(BOARD.splitlines(), now.splitlines()) if line[0] in '+-']


def test_a_board_saved_as_it_was_is_the_same_file(mine):
    save(mine, kept(mine))
    assert (mine / 'dashboards' / 'mine.yaml').read_text() == BOARD


def test_a_new_tile_is_all_that_changes(mine):
    save(mine, [*kept(mine), saving.Placed(tile=NEW)])
    assert changed(mine) == [
        "+   - title: 'Winter: noon'",
        '+     show: p',
        '+     mark: bar',
        '+     x: generator',
        '+     facet: scenario',
        '+     at: {year: 2045, day: winter, hour: 12}',
    ], 'one key a line, and the comments stay'
    assert Project(mine).dashboards['mine'].tiles[-1] == NEW


def test_a_renamed_tile_keeps_its_comment(mine):
    cost, emissions = kept(mine)
    renamed = emissions.tile.model_copy(update={'title': 'CO2'})
    save(mine, [cost, saving.Placed(was=1, tile=renamed)])
    assert {line.split('#')[0].rstrip() for line in changed(mine)} == {'-   - title: Emissions', '+   - title: CO2'}
    assert '# tonnes' in (mine / 'dashboards' / 'mine.yaml').read_text()


def test_tiles_trade_places_and_one_goes(mine):
    cost, emissions = kept(mine)
    save(mine, [emissions, cost])
    assert [tile.title for tile in Project(mine).dashboards['mine'].tiles] == ['Emissions', 'Cost']
    save(mine, kept(mine)[:1])
    assert [tile.title for tile in Project(mine).dashboards['mine'].tiles] == ['Emissions']


def test_a_key_a_tile_no_longer_needs_goes(mine):
    cost, _ = kept(mine)
    save(mine, [cost, saving.Placed(was=1, tile=Tile(title='Emissions', show='emissions', mark='table'))])
    assert Project(mine).dashboards['mine'].tiles[1] == Tile(title='Emissions', show='emissions')


def test_a_tile_that_is_moved_or_made_larger_changes_a_line_of_its_own(mine):
    cost, emissions = kept(mine)
    save(mine, [cost, saving.Placed(was=1, tile=emissions.tile.model_copy(update={'place': Place(left=2, height=9)}))])
    assert changed(mine) == ['+     place: {left: 2, height: 9}'], 'only what is said of its place is written'
    save(mine, [cost, emissions])
    assert changed(mine) == [], 'where it was before, the line is gone'


def test_an_axis_and_an_order_are_written_as_somebody_would(mine):
    cost, emissions = kept(mine)
    look = {'mark': 'grouped', 'axis': [None, 40_000], 'order': 'size'}
    save(mine, [cost, saving.Placed(was=1, tile=emissions.tile.model_copy(update=look))])
    assert changed(mine)[-2:] == ['+     axis: [null, 40000]', '+     order: size']
    assert kept(mine)[1].tile.axis == [None, 40_000]


def test_a_duration_curve_is_written_in_a_line(mine):
    curve = Tile(title='Load', show='load', mark='line', duration=['hour', 'day'], color='scenario', at={'year': 2030})
    save(mine, [*kept(mine), saving.Placed(tile=curve)])
    assert '+     duration: [hour, day]' in changed(mine)
    assert kept(mine)[-1].tile == curve


WRITTEN = [
    pytest.param('One line', '+   - text: One line', id='one line'),
    pytest.param('# Why\n\nA *cap* binds: 10 t.\n- so what\n', '+   - text: |', id='several lines'),
    pytest.param('  ahead\nand not\n\n\n', None, id='a line that starts with spaces'),
    pytest.param('ends in spaces  \nand a tab\t\n', None, id='spaces at the end of a line'),
    pytest.param('- {a: 1}\n# no comment', None, id='what looks like YAML'),
]


@pytest.mark.parametrize(('text', 'line'), WRITTEN)
def test_a_text_is_read_back_as_it_was_typed(mine, text: str, line: str | None):
    save(mine, [*kept(mine), saving.Placed(tile=Tile(text=text))])
    assert kept(mine)[-1].tile == Tile(text=text)
    assert line is None or line in changed(mine), 'as somebody would write it'
    again = saving.Placed(was=2, tile=Tile(text=f'More.\n{text}'))
    save(mine, [*kept(mine)[:2], again])
    assert kept(mine)[-1].tile == again.tile


DATED = Tile(title='2030-06-01', show='load', mark='line', x='snapshot', every={'snapshot': 'day'}, over={'snapshot': 'max'},
             range={'snapshot': ['2030-06-01', '2030-06-30T12:00:00']}, at={'bus': '2030-99-99'})  # fmt: skip


def test_a_date_is_written_without_quotes(mine):
    save(mine, [*kept(mine), saving.Placed(tile=DATED)])
    assert changed(mine) == [
        "+   - title: '2030-06-01'",
        '+     show: load',
        '+     mark: line',
        '+     x: snapshot',
        "+     at: {bus: '2030-99-99'}",
        '+     range: {snapshot: [2030-06-01, 2030-06-30 12:00:00]}',
        '+     every: {snapshot: day}',
        '+     over: {snapshot: max}',
    ], 'the keys come in the order of the fields, and what is no date of a dimension stays text'
    assert kept(mine)[-1].tile == DATED, 'the file is read back as what was saved'


@pytest.mark.parametrize(
    'dates', ['[2030-06-01, 2030-06-30]', '[\'2030-06-01\', "2030-06-30"]'], ids=['plain', 'quoted']
)
def test_a_date_stays_as_it_was_written(mine, dates: str):
    file = mine / 'dashboards' / 'mine.yaml'
    before = f'{BOARD}    range: {{snapshot: {dates}}}\n'
    file.write_text(before)
    save(mine, kept(mine))
    assert file.read_text() == before


def test_a_new_board_is_a_new_file(mine):
    save(mine, [saving.Placed(tile=NEW)], name='winter', title='Winter', digest=None, filters={'scenario': 'many'})
    found = Project(mine).dashboards['winter']
    assert (found.title, found.filters, found.tiles) == ('Winter', {'scenario': 'many'}, [NEW])


def test_the_overview_of_a_project_without_one_becomes_a_file_once_it_is_changed(dispatch):
    root = dispatch({}).root
    given = Project(root).dashboards['overview']
    assert saving.digest(Project(root), 'dashboards/overview.yaml') is None, 'there is no file yet'
    tiles = [saving.Placed(was=at, tile=tile) for at, tile in enumerate(given.tiles)]
    save(root, tiles[::-1], name='overview', title='Ours', digest=None, filters=given.filters)
    assert (root / 'dashboards' / 'overview.yaml').read_text().startswith('title: Ours\nfilters: {scenario: many}\n')
    assert Project(root).dashboards['overview'].tiles == given.tiles[::-1]


@pytest.mark.parametrize(
    ('asked', 'message'),
    [
        pytest.param({'digest': 'old'}, 'has changed since this page read it', id='a file edited in between'),
        pytest.param({'digest': None}, 'exists already', id='a new board over an old one'),
        pytest.param({'name': 'gone', 'digest': 'old'}, 'is not there any more', id='a file deleted in between'),
        pytest.param({'name': '../project', 'digest': None}, 'cannot be the name of a file', id='a path for a name'),
        pytest.param({'tiles': []}, 'at least 1 item', id='a board of nothing'),
        pytest.param({'name': 'new', 'digest': None, 'filters': {'year': 'some'}}, "'one' or 'many'", id='a filter there is none of'),
    ],
)  # fmt: skip
def test_what_is_refused_leaves_every_file_as_it_was(mine, asked: dict, message: str):
    before = {file: file.read_bytes() for file in mine.rglob('*') if file.is_file()}
    with pytest.raises(ProjectError, match=message):
        save(mine, asked.pop('tiles', kept(mine)), **asked)
    assert {file: file.read_bytes() for file in mine.rglob('*') if file.is_file()} == before


def test_a_scenario_is_saved_as_a_new_file(mine):
    one = Scenario(description='solar: cheap', levers={'solar_cost': 0.7}, patches=['no_new_gas'])
    saving.scenario(Project(mine), 'mine', one)
    assert Project(mine).scenarios['mine'] == one


@pytest.mark.parametrize(
    ('name', 'one', 'message'),
    [
        pytest.param('base', {}, 'exists already', id='taken'),
        pytest.param('a/b', {}, 'cannot be the name of a file', id='a path'),
        pytest.param('mine', {'levers': {'nope': 1}}, "no lever 'nope'", id='no such lever'),
        pytest.param('mine', {'patches': ['nope']}, 'patches/nope.yaml does not exist', id='no such patch'),
    ],
)
def test_a_scenario_that_is_refused_leaves_no_file(mine, name: str, one: dict, message: str):
    before = {file: file.read_bytes() for file in (mine / 'scenarios').iterdir()}
    with pytest.raises(ProjectError, match=message):
        saving.scenario(Project(mine), name, Scenario(**one))
    assert {file: file.read_bytes() for file in (mine / 'scenarios').iterdir()} == before


def rewrite(root: Path, text: str, digest: str | None = 'read') -> None:
    project = Project(root)
    digest = saving.digest(project, 'model.yaml') if digest == 'read' else digest
    saving.model(project, saving.Text(digest=digest, text=text))


def test_a_model_is_written_as_it_was_typed(mine):
    before = (mine / 'model.yaml').read_text()
    typed = before.replace('p <= total * avail', 'p <= 0.9 * total * avail   # an outage').rstrip()
    rewrite(mine, typed)
    assert (mine / 'model.yaml').read_text() == typed + '\n', 'every comment and space, and a last line that ends'
    assert '0.9' in str(Project(mine).case('base').spec.constraints['capacity'].expression)


@pytest.mark.parametrize(
    ('change', 'digest', 'message'),
    [
        pytest.param(
            ('p <= total * avail', 'p <= totl * avail'), 'read', "model.yaml: Constraint 'capacity':", id='no such name'
        ),
        pytest.param(('version: 0', 'version: ['), 'read', 'model.yaml: this is not YAML:', id='no YAML'),
        pytest.param(('version: 0', 'version: 0'), 'other', 'model.yaml has changed since', id='another file by now'),
        pytest.param(('version: 0', 'version: 0'), None, 'model.yaml has changed since', id='a file by now'),
    ],
)
def test_a_model_that_is_refused_leaves_the_file_alone(mine, change: tuple, digest: str | None, message: str):
    before = (mine / 'model.yaml').read_text()
    assert change[0] in before, 'the text that is changed is there'
    with pytest.raises(ProjectError) as refused:
        rewrite(mine, before.replace(*change), digest)
    assert message in str(refused.value)
    assert (mine / 'model.yaml').read_text() == before


def test_a_path_is_no_model(mine):
    """mathspec reads a text of one line as the path of a file."""
    with pytest.raises(ProjectError, match='not a mapping of sections'):
        rewrite(mine, str(mine / 'model.yaml'))


def test_a_model_may_leave_the_rest_of_the_project_behind(mine):
    """A change of a name goes through every file that has it, and the model is the first."""
    before = (mine / 'model.yaml').read_text()
    rewrite(mine, before.replace('emissions', 'co2'))
    assert any('emissions' in problem for problem in check(Project(mine))), 'the files that still have the old name'
