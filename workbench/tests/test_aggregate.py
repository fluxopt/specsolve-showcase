"""Numbers put together are what a plain loop over the archive's rows makes of them, however a tile asks for it."""

import random
from collections import defaultdict
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path

import polars as pl
import pytest
from conftest import DISPATCH, PATHWAY, write

from workbench import Project, dashboards, entries, run
from workbench.project import Tile
from workbench.runs import find
from workbench.warehouse import Warehouse

#: Two seasons that stand for unlike numbers of days, sixty hours of time, and units of which two run now and then.
SEASONS = {
    'project.yaml': 'levers: {demand: {default: 1.0}}\nweights: {season: days}',
    'model.yaml': """
        dimensions:
          season: {dtype: str}
          time: {dtype: datetime, ordered: true}
          unit: {dtype: str}
        parameters:
          days: {dims: [season]}
          cost: {dims: [unit]}
          avail: {dims: [time, unit], missing: 0.75}
          open: {dims: [time, unit], dtype: bool}
          load: {dims: [season, time]}
        variables:
          p: {dims: [season, time, unit], where: open, bounds: {lower: 0}}
          store: {dims: [season, time], bounds: {lower: 0, upper: 20}}
          fed: {dims: [season, time], bounds: {lower: -10, upper: 10}}
        expressions:
          spend: {expression: "cost * p"}
          yearly: {expression: "days * fed"}
          share: {expression: "fed / load"}
        constraints:
          limit: {dims: [season, time, unit], expression: p <= 200 * avail}
          balance: {dims: [season, time], expression: "sum(p, over=unit) - fed == load"}
          carried: {dims: [season, time], expression: "store == shift(store, along=time, offset=1, edge='wrap') + fed"}
        objective: {sense: minimize, expression: sum(days * spend)}
        """,
    'bindings/season.sql': "select unnest(['winter', 'summer']) as season order by season desc",
    'bindings/time.sql': """
        select unnest(range(timestamp '2030-01-01 05:00', timestamp '2030-01-03 17:00', interval 1 hour)) as time
        order by time
        """,
    'bindings/unit.sql': "select unnest(['coal', 'gas', 'peat', 'sun']) as unit order by unit",
    'bindings/days.sql': "select * from (values ('winter', 200.0), ('summer', 165.0)) as t(season, value)",
    'bindings/cost.sql': "select * from (values ('coal', 20.0), ('gas', 45.5), ('peat', 30.0), ('sun', 1.0)) t(unit, value)",
    'bindings/avail.sql': """
        select time, 'sun' as unit, greatest(0, sin((hour(time) - 6) * pi() / 12)) as value
        from (select unnest(range(timestamp '2030-01-01 05:00', timestamp '2030-01-03 17:00', interval 1 hour)) as time)
        """,
    'bindings/open.sql': """
        select time, unit, unit in ('gas', 'sun') or hour(time) % 5 > 1 as value
        from (select unnest(range(timestamp '2030-01-01 05:00', timestamp '2030-01-03 17:00', interval 1 hour)) as time)
        cross join (select unnest(['coal', 'gas', 'peat', 'sun']) as unit)
        """,
    'bindings/load.sql': """
        select season, time, $demand * (50 + 20 * cos(hour(time) / 4) + if(season = 'winter', 15, 0)) as value
        from (select unnest(range(timestamp '2030-01-01 05:00', timestamp '2030-01-03 17:00', interval 1 hour)) as time)
        cross join (select unnest(['winter', 'summer']) as season)
        """,
    'places/season.sql': "select 'winter' as season, 11 as lon, 47.5 as lat",
    'scenarios/base.yaml': '',
    'scenarios/peak.yaml': 'levers: {demand: 1.4}',
}  # fmt: skip
DAYS = {'winter': 200.0, 'summer': 165.0}
UNITS = ['coal', 'gas', 'peat', 'sun']
TIMES = [datetime(2030, 1, 1, 5) + timedelta(hours=at) for at in range(60)]
CASES = ['base', 'peak']
LABELS = {'scenario': CASES, 'season': list(DAYS), 'time': TIMES, 'unit': UNITS}

type Rows = dict[tuple, float]


@pytest.fixture(scope='module')
def seasons(tmp_path_factory: pytest.TempPathFactory) -> tuple[Project, Path]:
    root = tmp_path_factory.mktemp('seasons')
    project, runs = write(root / 'project', SEASONS), root / 'runs'
    for scenario in CASES:
        assert run(project, scenario, runs=runs)[0].status == 'optimal'
    return project, runs


def archived(runs: Path, table: str) -> tuple[list[str], Rows]:
    """What the archive has of an entry in both runs, with what the model makes of it, by nobody's code but this test's."""
    schema, name = table.split('.')
    folder = 'sources' if schema == 'source' else f'answer/{schema}'
    found: Rows = {}
    for case in CASES:
        frame = pl.read_parquet(runs / find(runs, case).run / folder / f'{name}.parquet').drop('specsolve_run')
        dims = [dim for dim in frame.columns if dim != 'value']
        found |= {(case, *(row[dim] for dim in dims)): row['value'] for row in frame.to_dicts()}
    if table == 'source.avail':
        found = {
            (case, at, unit): found.get((case, at, unit), 0.75) for case in CASES for at in TIMES for unit in UNITS
        }
    if schema == 'dual':
        found = {key: value / DAYS[key[1]] for key, value in found.items()}
    return ['scenario', *dims], found


