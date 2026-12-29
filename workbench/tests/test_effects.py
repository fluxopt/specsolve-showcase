"""What makes one case differ from another is told once, at the size it has, and as the same number a chart of it draws."""

from pathlib import Path

import pytest

from workbench import dashboards, effects, query, run
from workbench.warehouse import Warehouse

SETTINGS = 'levers: {demand: {default: 1.0}, gas: {default: 1.0}}'
#: Two scenarios that ask less or more of the same two units, one in which gas is the cheap one, and one without an answer.
FILES = {
    'project.yaml': SETTINGS,
    'bindings/cost.sql': "select unit, case when unit = 'gas' then cost * $gas else cost end as value from raw.units",
    'scenarios/swap.yaml': 'levers: {gas: 0.1}',
    'scenarios/dear.yaml': 'levers: {gas: 1.1}',
}


@pytest.fixture
def moved(dispatch, tmp_path: Path):
    """What moves between the scenarios named, over the dispatch project with some of its files changed."""

    def solve(files: dict[str, str | None], *cases: str, of: str = 'quantities') -> dict[str, list[effects.Move]]:
        project = dispatch(FILES | files)
        for case in cases:
            run(project, case, runs=tmp_path / 'runs')
        return effects.moved(Warehouse(project, tmp_path / 'runs'), cases, of)

    return solve


def test_every_move_is_the_number_that_its_own_chart_draws(solved):
    project, runs = solved
    warehouse = Warehouse(project, runs)
    cases = effects.answered(warehouse)
    for of in effects.OF:
        for case, moves in effects.moved(warehouse, cases, of).items():
            for move in moves:
                rows = dashboards.draw(warehouse, move.tile)['rows'].to_dicts()
                for name, value in (('base', move.before), (case, move.after)):
                    drawn = [row['value'] for row in rows if row | move.at | {'scenario': name} == row]
                    assert drawn == ([] if value is None else [pytest.approx(value)]), (case, move.tile.show, move.at)


def test_a_cap_is_met_with_wind_in_place_of_gas(solved):
    project, runs = solved
    found = {
        of: {move.tile.show: move for move in effects.moved(Warehouse(project, runs), ['base', 'carbon_cap'], of)['carbon_cap']}
        for of in effects.OF
    }  # fmt: skip
    capex, opex, carbon = (
        found['quantities']['expression.capex'],
        found['quantities']['expression.opex'],
        found['prices']['dual.carbon'],
    )
    assert (capex.at, opex.at) == ({'generator': 'wind'}, {'generator': 'gas'})
    assert capex.after > capex.before and opex.after < opex.before
    yearly = query(project, "select avg(value) from opex join scenarios using (run) where scenario = 'base' and generator = 'gas'", runs=runs)  # fmt: skip
    assert opex.before == pytest.approx(yearly.item()), 'the years of the sweep are averaged, and not added up'
    assert (carbon.before, carbon.at) == (0, {}) and carbon.after < 0
    shares = [move.share for move in found['quantities'].values()]
    assert shares == sorted(shares, reverse=True), 'what moves most comes first'


@pytest.mark.parametrize(
    ('files', 'other', 'at', 'before', 'after'),
    [
        pytest.param({}, 'peak', {}, 130, 182, id='each unit has a part of it'),
        pytest.param({'data/demand.csv': 'time,mw\n2030-01-01 01:00:00,90\n2030-01-01 00:00:00,60\n'}, 'peak', {'unit': 'gas'}, 50, 110, id='one unit has all of it'),
        pytest.param({}, 'swap', {'unit': 'coal'}, 90, 10, id='one takes the place of the other'),
    ],
)  # fmt: skip
def test_an_entry_is_shown_at_the_label_that_has_its_change_and_whole_without_one(
    moved, files: dict, other: str, at: dict, before: float, after: float
):
    (one,) = moved(files, 'base', other)[other]
    assert (one.tile.show, one.at) == ('primal.p', at)
    assert (one.before, one.after) == pytest.approx((before, after))


