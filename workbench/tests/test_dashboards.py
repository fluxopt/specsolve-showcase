"""A dashboard draws what its views return, or says why it does not."""

from pathlib import Path

import pytest

from workbench import ProjectError, dashboards, run
from workbench.project import Tile
from workbench.warehouse import Warehouse


def read(project, runs: Path, name: str = 'mine', **chosen: list[str]) -> dict:
    return dashboards.read(project, name, chosen, runs=runs)


def test_a_filter_keeps_the_rows_of_its_labels_and_every_label_its_place(solved):
    project, runs = solved
    found = read(project, runs, 'dispatch', scenario=['carbon_cap'], year=['2040'])
    output = found['tiles'][0]['rows']
    price = found['tiles'][1]['rows']
    assert price.select('scenario', 'year').unique().rows() == [('carbon_cap', 2040)]
    assert output.height == 3 * 24 * 3, 'one row per day, hour and generator'
    assert found['labels']['day'] == ['winter', 'shoulder', 'summer'], 'days come in the order of their binding'
    assert found['filters'][0]['options'] == list(project.scenarios), 'a filter offers every scenario that has run'


@pytest.mark.parametrize(
    ('chosen', 'kept'),
    [
        pytest.param({}, 'all', id='nothing chosen'),
        pytest.param({'scenario': ['nope']}, 'all', id='a label there is none of'),
        pytest.param({'scenario': ['base', 'nope']}, ['base'], id='one of two there is'),
        pytest.param({'scenario': ["' or 1=1 --"]}, 'all', id='SQL for a label'),
    ],
)
def test_what_a_filter_keeps(solved, chosen: dict[str, list[str]], kept: str | list[str]):
    project, runs = solved
    found = read(project, runs, 'pathway', **chosen)
    expected = list(project.scenarios) if kept == 'all' else kept
    assert found['filters'][0]['chosen'] == expected
    assert sorted(found['tiles'][0]['rows']['scenario']) == sorted(expected)


def test_a_filter_for_one_label_starts_at_the_first(solved):
    project, runs = solved
    assert [one['chosen'] for one in read(project, runs, 'dispatch')['filters']] == [['base'], [2030]]


def test_a_scenario_that_never_ran_has_its_place_among_the_colours(pathway, tmp_path: Path):
    project = pathway({})
    run(project, 'cheap_solar', runs=tmp_path / 'runs')
    found = read(project, tmp_path / 'runs', 'pathway')
    assert found['labels']['scenario'] == list(project.scenarios), (
        'cheap_solar keeps its colour as the others are solved'
    )
    assert found['filters'][0]['options'] == ['cheap_solar']


STACKED = """
    title: Mine
    filters: {{scenario: many}}
    tiles:
      - {{title: Capacity, view: capacity, mark: bar, x: year, y: mw{more}}}
    """


@pytest.mark.parametrize(
    ('more', 'chosen', 'message'),
    [
        pytest.param('', {}, 'several rows for year 2030', id='every technology in one bar'),
        pytest.param(
            ', color: generator', {}, 'several rows for year 2030, generator gas', id='two scenarios in one bar'
        ),
        pytest.param(', color: generator, facet: scenario', {}, None, id='told apart by a facet'),
        pytest.param(', color: generator', {'scenario': ['base']}, None, id='told apart by a filter'),
    ],
)
def test_numbers_that_would_be_drawn_as_one_are_refused(pathway, solved, more: str, chosen: dict, message: str | None):
    """Five scenarios stacked into one bar look like one that builds five times as much."""
    _, runs = solved
    tile = read(pathway({'dashboards/mine.yaml': STACKED.format(more=more)}), runs, **chosen)['tiles'][0]
    if message is None:
        assert 'problem' not in tile and tile['rows'].height > 0
    else:
        assert message in tile['problem']


def test_a_tile_with_a_problem_leaves_the_others_alone(pathway, solved):
    _, runs = solved
    project = pathway({
        'views/broken.sql': 'select nope from total',
        'views/many.sql': 'select * from range(20001)',
        'dashboards/mine.yaml': """
            title: Mine
            tiles:
              - {title: Broken, view: broken}
              - {title: Too many, view: many}
              - {title: Fine, view: headline}
            """,
    })  # fmt: skip
    broken, many, fine = read(project, runs)['tiles']
    assert 'nope' in broken['problem']
    assert 'more than 20,000 rows' in many['problem']
    assert fine['rows'].height == 5, 'one row per scenario'


def test_every_project_has_an_overview_that_comes_first(pathway, solved):
    """Until the project writes its own, which is a file like any other."""
    without = pathway({'dashboards/overview.yaml': None})
    assert list(without.dashboards) == ['overview', 'dispatch', 'pathway']
    own = pathway({'dashboards/overview.yaml': 'title: Mine\ntiles: [{title: All, summary: differences}]'})
    assert list(own.dashboards) == ['overview', 'dispatch', 'pathway']
    assert (without.dashboards['overview'].title, own.dashboards['overview'].title) == ('Overview', 'Mine')
    found = read(without, solved[1], 'overview', scenario=['base', 'carbon_cap'])
    assert found['filters'][0]['chosen'] == ['base', 'carbon_cap']
    assert [tile['summary'] for tile in found['tiles']] == ['figures', 'differences']
    assert not any({'rows', 'problem'} & tile.keys() for tile in found['tiles']), 'a summary is asked for on its own'


def test_a_text_stands_among_the_others_and_has_no_rows(pathway, solved):
    tiles = '{text: "# Why"}, {title: All, summary: figures}, {title: CO2, show: emissions, mark: line, x: year, color: scenario}'
    project = pathway({'dashboards/mine.yaml': f'title: Mine\nfilters: {{scenario: many}}\ntiles: [{tiles}]'})
    found = read(project, solved[1], 'mine', scenario=['base'])
    assert [{'rows', 'problem'} & tile.keys() for tile in found['tiles']] == [set(), set(), {'rows'}]
    assert found['tiles'][0]['text'] == '# Why'
    assert len(found['filters'][0]['options']) == 5, 'the text takes nothing from what the others are cut by'


def test_a_dashboard_there_is_none_of(solved):
    project, runs = solved
    with pytest.raises(
        ProjectError, match=r'dashboards/nope\.yaml does not exist\. There are: overview, dispatch, pathway'
    ):
        read(project, runs, 'nope')


def test_a_query_is_drawn_in_the_colours_and_the_order_of_a_dashboard(solved):
    """Labels came in the order of the rows, so a scenario had one colour on a dashboard and another beside a query."""
    project, runs = solved
    warehouse = Warehouse(project, runs)
    tile = Tile(title='t', view='v', mark='bar', x='day', y='mw', color='scenario')
    rows = warehouse.query('select scenario, day, sum(mw) as mw from dispatch group by all order by scenario desc, day')
    assert dashboards.labels(warehouse, tile, rows) == {
        'day': ['winter', 'shoulder', 'summer'],
        'scenario': list(project.scenarios),
    }