STEPS: dict[str, Callable[[datetime], datetime]] = {
    'hour': lambda at: at,
    'day': lambda at: at.replace(hour=0),
    'week': lambda at: at.replace(hour=0) - timedelta(days=at.weekday()),
    'month': lambda at: at.replace(day=1, hour=0),
}


#: What a time has in common with others.
PARTS: dict[str, Callable[[datetime], int | str]] = {
    'time.hour': lambda at: at.hour,
    'time.weekday': lambda at: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][at.weekday()],
    'time.month': lambda at: at.strftime('%b'),
}


def put(dims: list[str], rows: Rows, tile: dict, counted: bool) -> Rows:
    """The numbers of *tile* by the plainest loop there is: one pass over the rows for each way to put them together."""
    parts = [one for one in tile['drawn'] if one in PARTS]
    if parts:
        at = dims.index('time')
        rows = {(*key, *(PARTS[one](key[at]) for one in parts)): value for key, value in rows.items()}
        dims = [*dims, *parts]
    keep = {dim: set(some if isinstance(some, list) else [some]) for dim, some in tile['at'].items()}
    ends = {dim: tuple(map(datetime.fromisoformat, some)) for dim, some in tile['range'].items()}
    if ends and len(tile['range']['time'][1]) == 10:
        ends['time'] = (ends['time'][0], ends['time'][1] + timedelta(hours=23))
    rows = {
        key: value
        for key, value in rows.items()
        if all(one in keep.get(dim, {one}) for dim, one in zip(dims, key, strict=True))
        and all(ends[dim][0] <= one <= ends[dim][1] for dim, one in zip(dims, key, strict=True) if dim in ends)
    }
    how = dict.fromkeys(tile['every'], 'mean') | dict.fromkeys(['time'] if parts else [], 'mean') | tile['over']
    for one in ('sum', 'mean', 'max', 'min'):
        now = [dim for dim in dims if how.get(dim) == one]
        if not now:
            continue
        groups = defaultdict(list)
        for key, value in rows.items():
            named = dict(zip(dims, key, strict=True))
            weight = DAYS[named['season']] if counted and 'season' in now else 1.0
            to = [
                STEPS[tile['every'][dim]](named[dim]) if dim in now else named[dim]
                for dim in dims
                if dim not in now or dim in tile['every']
            ]
            groups[tuple(to)].append((value, weight))
        dims = [dim for dim in dims if dim not in now or dim in tile['every']]
        rows = {
            key: {
                'sum': lambda some: sum(value * weight for value, weight in some),
                'mean': lambda some: sum(value * weight for value, weight in some) / sum(weight for _, weight in some),
                'max': lambda some: max(value for value, _ in some),
                'min': lambda some: min(value for value, _ in some),
            }[one](some)
            for key, some in groups.items()
        }
    shown = [at for at, dim in enumerate(dims) if dim in tile['drawn']]
    return {tuple(key[at] for at in shown): value for key, value in rows.items()}


def asked(dims: list[str], pick: random.Random) -> dict:
    """A tile that puts each dimension somewhere, at random."""
    tile = {'drawn': [], 'at': {}, 'range': {}, 'every': {}, 'over': {}}
    for dim in pick.sample(dims, len(dims)):
        role = pick.choice(['drawn', 'drawn', 'at', 'over', 'over'])
        if role == 'drawn' and len(tile['drawn']) < 3:
            tile['drawn'].append(dim)
            if dim == 'time' and pick.random() < 0.7:
                tile['every'][dim] = pick.choice(list(STEPS))
                if pick.random() < 0.7:
                    tile['over'][dim] = pick.choice(['sum', 'mean', 'max', 'min'])
        elif role == 'at':
            tile['at'][dim] = pick.choice(LABELS[dim])
        else:
            tile['over'][dim] = pick.choice(['mean', 'max', 'min'] + ['sum'] * 3 * (dim != 'scenario'))
        if dim not in tile['at'] and pick.random() < 0.4:
            if dim == 'time':
                first, last = sorted(pick.sample(TIMES, 2))
                tile['range'][dim] = [
                    first.isoformat(),
                    last.date().isoformat() if pick.random() < 0.5 else last.isoformat(),
                ]
            else:
                tile['at'][dim] = pick.sample(LABELS[dim], 2)
    if 'time' in dims and pick.random() < 0.4:
        parts = pick.sample(list(PARTS), pick.choice([1, 1, 2]))[: 3 - len(tile['drawn'])]
        if parts and 'time' in tile['drawn']:
            tile['every'].setdefault('time', pick.choice(list(STEPS)))
        if parts and pick.random() < 0.5 and tile['over'].get('time') == 'mean':
            del tile['over']['time']
        tile['drawn'] += parts
    return tile