#: Twice the output in all but size.
TRIFLE = {
    'model.yaml': """
        dimensions: {time: {dtype: datetime, ordered: true}, unit: {dtype: str}, site: {dtype: str}}
        relations: {located: {key: unit, values: site}}
        parameters: {cost: {dims: [unit]}, size: {dims: [unit], dtype: int}, load: {dims: [time]}}
        variables: {p: {dims: [time, unit], bounds: {lower: 0, upper: size}}}
        expressions:
          spend: {expression: 0.0001 * sum(p * cost)}
        constraints: {balance: {dims: [time], expression: "sum(p, over=unit) == load"}}
        objective: {sense: minimize, expression: sum(p * cost)}
        """,
}


@pytest.mark.parametrize(
    ('units', 'other', 'order', 'small'),
    [
        pytest.param('', 'peak', ['expression.spend', 'primal.p'], False, id='units unknown: each by itself'),
        pytest.param(
            '{p: MW, spend: MW, time: 1}', 'peak', ['primal.p', 'expression.spend'], True, id='beside a large one'
        ),
        pytest.param(
            '{p: MW, spend: MW, time: 1}', 'dear', ['expression.spend'], True, id='beside a large one that stays'
        ),
        pytest.param('{p: MW, spend: EUR, time: 1}', 'dear', ['expression.spend'], False, id='in a unit of its own'),
    ],
)
def test_a_trifle_does_not_come_before_what_is_large_in_the_same_unit(
    moved, units: str, other: str, order: list[str], small: bool
):
    found = moved(TRIFLE | {'project.yaml': f'{SETTINGS}\nunits: {units or "{}"}'}, 'base', other)[other]
    assert [one.tile.show for one in found] == order, 'what moves most comes first'
    share = next(one.share for one in found if one.tile.show == 'expression.spend')
    assert (share < 0.01) is small


#: One day of the year is a cold one, and gas is needed on that day alone.
SEASONS = {
    'model.yaml': """
        dimensions: {day: {dtype: str}, unit: {dtype: str}}
        parameters: {cost: {dims: [unit]}, size: {dims: [unit], dtype: int}, load: {dims: [day]}, often: {dims: [day]}}
        variables: {p: {dims: [day, unit], bounds: {lower: 0, upper: size}}}
        constraints: {balance: {dims: [day], expression: "sum(p, over=unit) == load"}}
        objective: {sense: minimize, expression: sum(p * cost * often)}
        """,
    'data/days.csv': 'day,mwh,often\nusual,10,364\ncold,40,1\n',
    'bindings/day.sql': 'select day from raw.days order by day desc',
    'bindings/load.sql': 'select day, mwh * $demand as value from raw.days',
    'bindings/often.sql': 'select day, often as value from raw.days',
    'bindings/time.sql': None,
    'bindings/site.sql': None,
    'bindings/located.sql': None,
}


@pytest.mark.parametrize(
    ('weights', 'at', 'after', 'by', 'most'),
    [
        pytest.param('{day: often}', {}, 20 + 25.5 / 365, 25.5 / 365, 20 + 25.5 / 365, id='one day of 365'),
        pytest.param(
            '{}', {'day': 'cold'}, 45.5, 25.5 / 2, (364 * 20 + 45.5) / 2, id='one label of two that count the same'
        ),
    ],
)
def test_a_price_that_moves_on_one_day_moves_the_average_by_what_the_day_stands_for(
    moved, weights: str, at: dict, after: float, by: float, most: float
):
    """The cold day was named with all of its change, as if it stood for as many days as the usual one."""
    files = SEASONS | {'project.yaml': f'{SETTINGS}\nweights: {weights}'}
    (price,) = moved(files, 'base', 'peak', of='prices')['peak']
    assert (price.tile.show, price.at) == ('dual.balance', at)
    assert (price.before, price.after) == pytest.approx((20, after))
    assert price.share == pytest.approx(by / most), 'of the average that there is'


