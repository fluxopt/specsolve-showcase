"""A tile of an entry draws the numbers the runs have, and adds nothing up that it was not told to."""

from pathlib import Path

import polars as pl
import pytest

from workbench import Project, dashboards
from workbench.project import Tile
from workbench.runs import find
from workbench.warehouse import Warehouse


def stored(runs: Path, scenario: str, table: str) -> pl.DataFrame:
    """The values of one run as the archive has them, read without the code under test."""
    return pl.read_parquet(runs / find(runs, scenario).run / 'answer' / table / '*.parquet').with_columns(
        scenario=pl.lit(scenario)
    )


def drawn(solved: tuple[Project, Path], **tile: object) -> dict:
    return dashboards.draw(Warehouse(*solved), Tile(title='t', **tile))


def rows(found: dict, *keys: str) -> dict:
    assert 'problem' not in found, found
    return {tuple(row[key] for key in keys): row['value'] for row in found['rows'].to_dicts()}


def test_an_entry_held_at_labels_is_the_rows_of_the_archive(solved):
    found = drawn(solved, show='p', mark='area', x='hour', color='generator', facet='scenario',
                  at={'year': 2045, 'day': 'winter', 'scenario': ['base', 'carbon_cap']})  # fmt: skip
    every = pl.concat([stored(solved[1], one, 'primal/p') for one in ('base', 'carbon_cap')])
    kept = every.filter(pl.col('year') == 2045, pl.col('day') == 'winter')
    keys = ('scenario', 'hour', 'generator')
    assert rows(found, *keys) == {tuple(row[key] for key in keys): row['value'] for row in kept.to_dicts()}
    assert found['labels']['generator'] == ['solar', 'wind', 'gas'], 'technologies come in the order of their binding'


def test_what_is_put_together_is_added_up_before_a_mean_is_taken(solved):
    """The mean day of a day's output, and not the mean hour: of real days, so a typical one counts for all it stands for."""
    found = drawn(solved, show='p', mark='bar', x='year', color='generator', at={'scenario': 'base'},
                  over={'hour': 'sum', 'day': 'mean'})  # fmt: skip
    p = stored(solved[1], 'base', 'primal/p')
    days = p.group_by('year', 'generator', 'day').agg(pl.col('value').sum())
    weight = pl.read_parquet(solved[1] / find(solved[1], 'base').run / 'sources' / 'weight.parquet')
    days = days.join(weight.select('day', weight='value'), on='day')
    mean = (pl.col('value') * pl.col('weight')).sum() / pl.col('weight').sum()
    wanted = days.group_by('year', 'generator').agg(mean.alias('value'))
    assert rows(found, 'year', 'generator') == pytest.approx(
        {tuple(row[:2]): row[2] for row in wanted.select('year', 'generator', 'value').iter_rows()}
    )


def test_a_price_is_asked_for_by_its_schema(solved):
    found = drawn(solved, show='dual.carbon', mark='line', x='year', at={'scenario': 'carbon_cap'})
    wanted = {
        (year,): value
        for year, value in stored(solved[1], 'carbon_cap', 'dual/carbon').select('year', 'value').iter_rows()
    }
    assert rows(found, 'year') == pytest.approx(wanted)


@pytest.mark.parametrize(
    ('tile', 'message'),
    [
        pytest.param({'at': {'year': 2045, 'scenario': 'base'}}, "nothing says what to do with 'day'", id='a dimension left open'),
        pytest.param({'at': {'year': 2045, 'day': 'winter', 'scenario': ['base', 'carbon_cap']}}, "nothing says what to do with 'scenario'", id='two cases in one line'),
        pytest.param({'at': {'year': 'soon', 'day': 'winter', 'scenario': 'base'}}, "Could not convert string 'soon'", id='a label of another type'),
        pytest.param({'show': 'never'}, "No run has 'never' yet", id='an entry no run has'),
    ],
)  # fmt: skip
def test_a_tile_that_cannot_be_drawn_says_why(solved, tile: dict, message: str):
    found = drawn(solved, **{'show': 'p', 'mark': 'line', 'x': 'hour', 'color': 'generator'} | tile)
    assert message in found['problem']


def test_a_label_there_is_none_of_draws_nothing(solved):
    """A sum over no row is no row, and not a bar of zero."""
    assert drawn(solved, show='emissions', mark='table', at={'year': 1999, 'scenario': 'base'})['rows'].is_empty()
    assert drawn(solved, show='emissions', mark='table', at={'scenario': 'nope'}, over={'year': 'sum'})[
        'rows'
    ].is_empty()


def test_a_label_is_data_and_no_sql(solved):
    found = drawn(solved, show='emissions', mark='line', x='year', at={'scenario': "base') or ('1'='1"})
    assert found['rows'].is_empty(), 'no scenario has that name'


FILTERED = """
    title: Mine
    filters: {{scenario: one, year: {pick}}}
    tiles:
      - {{title: Capacity, show: total, mark: bar, x: generator{more}}}
    """


@pytest.mark.parametrize(
    ('more', 'pick', 'found'),
    [
        pytest.param('', 'one', [2040], id='the filter holds it'),
        pytest.param(', at: {year: 2045}', 'one', [2045], id='the tile has its own'),
        pytest.param(', facet: year', 'many', [2040], id='the filter keeps some'),
    ],
)
def test_a_filter_holds_what_a_tile_leaves_open(pathway, solved, more: str, pick: str, found: list[int]):
    _, runs = solved
    project = pathway({'dashboards/mine.yaml': FILTERED.format(more=more, pick=pick)})
    tile = dashboards.read(project, 'mine', {'scenario': ['base'], 'year': ['2040']}, runs=runs)['tiles'][0]
    wanted = stored(runs, 'base', 'primal/total').filter(pl.col('year').is_in(found))
    assert sorted(tile['rows']['value']) == pytest.approx(sorted(wanted['value']))


def test_runs_are_told_apart_by_the_names_they_are_given(solved):
    """Two runs of one scenario, before and after an edit, have one label between them."""
    project, runs = solved
    cases = {'now': find(runs, 'carbon_cap'), 'before': find(runs, 'base')}
    tile = Tile(title='t', show='emissions', mark='line', x='year', color='scenario')
    found = dashboards.draw(Warehouse(project, runs, cases), tile)
    before = stored(runs, 'base', 'expression/emissions')
    wanted = {('before', row['year']): row['value'] for row in before.to_dicts()}
    assert {at: value for at, value in rows(found, 'scenario', 'year').items() if at[0] == 'before'} == wanted
    assert found['labels']['scenario'] == ['now', 'before'], 'in the order they were given'