@pytest.mark.parametrize(
    'table', ['primal.p', 'source.avail', 'source.load', 'dual.balance', 'expression.spend', 'expression.yearly']
)
def test_a_tile_is_what_a_plain_loop_makes_of_the_rows(seasons, table: str):
    """Forty tiles of each entry. ``yearly`` has the days in it already, so nothing counts them again."""
    project, runs = seasons
    warehouse, pick = Warehouse(project, runs), random.Random(table)
    dims, rows = archived(runs, table)
    wrong, seen, parted = [], 0, 0
    for _ in range(40):
        one = asked(dims, pick)
        channels = dict(zip(('x', 'color', 'facet'), one['drawn'], strict=False))
        at = {
            dim: [str(label) for label in some] if isinstance(some, list) else str(some)
            for dim, some in one['at'].items()
        }
        tile = Tile(title='t', show=table, **channels, at=at, **{key: one[key] for key in ('range', 'every', 'over')})
        found = dashboards.draw(warehouse, tile)
        if 'problem' in found:
            wrong.append((one, found['problem']))
            continue
        want = put(dims, rows, one, counted=table != 'expression.yearly')
        columns = [dim for dim in [*dims, *(part for part in one['drawn'] if part in PARTS)] if dim in one['drawn']]
        parted += columns != [dim for dim in columns if dim in dims]
        have = {tuple(row[dim] for dim in columns): row['value'] for row in found['rows'].to_dicts()}
        seen += len(want)
        if have != pytest.approx(want, rel=1e-9, abs=1e-9):
            wrong.append((one, list(want.items())[:3], list(have.items())[:3]))
    assert not wrong, f'{len(wrong)} of 40 tiles differ, the first being {wrong[0]}'
    assert seen > 100, 'the tiles have numbers to compare'
    assert parted > 5 or 'time' not in dims, 'and some of them tell the hours of a day apart'


@pytest.mark.parametrize('table', ['primal.p', 'source.load', 'dual.balance', 'expression.spend', 'expression.yearly'])
def test_a_duration_curve_is_true_at_every_point_it_has(seasons, table: str):
    """Twenty curves of each entry: as long as a point says, a plain loop finds numbers as high as it, and no longer.

    ``yearly`` has the days in it, and an hour of winter lasts as many days all the same.
    """
    project, runs = seasons
    warehouse, pick = Warehouse(project, runs), random.Random(table)
    dims, rows = archived(runs, table)
    seen = 0
    for _ in range(20):
        lasting = pick.choice([['time'], ['season', 'time'], ['time', 'season']])
        rest = pick.sample([dim for dim in dims if dim not in lasting], len(dims) - len(lasting))
        put_together = {
            dim: pick.choice(['sum', 'mean', 'max', 'min']) for dim in rest if dim not in ('scenario', 'season')
        }
        over = {dim: how for dim, how in put_together.items() if pick.random() < 0.6}
        shown = [dim for dim in rest if dim not in over]
        at = {dim: pick.choice(LABELS[dim]) for dim in shown[2:]}
        ends = {'time': ['2030-01-02', '2030-01-02']} if pick.random() < 0.3 else {}
        one = {'drawn': [*lasting, *shown[:2]], 'at': at, 'range': ends, 'every': {}, 'over': over}
        channels = dict(zip(('color', 'facet'), shown, strict=False))
        found = dashboards.draw(
            warehouse,
            Tile(title='t', show=table, mark='line', duration=lasting, **channels, at=at, range=ends, over=over),
        )
        assert 'problem' not in found, (one, found)
        curves = defaultdict(list)
        for key, value in put(dims, rows, one, counted=table != 'expression.yearly').items():
            named = dict(zip([dim for dim in dims if dim in one['drawn']], key, strict=True))
            lasts = DAYS[named['season']] if 'season' in lasting else 1.0
            curves[tuple(named[dim] for dim in shown[:2])].append((value, lasts))
        points = defaultdict(list)
        for row in found['rows'].to_dicts():
            points[tuple(row[dim] for dim in shown[:2])].append((row['duration'], row['value']))
        assert points.keys() == curves.keys(), one
        for name, some in points.items():
            numbers = curves[name]
            for lasts, value in some:
                higher = sum(weight for number, weight in numbers if number > value + 1e-9)
                as_high = sum(weight for number, weight in numbers if number >= value - 1e-9)
                assert higher < lasts <= as_high, (one, name, value)
            values = [value for _, value in some]
            every = [value for value, _ in numbers]
            assert (max(values), min(values)) == pytest.approx((max(every), min(every))), 'both ends are there'
            seen += len(some)
    assert seen > 100, 'the curves have points to compare'


def test_a_long_curve_loses_no_more_than_a_pixel(tmp_path, dispatch):
    """Points that a chart cannot tell apart are left out, and the peak and the last hour never are."""
    hours = "select unnest(range(timestamp '2030-01-01', timestamp '2031-01-01', interval 1 hour)) as time"
    long = {
        'bindings/time.sql': f'{hours} order by time',
        'bindings/load.sql': f'select time, 1 + 40 * abs(sin(epoch(time) / 7919)) + if(epoch(time) % 1e6 = 0, 9, 0) as value from ({hours})',
    }  # fmt: skip
    project = dispatch(long)
    run(project, 'base', runs=tmp_path)
    warehouse = Warehouse(project, tmp_path)
    tile = Tile(title='t', show='load', mark='line', duration=['time'], at={'scenario': 'base'})
    points = dashboards.draw(warehouse, tile)['rows']
    numbers = pl.read_parquet(tmp_path / find(tmp_path, 'base').run / 'sources' / 'load.parquet')['value']
    assert numbers.len() == 8760
    assert 200 < points.height < 802, 'enough for a chart, whatever the length of the year'
    curve = numbers.sort(descending=True).to_list()
    peak, least = curve[0], curve[-1]
    assert (points['value'][0], points['value'][-1]) == pytest.approx((peak, least))
    assert points['duration'][-1] == 8760
    before = (0.0, peak)
    for lasts, value in points.select('duration', 'value').iter_rows():
        for hour in range(int(before[0]), int(lasts)):
            off = max(abs(curve[hour] - value) / (peak - least), abs(hour - before[0]) / 8760)
            assert off <= 1 / 400 + 1e-9, 'a number left out is within a pixel of what is drawn, across and up'
        before = (lasts, value)