def test_a_number_there_is_none_of_moves_nothing(moved):
    """Output per load has no value where the load is zero, in either case."""
    met = 'expressions: {met: {expression: "sum(p, over=unit) / load"}}'
    model = SEASONS['model.yaml'].replace('constraints:', f'{met}\n        constraints:')
    files = SEASONS | {'model.yaml': model, 'data/days.csv': 'day,mwh,often\nusual,0,364\ncold,40,1\n'}
    assert [move.tile.show for move in moved(files, 'base', 'peak')['peak']] == ['primal.p'], 'met is 1 or nothing'


def test_a_rule_that_only_one_case_has_is_told_with_its_price(solved):
    project, runs = solved
    prices = effects.moved(Warehouse(project, runs), ['base', 'no_new_gas'], 'prices')['no_new_gas']
    rule = next(move for move in prices if move.tile.show == 'dual.no_new_gas')
    assert (rule.before, rule.at) == (None, {'generator': 'gas'})
    assert rule.after < 0


def test_a_case_beside_itself_moves_nothing_and_one_alone_has_no_other(solved):
    warehouse = Warehouse(*solved)
    assert effects.read(*solved, 'base', 'base')['quantities'] == []
    assert effects.moved(warehouse, ['base'], 'quantities') == {}


def test_the_reference_comes_first_and_what_has_no_answer_is_left_out(dispatch, tmp_path: Path):
    project = dispatch(FILES | {'project.yaml': f'{SETTINGS}\nreference: peak'})
    runs = tmp_path / 'runs'
    for scenario in ('swap', 'peak', 'impossible', 'base'):
        run(project, scenario, runs=runs)
    run(project, 'base', {'demand': 0.5}, runs=runs)
    warehouse = Warehouse(project, runs)
    assert list(project.scenarios) == ['peak', 'base', 'dear', 'impossible', 'swap'], 'then by name'
    everything = ['peak', 'base', 'swap', 'base demand=0.5']
    assert effects.answered(warehouse) == everything, 'what was tried comes last, and impossible not at all'
    assert effects.answered(warehouse, ['swap', 'peak', 'nope']) == ['peak', 'swap'], 'in order, whoever asks'


def test_the_effect_of_a_change_has_the_figures_of_both(solved):
    found = effects.read(*solved, 'base', 'no_new_gas')
    figures = {row['scenario']: row['cost'] for row in found['figures'].to_dicts()}
    assert figures.keys() == {'one', 'other'} and figures['one'] < figures['other']
    assert found['quantities'] and found['prices']


def test_a_run_without_an_answer_has_no_effect_to_tell(dispatch, tmp_path: Path):
    project = dispatch({})
    for scenario in ('base', 'impossible'):
        run(project, scenario, runs=tmp_path / 'runs')
    nothing = {'figures': None, 'quantities': [], 'prices': []}
    assert effects.read(project, tmp_path / 'runs', 'base', 'impossible') == nothing


def test_a_project_without_figures_has_the_objective_and_a_sweep_has_none(dispatch, pathway, solved, tmp_path: Path):
    project = dispatch({})
    for scenario in ('base', 'peak', 'impossible'):
        run(project, scenario, runs=tmp_path / 'runs')
    rows = effects.figures(Warehouse(project, tmp_path / 'runs')).sort('scenario').rows()
    assert rows == [('base', pytest.approx(3620)), ('peak', pytest.approx(5731))], 'no row for what has no answer'
    settings = (solved[0].root / 'project.yaml').read_text().replace('figures: headline', '')
    assert effects.figures(Warehouse(pathway({'project.yaml': settings}), solved[1])) is None, (
        'four objectives are not one figure'
    )


def test_the_parts_of_the_cost_add_up_to_it(solved):
    project, runs = solved
    parts = query(
        project,
        'select scenario, sum(p.cost) as parts, any_value(h.cost) as cost '
        'from cost_parts as p join headline as h using (scenario) group by scenario',
        runs=runs,
    )
    assert parts['parts'].to_list() == pytest.approx(parts['cost'].to_list())
    assert set(parts['scenario']) == set(project.scenarios)