def drawn(seasons: tuple[Project, Path], **tile: object) -> dict:
    return dashboards.draw(Warehouse(*seasons), Tile(title='t', **tile))


@pytest.mark.parametrize(
    ('tile', 'said'),
    [
        pytest.param({'show': 'p', 'x': 'unit', 'at': {'scenario': 'base'}, 'over': {'season': 'mean', 'time': 'max'}}, 'The average over season (2, counted by days), then the highest over time (60).', id='in the order it is done'),
        pytest.param({'show': 'p', 'x': 'time', 'every': {'time': 'day'}, 'at': {'scenario': 'base', 'season': 'winter'}, 'over': {'unit': 'sum'}}, 'Added up over unit (4), then the average over each day. At season winter.', id='steps and what is held'),
        pytest.param({'show': 'p', 'x': 'season', 'range': {'time': ['2030-01-02', '2030-01-02']}, 'at': {'scenario': 'base', 'unit': ['gas', 'sun']}, 'over': {'unit': 'sum', 'time': 'sum'}}, 'Added up over time (24 of 60) and unit (2 of 4). At time 2030-01-02 to 2030-01-02.', id='a part of the labels, the last day whole'),
        pytest.param({'show': 'dual.balance', 'x': 'time', 'at': {'scenario': 'base', 'season': 'winter'}}, 'At season winter. Divided by days, to be the price of one.', id='a price'),
        pytest.param({'show': 'avail', 'x': 'unit', 'at': {'scenario': 'base'}, 'over': {'time': 'mean'}}, 'The average over time (60). A row that the data leaves out is 0.75, as in the model.', id='a filled row'),
        pytest.param({'show': 'load', 'x': 'time', 'every': {'time': 'day'}, 'at': {'scenario': 'base'}, 'over': {'season': 'mean'}}, 'The average over season (2, counted by days) and each day.', id='the steps last'),
        pytest.param({'show': 'load', 'mark': 'line', 'duration': ['season', 'time'], 'at': {'scenario': 'base'}}, 'Sorted from the highest, over season (2, counted by days) and time (60).', id='a duration curve'),
        pytest.param({'show': 'p', 'mark': 'line', 'duration': ['time'], 'at': {'scenario': 'base', 'season': 'winter'}, 'range': {'time': ['2030-01-02', '2030-01-02']}, 'over': {'unit': 'sum'}}, 'Added up over unit (4), then sorted from the highest, over time (24 of 60). At season winter and time 2030-01-02 to 2030-01-02.', id='a duration curve of a sum'),
        pytest.param({'show': 'load', 'x': 'time.hour', 'at': {'scenario': 'base'}, 'over': {'season': 'mean'}}, 'The average over season (2, counted by days) and each hour of the day.', id='an average day'),
        pytest.param({'show': 'p', 'x': 'time.hour', 'at': {'scenario': 'base', 'season': 'winter'}, 'over': {'unit': 'mean'}}, 'The average over unit (4) and each hour of the day. At season winter.', id='what is put together whole comes first'),
        pytest.param({'show': 'load', 'mark': 'cells', 'x': 'time', 'y': 'time.hour', 'every': {'time': 'day'}, 'at': {'scenario': 'base', 'season': 'winter'}}, 'The average over each hour of each day. At season winter.', id='a day beside a day'),
        pytest.param({'show': 'load', 'mark': 'cells', 'x': 'time.month', 'y': 'time.weekday', 'at': {'scenario': 'base', 'season': 'winter'}, 'over': {'time': 'max'}}, 'The highest over each month of the year and weekday. At season winter.', id='two parts'),
        pytest.param({'show': 'store', 'x': 'season', 'over': {'time': 'mean', 'scenario': 'max'}}, 'The average over time (60), then the highest over 2 scenarios.', id='over the scenarios'),
    ],
)  # fmt: skip
def test_a_tile_says_what_was_done(seasons, tile: dict, said: str):
    assert drawn(seasons, **tile)['said'] == said


def test_nothing_put_together_is_no_row_rather_than_an_empty_one(seasons):
    tile = {'show': 'cost', 'mark': 'table', 'at': {'unit': ['oil']}, 'over': {'unit': 'sum', 'scenario': 'max'}}
    assert drawn(seasons, **tile)['rows'].is_empty(), 'no unit is called oil'


NOT_WHOLE = 'The first and the last day of time are not whole, so less is added up there.'


@pytest.mark.parametrize(
    ('tile', 'mind'),
    [
        pytest.param({'show': 'store', 'x': 'season', 'over': {'time': 'sum'}}, ['store is a stock along time, so its average over time is usually what is meant, and not a sum.'], id='a stock added up over time'),
        pytest.param({'show': 'store', 'x': 'time', 'over': {'season': 'sum'}}, [], id='a stock added up over anything else'),
        pytest.param({'show': 'cost', 'mark': 'table', 'over': {'unit': 'sum'}}, ['cost is a rate, which the model multiplies, so its average over unit is usually what is meant, and not a sum.'], id='a rate added up'),
        pytest.param({'show': 'p', 'x': 'season', 'over': {'unit': 'sum', 'time': 'mean'}}, [], id='a sum has a row wherever one of its parts does'),
        pytest.param({'show': 'p', 'x': 'unit', 'at': {'season': 'winter'}, 'over': {'time': 'mean'}}, ['p has no row at some labels. Those are left out of the average, and do not count as zero.'], id='an average with gaps'),
        pytest.param({'show': 'p', 'x': 'unit', 'at': {'season': 'winter', 'unit': ['gas', 'sun']}, 'over': {'time': 'mean'}}, [], id='an average of labels without a gap'),
        pytest.param({'show': 'load', 'x': 'time', 'at': {'season': 'winter'}, 'every': {'time': 'day'}, 'over': {'time': 'sum'}}, [NOT_WHOLE], id='days cut short'),
        pytest.param({'show': 'load', 'x': 'time', 'at': {'season': 'winter'}, 'every': {'time': 'day'}, 'over': {'time': 'sum'}, 'range': {'time': ['2030-01-02', '2030-01-02']}}, [], id='a whole day'),
        pytest.param({'show': 'load', 'x': 'time', 'at': {'season': 'winter'}, 'every': {'time': 'day'}}, [], id='an average needs no whole day'),
        pytest.param({'show': 'yearly', 'x': 'time', 'every': {'time': 'day'}, 'over': {'time': 'sum', 'season': 'mean'}, 'range': {'time': ['2030-01-02', '2030-01-02']}}, [], id='an average of whole days, which are fewer than the hours'),
        pytest.param({'show': 'load', 'x': 'time.hour', 'at': {'season': 'winter'}, 'over': {'time': 'sum'}}, ['Not every hour of the day has as many labels of time, so less is added up at some.'], id='hours that some days have not'),
        pytest.param({'show': 'load', 'x': 'time.hour', 'at': {'season': 'winter'}, 'over': {'time': 'sum'}, 'range': {'time': ['2030-01-02', '2030-01-02']}}, [], id='hours of whole days'),
        pytest.param({'show': 'load', 'x': 'time.hour', 'facet': 'time', 'every': {'time': 'day'}, 'at': {'season': 'winter'}, 'over': {'time': 'sum'}}, [], id='each hour of each day alone'),
        pytest.param({'show': 'load', 'x': 'time.hour', 'at': {'season': 'winter'}}, [], id='an average needs no whole days'),
        pytest.param({'show': 'p', 'x': 'time.hour', 'at': {'season': 'winter', 'unit': 'coal'}}, ['p has no row at some labels. Those are left out of the average, and do not count as zero.'], id='an average day with gaps'),
        pytest.param({'show': 'p', 'x': 'time.hour', 'at': {'unit': 'coal'}, 'over': {'time': 'sum', 'season': 'mean'}, 'range': {'time': ['2030-01-02', '2030-01-02']}}, [], id='no row is none of a sum, whatever comes after'),
        pytest.param({'show': 'share', 'x': 'season', 'over': {'time': 'sum'}}, ['share is a ratio, so its average over time is usually what is meant, and not a sum.'], id='a ratio added up'),
    ],
)  # fmt: skip
def test_what_a_reader_has_to_know(seasons, tile: dict, mind: list[str]):
    at = {'scenario': 'base'} | tile.get('at', {})
    assert drawn(seasons, **{'mark': 'bar'} | tile | {'at': at})['mind'] == mind


def test_a_number_goes_in_steps_from_its_first_label(solved):
    """Of hours that start at one, the first day is 1 to 24, and not what is left of a day that starts at zero."""
    project, runs = solved
    at = {'scenario': 'base', 'year': 2030, 'day': 'winter'}
    found = drawn((project, runs), show='load', mark='line', x='hour', every={'hour': 6}, over={'hour': 'sum'}, at=at)
    rows = pl.read_parquet(runs / find(runs, 'base').run / 'sources' / 'load.parquet')
    load = rows.filter(pl.col('year') == 2030, pl.col('day') == 'winter').sort('hour')['value'].to_list()
    assert found['rows']['hour'].to_list() == [0, 6, 12, 18]
    assert found['rows']['value'].to_list() == pytest.approx([sum(load[at : at + 6]) for at in range(0, 24, 6)])
    assert found['mind'] == [], 'every step is whole'


def test_what_a_sweep_hands_on_is_a_stock_along_it(solved):
    """The fleet of 2030 stands in 2035 too, so four years of it added up is no fleet."""
    at, over = {'scenario': 'base'}, {'year': 'sum'}
    assert 'stock along year' in drawn(solved, show='total', mark='bar', x='generator', at=at, over=over)['mind'][0]
    assert 'stock' not in str(drawn(solved, show='emissions', mark='table', at=at, over=over)['mind'])
    assert drawn(solved, show='existing', mark='bar', x='generator', at=at)['mind'] == [
        'This is what the first year starts from. Each later one takes it from total.'
    ], 'the data has the first year alone'


def test_a_typical_day_counts_as_often_as_it_stands_for(solved):
    """The total is the one the model's own objective pays for, and the price that of one day."""
    project, runs = solved
    at = {'scenario': 'base'}
    p = drawn(solved, show='p', mark='bar', x='year', color='generator', at=at, over={'day': 'sum', 'hour': 'sum'})
    cost = pl.read_parquet(runs / find(runs, 'base').run / 'sources' / 'cost.parquet').drop('specsolve_run')
    opex = drawn(solved, show='opex', mark='bar', x='year', color='generator', at=at)['rows']
    paid = p['rows'].join(cost, on=['year', 'generator'], suffix='_cost').sort('year', 'generator')
    want = opex.sort('year', 'generator')['value'].to_list()
    assert (paid['value'] * paid['value_cost']).to_list() == pytest.approx(want)
    price = drawn(solved, show='dual.balance', mark='cells', x='hour', y='day', at=at | {'year': 2045})['rows']
    view = Warehouse(project, runs).query(
        "select hour, day, price from power_price where scenario = 'base' and year = 2045"
    )
    both = price.join(view, on=['hour', 'day'])
    assert both.height == 72, 'every hour of three days'
    assert both['value'].to_list() == pytest.approx(both['price'].to_list())


@pytest.mark.parametrize(
    ('changed', 'message'),
    [
        pytest.param({'project.yaml': 'levers: {demand: {default: 1.0}}\nweights: {season: never}'}, "No run has 'never', which project.yaml counts each season by", id='no such parameter'),
        pytest.param({'project.yaml': 'levers: {demand: {default: 1.0}}\nweights: {time: open}'}, 'Binder Error', id='no number'),
    ],
)  # fmt: skip
def test_a_weight_that_cannot_be_one_is_a_problem_and_no_wrong_number(seasons, tmp_path, changed: dict, message: str):
    _, runs = seasons
    project = write(tmp_path / 'project', SEASONS | changed)
    found = drawn(
        (project, runs), show='p', x='unit', mark='bar', at={'scenario': 'base'}, over={'season': 'sum', 'time': 'sum'}
    )
    assert message in found['problem']


@pytest.mark.parametrize(
    ('tile', 'rate'),
    [
        pytest.param({'show': 'p', 'color': 'unit', 'over': {'time': 'sum'}}, False, id='energy adds up'),
        pytest.param({'show': 'store', 'over': {'time': 'mean'}}, False, id='what is stored in two seasons does too'),
        pytest.param({'show': 'share', 'over': {'time': 'mean'}}, True, id='a share does not'),
        pytest.param({'show': 'dual.balance', 'over': {'time': 'mean'}}, True, id='nor does a price'),
        pytest.param({'show': 'days'}, True, id='nor what counts days'),
    ],
)  # fmt: skip
def test_a_map_has_the_places_and_whether_a_size_says_something(seasons, tile: dict, rate: bool):
    found = drawn(seasons, mark='map', x='season', at={'scenario': 'base'}, **tile)
    assert found['places'] == {'winter': (11, 47.5)}, 'summer has none, which the page says'
    assert {row['season'] for row in found['rows'].to_dicts()} == {'winter', 'summer'}, (
        'and has its numbers all the same'
    )
    assert found['rate'] is rate


@pytest.mark.parametrize(
    'tile',
    [
        pytest.param({'show': 'share', 'color': 'time'}, id='shares'),
        pytest.param({'show': 'p', 'color': 'time', 'every': {'time': 'day'}, 'over': {'unit': 'sum'}}, id='the means of days'),
        pytest.param({'show': 'p', 'color': 'time.hour', 'over': {'unit': 'sum'}}, id='the means of an hour of all days'),
        pytest.param({'show': 'p', 'color': 'unit', 'over': {'time': 'max'}}, id='peaks'),
    ],
)  # fmt: skip
def test_a_pie_is_of_parts_that_add_up(seasons, tile: dict):
    found = drawn(seasons, mark='map', x='season', at={'scenario': 'base'}, **tile)
    assert f'do not add up over {tile["color"]}, so a pie of them is no whole.' in found['problem']


@pytest.mark.parametrize('over', ['sum', 'mean'])
def test_a_pie_of_technologies_adds_up(seasons, over: str):
    assert 'rows' in drawn(
        seasons, show='p', mark='map', x='season', color='unit', at={'scenario': 'base'}, over={'time': over}
    )


def test_a_pie_of_days_adds_up_once_each_is_a_sum(seasons):
    tile = {'show': 'p', 'color': 'time', 'every': {'time': 'day'}, 'over': {'unit': 'sum', 'time': 'sum'}}
    assert 'rows' in drawn(seasons, mark='map', x='season', at={'scenario': 'base'}, **tile)


def test_a_map_without_its_places_is_a_problem_of_its_own(seasons):
    tile = {
        'show': 'p',
        'mark': 'map',
        'x': 'unit',
        'over': {'time': 'sum', 'season': 'sum'},
        'at': {'scenario': 'base'},
    }
    assert drawn(seasons, **tile)['problem'] == 'places/unit.sql does not exist, so nothing says where each unit is'


def test_a_dimension_says_whether_it_has_places(seasons):
    project, runs = seasons
    placed = {one['name']: one['placed'] for one in entries.read(project, runs)['dimensions']}
    assert placed == {'season': True, 'time': False, 'unit': False}


def test_the_parts_of_a_time_come_in_the_order_of_the_calendar(seasons):
    tile = {'show': 'load', 'mark': 'cells', 'x': 'time.weekday', 'y': 'time.month', 'facet': 'time.hour'}
    found = drawn(seasons, **tile, at={'scenario': 'base', 'season': 'winter'})
    assert found['labels'] == {
        'time.weekday': ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        'time.month': ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        'time.hour': list(range(24)),
    }, 'the ones no row has too, so that a chart of another month has them in the same place'


@pytest.mark.parametrize(
    ('tile', 'mind', 'lasting'),
    [
        pytest.param({'show': 'load', 'duration': ['season', 'time'], 'at': {}}, ["It counts labels of season, and not how long they last, because 'units' in project.yaml has nothing for days."], '', id='no unit'),
        pytest.param({'show': 'p', 'duration': ['time'], 'at': {'season': 'winter', 'unit': 'coal'}}, ['p has no row at some labels. Those are left out, and the curve is shorter by them.', "It counts labels of time, and not how long they last, because 'units' in project.yaml has nothing for time."], '', id='with gaps'),
    ],
)  # fmt: skip
def test_what_a_reader_has_to_know_of_a_duration_curve(seasons, tile: dict, mind: list[str], lasting: str):
    found = drawn(seasons, mark='line', **tile | {'at': {'scenario': 'base'} | tile['at']})
    assert (found['mind'], found['lasting']) == (mind, lasting)


def test_the_hours_of_typical_days_come_to_a_year(solved):
    tile = {'show': 'load', 'mark': 'line', 'duration': ['hour', 'day'], 'at': {'scenario': 'base', 'year': 2030}}
    found = drawn(solved, **tile)
    assert (found['rows']['duration'].max(), found['lasting'], found['mind']) == (8760, 'h', [])


@pytest.mark.parametrize('scale', [1e-9, 1.0, 1e9])
def test_what_a_solver_leaves_instead_of_a_zero_is_no_step_of_a_curve(dispatch, tmp_path, scale: float):
    model = DISPATCH['model.yaml'].replace(
        'load: {dims: [time]}', 'load: {dims: [time]}\n          most: {dims: [time]}'
    )
    time = "select unnest(range(timestamp '2030-01-01', timestamp '2030-01-01 05:00', interval 1 hour)) as time"
    files = {
        'model.yaml': model,
        'bindings/time.sql': f'{time} order by time',
        'bindings/load.sql': f'select time, 1.0 as value from ({time})',
        'bindings/most.sql': f'select time, {scale} * [50.0, 50.0 - 1e-12, 3e-14, 0.0, -2e-14][1 + hour(time)] as value from ({time})',
    }
    run(dispatch(files), 'base', runs=tmp_path)
    tile = Tile(title='t', show='most', mark='line', duration=['time'], at={'scenario': 'base'})
    curve = dashboards.draw(Warehouse(dispatch(files), tmp_path), tile)['rows'].rows()
    assert curve == [(2.0, scale * (50.0 - 1e-12)), (5.0, scale * -2e-14)], 'each step at the lowest of its numbers'


def test_what_has_no_number_is_no_part_of_a_curve(dispatch, tmp_path):
    """An unbounded size is an infinity in the data, and no point that a chart can have."""
    model = DISPATCH['model.yaml'].replace(
        'load: {dims: [time]}', 'load: {dims: [time]}\n          most: {dims: [time]}'
    )
    most = "select time, if(mw > 50, 'infinity'::double, mw) as value from raw.demand"
    project = dispatch({'model.yaml': model, 'bindings/most.sql': most})
    run(project, 'base', runs=tmp_path)
    tile = Tile(title='t', show='most', mark='line', duration=['time'], at={'scenario': 'base'})
    found = dashboards.draw(Warehouse(project, tmp_path), tile)
    assert found['rows'].rows() == [(1.0, 40.0)]
    assert found['mind'][0] == '1 number is not finite, and no part of the curve.'


HOURS = {
    'project.yaml': 'levers: {demand: {default: 1.0}}\nweights: {time: hours}',
    'patches/timed.yaml': 'parameters: {hours: {dims: [time], missing: %s}}\nconstraints: {least: {dims: [time], expression: "sum(p, over=unit) >= hours"}}',
    'bindings/hours.sql': 'select time, 2.0 as value from raw.demand',
    'scenarios/peak.yaml': 'levers: {demand: 1.4}\npatches: [timed]',
}


@pytest.mark.parametrize(
    ('missing', 'cases', 'problem'),
    [
        pytest.param('0', ['base', 'peak'], "'base' was solved without 'hours', which project.yaml counts each time by. Solve it again", id='solved before there was one'),
        pytest.param('absent', ['peak'], "'hours' may leave a time out, so it cannot be what project.yaml counts each time by", id='with gaps'),
    ],
)  # fmt: skip
def test_a_weight_that_a_run_has_not_is_a_problem_and_no_wrong_number(
    dispatch, tmp_path, missing: str, cases: list[str], problem: str
):
    timed = HOURS['patches/timed.yaml'] % missing
    project = dispatch(HOURS | {'patches/timed.yaml': timed})
    for scenario in cases:
        assert run(project, scenario, runs=tmp_path / 'runs')[0].status == 'optimal'
    found = drawn(
        (project, tmp_path / 'runs'),
        show='p',
        mark='bar',
        x='unit',
        color='scenario',
        at={'scenario': cases},
        over={'time': 'sum'},
    )
    assert found['problem'] == problem


def test_a_curve_counts_by_a_weight_that_the_maths_has_counted_too(dispatch, tmp_path):
    """Nothing multiplies such an entry by its hours again, and a curve still needs all of them."""
    project = dispatch(HOURS | {'patches/timed.yaml': HOURS['patches/timed.yaml'] % 'absent'})
    run(project, 'peak', runs=tmp_path / 'runs')
    curve = {'show': 'dual.least', 'mark': 'line', 'duration': ['time'], 'at': {'scenario': 'peak'}}
    assert "'hours' may leave a time out" in drawn((project, tmp_path / 'runs'), **curve)['problem']


def test_a_weight_that_differs_between_years_counts_in_its_own(pathway, tmp_path):
    """A total over the days first knows no year any more, so with the years put together before them there is none."""
    weight = 'select year, day, days + if(year = 2045, 1, 0) as value from raw.typical_day, (select distinct year from raw.build_cost)'
    project = pathway({'bindings/weight.sql': weight})
    runs = tmp_path / 'runs'
    run(project, 'base', runs=runs)
    p, over = {'show': 'p', 'mark': 'bar', 'at': {'scenario': 'base'}}, {'hour': 'sum', 'generator': 'sum'}
    by_year = drawn((project, runs), x='year', **p, over=over | {'day': 'sum'})['rows']
    rows = pl.read_parquet(runs / find(runs, 'base').run / 'answer/primal/p/*.parquet')
    days = dict(pl.read_csv(PATHWAY / 'data/typical_day.csv').select('day', 'days').iter_rows())
    want: dict[int, float] = defaultdict(float)
    for one in rows.to_dicts():
        want[one['year']] += one['value'] * (days[one['day']] + (one['year'] == 2045))
    assert dict(by_year.iter_rows()) == pytest.approx(want)
    whole = drawn((project, runs), x='scenario', **p, over=over | {'day': 'sum', 'year': 'sum'})['rows']
    assert whole['value'].item() == pytest.approx(sum(want.values())), 'each year with its own weights'
    peak = drawn((project, runs), x='scenario', **p, over=over | {'day': 'mean', 'year': 'sum'})
    assert peak['problem'].startswith("'weight' differs from year to year, so year cannot be put together before day.")


UNITED = """\
levers: {demand: {default: 1.0}}
weights: {season: days}
units: {p: MW, load: GW, spend: EUR/h, yearly: MW, store: MWh, share: 1, dual.balance: EUR/MWh, time: h%s}
"""


@pytest.mark.parametrize(
    ('tile', 'days', 'unit', 'said'),
    [
        pytest.param({'show': 'p', 'x': 'unit', 'over': {'time': 'sum', 'season': 'sum'}}, '1', 'MWh', 'So MW become MWh.', id='power over hours, days being a count'),
        pytest.param({'show': 'p', 'x': 'unit', 'over': {'time': 'mean', 'season': 'max'}}, '1', 'MW', '', id='an average and a peak keep it'),
        pytest.param({'show': 'p', 'x': 'time', 'every': {'time': 'day'}, 'at': {'season': 'winter'}, 'over': {'unit': 'sum', 'time': 'sum'}}, '1', 'MWh', 'So MW become MWh.', id='each step'),
        pytest.param({'show': 'p', 'x': 'time', 'at': {'season': 'winter'}, 'over': {'unit': 'sum'}}, '1', 'MW', '', id='plants beside each other'),
        pytest.param({'show': 'p', 'x': 'unit', 'at': {'time': '2030-01-01T06:00:00'}, 'over': {'season': 'sum'}}, 'd', 'MW*d', 'So MW become MW*d.', id='the unit of a weight'),
        pytest.param({'show': 'spend', 'x': 'unit', 'at': {'season': 'winter'}, 'over': {'time': 'sum'}}, '1', 'EUR', 'So EUR/h become EUR.', id='a rate per hour over hours'),
        pytest.param({'show': 'yearly', 'x': 'time', 'over': {'season': 'sum'}}, 'd', 'MW', '', id='a weight its own maths has counted'),
        pytest.param({'show': 'share', 'x': 'season', 'over': {'time': 'sum'}}, '1', 'h', 'So 1 become h.', id='a count of hours'),
        pytest.param({'show': 'fed', 'x': 'season', 'over': {'time': 'sum'}}, '1', '', '', id='nothing is known of the entry'),
    ],
)  # fmt: skip
def test_a_sum_over_time_changes_the_unit(seasons, tmp_path, tile: dict, days: str, unit: str, said: str):
    tile = {'mark': 'bar'} | tile | {'at': {'scenario': 'base'} | tile.get('at', {})}
    found = drawn(measured(seasons, tmp_path, f', days: {days}'), **tile)
    assert found['measured'] == unit
    assert found['said'].endswith(said) if said else 'become' not in found['said']
    assert not any("'units'" in one for one in found['mind'])


def test_a_unit_is_left_out_where_the_project_does_not_say_enough(seasons, tmp_path):
    """MW added up over days of no known unit are no MW any more, so the chart says neither that nor a guess."""
    found = drawn(
        measured(seasons, tmp_path, ''),
        show='p',
        x='unit',
        mark='bar',
        at={'scenario': 'base'},
        over={'season': 'sum', 'time': 'max'},
    )
    assert found['measured'] == ''
    assert found['mind'] == [
        "p is in MW. What it is in once it is added up over season is not known, because 'units' in project.yaml has nothing for days."
    ]


def measured(seasons: tuple[Project, Path], tmp_path: Path, more: str) -> tuple[Project, Path]:
    return write(tmp_path / 'project', SEASONS | {'project.yaml': UNITED % more}), seasons[1]
