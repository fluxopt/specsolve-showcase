"""The numbers of an entry as a tile asks for them, put together as the model counts them, and in words what was done.

The runs have what a solve was given and what came of it. Three things between
that and a true total are the model's to say, and are done here once:

- a label can stand for several, as a typical day does for a season of them,
  by the parameter that ``weights`` in project.yaml names;
- the price of a rule counts every one its label stands for, so it is divided
  by them;
- a row that the data of a parameter leaves out can be a number to the model.

What is added up is added up first, then a mean is taken, then the highest and
the lowest: the peak of a sum, and not the sum of the peaks. A duration curve
sorts what that comes to.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from functools import cached_property
from math import prod
from typing import Any, NamedTuple

import polars as pl

from workbench import nature, sql
from workbench.project import ProjectError, Tile
from workbench.warehouse import SECONDS, Warehouse

#: Every way to put labels together, in the order they are done, and the words for each.
HOWS = {'sum': 'added up', 'mean': 'the average', 'max': 'the highest', 'min': 'the lowest'}


class Part(NamedTuple):
    """What a time has in common with others: in words, as SQL of the time, and every label there is, in order."""

    words: str
    of: str
    dtype: pl.DataType
    labels: Sequence[int | str]


#: The parts of a time that a channel may name, as ``snapshot.hour``.
PARTS = {
    'hour': Part('hour of the day', 'hour({})', pl.Int64(), range(24)),
    'weekday': Part('weekday', "strftime({}, '%a')", pl.String(), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']),
    'month': Part('month of the year', "strftime({}, '%b')", pl.String(), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']),
}  # fmt: skip

#: Into how many parts a duration curve is cut, across and up. Of the points in one of them, a chart shows the last.
FINE = 400

#: How far apart two numbers of a chart are, beside its largest, for a solver to have meant one and the same.
SAME = 1e-9


@dataclass(frozen=True)
class Drawn:
    """What a tile of an entry comes to.

    Attributes:
        rows: A column for each dimension on a channel, and ``value``.
        said: What was done to the numbers, in a sentence or two.
        mind: What a reader has to know to read them right.
        unit: What the numbers are in, or ``''`` where project.yaml does not say enough to know.
        lasting: What the ``duration`` of a duration curve is in, or ``''`` where it counts labels.
        rate: Whether the maths has it as a price or a share, two of which come to nothing together.
    """

    rows: pl.DataFrame
    said: str
    mind: list[str]
    unit: str
    lasting: str
    rate: bool


def draw(warehouse: Warehouse, tile: Tile, kept: Mapping[str, Sequence[Any]], limit: int | None) -> Drawn:
    """The numbers of an entry.

    Args:
        warehouse: The runs.
        tile: A tile with ``show``, every dimension of which is settled.
        kept: The labels to keep of a column, by a filter of the dashboard. What the tile says goes first.
        limit: How many rows to return at most, or ``None`` for all.

    Raises:
        ProjectError: What DuckDB refuses, or a weight that some run has not or that no one number stands for.
    """
    return _Entry(warehouse, tile, kept).drawn(limit)


class _Entry:
    """One tile, on its way from the rows of the archive to the rows of a chart."""

    def __init__(self, warehouse: Warehouse, tile: Tile, kept: Mapping[str, Sequence[Any]]) -> None:
        self.warehouse, self.tile, self.slices = warehouse, tile, warehouse.slices
        self.at = {**kept, **{dim: some if isinstance(some, list) else [some] for dim, some in tile.at.items()}}
        self.parts = tile.parts
        self.how = dict.fromkeys([*tile.every, *self.parts.values()], 'mean') | tile.over
        self.table = warehouse.named(tile.show)
        self.dims = [dim for dim in warehouse.columns(self.table) if dim not in ('run', 'value')]
        asked = ('scenario', *self.dims)
        channels = (tile.x, tile.y, tile.color, tile.facet)
        self.lasting = tile.duration or []
        self.moving = [dim for dim in asked if dim in (*channels, *self.how, *self.lasting)]
        self.shown = [*(dim for dim in asked if dim in channels), *self.parts]
        cases = warehouse.query(f'select scenario, run from scenarios{self._where(["scenario"])}')
        self.cases = dict(cases['run'].value_counts().iter_rows())
        self.natures = [warehouse.nature(run) for run in self.cases]
        self.runs = ', '.join(map(sql.quoted, self.cases)) or 'null'

    @property
    def price(self) -> bool:
        return self.table.startswith('dual.')

    @cached_property
    def weights(self) -> dict[str, str]:
        """The parameter that each label of a dimension counts by, where the entry's own maths has not counted by it."""
        named = {by for one in self.natures for by in one.uses.get(self.table, ())}
        found = self.warehouse.project.settings.weights.items()
        for dim, by in found:
            if dim in self.dims and (by not in named or dim in self.lasting):
                self._refuse_gaps(dim, by)
        return {dim: by for dim, by in found if dim in self.dims and by not in named}

    def drawn(self, limit: int | None) -> Drawn:
        if self.tile.mark == 'map' and self.tile.color is not None and not self._is_whole(self.tile.color):
            raise ProjectError(
                f'The numbers of {self._name} do not add up over {self.tile.color}, so a pie of them is no whole. '
                'Give each a map of its own with facet, or hold one'
            )
        columns = [dim for dim in self.dims if dim == self.slices and dim not in self.moving]
        columns = ['scenario', 'run', *columns, *(dim for dim in self.moving if dim != 'scenario')]
        text, mind = self._picked(columns), self._cautions()
        columns += self.parts
        for how in HOWS:
            now = [dim for dim in self.moving if self.how.get(dim) == how]
            if not now:
                continue
            if how == 'mean':
                mind += self._left_out(text, columns)
            text, columns = self._level(text, columns, how, now)
        drawn, lasts = [*self.shown, 'value'], ''
        if self.lasting:
            mind += [*self._left_out(text, columns), *self._infinite(text)]
            text, drawn = self._sorted(text, columns), [*self.shown, 'duration', 'value']
            lasts, uncounted = self._lasts()
            mind += uncounted
        rows = self.warehouse.query(f'select {_list(drawn)} from ({text}) order by all', limit=limit, seconds=SECONDS)
        unit, unknown = self._unit()
        return Drawn(rows, self._said(unit), [*mind, *unknown], unit, lasts, self._never_adds(self.tile.x))

    def _is_whole(self, color: str) -> bool:
        """Whether the numbers of the labels of *color* come to something together, as those of two days' means do not."""
        dim = self.parts.get(color, color)
        return (
            not self._never_adds(dim)
            and self.how.get(dim, 'sum') == 'sum'
            and not {'max', 'min'} & set(self.how.values())
        )

    def _never_adds(self, dim: str | None) -> bool:
        """Whether the maths says that the numbers of two labels of *dim* do not add up."""
        handed = nature.handed(self.warehouse.project.settings.sweep)
        found = [one.usual(self.table, dim, handed) for one in self.natures]
        return any(usual is not None and usual.how != 'sum' for usual in found)

    def _sorted(self, text: str, columns: list[str]) -> str:
        """*text* as duration curves: each number with how long there is one as high as it.

        A label lasts as long as its weight says, or counts as one. Numbers that
        a solver cannot tell apart are one step at the lower of them. Of a year
        of hours, most points lie on each other in any chart. So of those in
        one step across and up, the last is kept. The highest number is in a
        step of its own.
        """
        counted = [dim for dim in self.lasting if dim in self.warehouse.project.settings.weights]
        by = ' * '.join(map(_weight, counted)) or '1'
        apart = f'partition by {_list(self.shown)}' if self.shown else ''
        named = ''.join(f'{sql.name(dim)}, ' for dim in self.shown)
        return (
            f'with numbers as (select {named}value::double as value, {by} as lasts '
            f'from ({self._weighed(text, counted, columns)}) where isfinite(value::double)), '
            f'lasts as (select {named}min(value) as value, sum(lasts)::double as lasts from numbers group by {named}'
            f'round(value / (select nullif(max(abs(value)), 0) from numbers) / {SAME})), '
            f'curve as (select *, sum(lasts) over ({apart} order by value desc) as duration from lasts), '
            f'placed as (select *, floor(duration / max(duration) over one * {FINE}) as across, '
            f'floor((value - min(value) over one) / nullif(max(value) over one - min(value) over one, 0) * {FINE}) as up '
            f'from curve window one as ({apart})) '
            f'select * from placed window down as ({apart} order by value desc) '
            'qualify (across, up) is distinct from lead((across, up)) over down'
        )

    def _lasts(self) -> tuple[str, list[str]]:
        """What the length of a duration curve is in, and what keeps that from being known."""
        settings, unit = self.warehouse.project.settings, '1'
        for dim in self.lasting:
            by = settings.weights.get(dim)
            one = settings.unit(f'source.{by}') if by else settings.units.get(dim)
            if one is None:
                return '', [
                    f"It counts labels of {dim}, and not how long they last, because 'units' in project.yaml has nothing for {by or dim}."
                ]
            unit = _times(unit, one)
        return unit.removeprefix('1'), []

    def _unit(self) -> tuple[str, list[str]]:
        """What the numbers are in once they are put together, and what keeps that from being known.

        Only a sum over a scale changes a unit. Things beside each other, such
        as regions, add up to more of the same.
        """
        settings = self.warehouse.project.settings
        unit = settings.unit(self.table)
        if unit is None:
            return '', []
        for dim in [dim for dim, how in self.how.items() if how == 'sum']:
            if dim in self.weights:
                by, name = settings.unit(f'source.{self.weights[dim]}'), self.weights[dim]
            elif dim in settings.weights or not self._is_scale(dim):
                continue
            else:
                by, name = settings.units.get(dim), dim
            if by is None:
                return '', [
                    f'{self._name} is in {unit}. What it is in once it is added up over {dim} is not known, '
                    f"because 'units' in project.yaml has nothing for {name}."
                ]
            unit = _times(unit, by)
        return unit, []

    def _is_scale(self, dim: str) -> bool:
        """Whether *dim* is a number or a time, along which a label is a stretch of something."""
        dtype = self.warehouse.query(f'select {sql.name(dim)} from {sql.table(self.table)}', limit=0).dtypes[0]
        return dtype.is_numeric() or dtype.is_temporal()

    def _picked(self, columns: list[str]) -> str:
        """The rows the tile is of, as SQL, a price being that of one of what its labels stand for."""
        text = (
            f'select * from (select scenario, run from scenarios{self._where(["scenario"])}) '
            f'join ({self._rows(self.table, self._where(self.dims))}) using (run)'
        )
        value = 'value'
        if self.price and self.weights:
            text = self._weighed(text, list(self.weights), ['run', *self.dims])
            value = ' / '.join(['value', *(f'nullif({_weight(dim)}, 0)' for dim in self.weights)])
        parts = ''.join(f'{self._part(column)} as {sql.name(column)}, ' for column in self.parts)
        return f'select {_list(columns)}, {parts}{value} as value from ({text})'

    def _part(self, column: str) -> str:
        """What the label of a time has of *column*, such as ``snapshot.hour``, as SQL."""
        return PARTS[column.rpartition('.')[2]].of.format(sql.name(self.parts[column]))

    def _level(self, text: str, columns: list[str], how: str, now: list[str]) -> tuple[str, list[str]]:
        """*text* with the labels of *now* put together, all of them or those of one step, and the columns it has left."""
        after = [one for one in columns if one not in now or one in self.tile.every]
        if 'scenario' in now:
            after.remove('run')
        value = {'sum': 'sum(value)', 'mean': 'avg(value)', 'max': 'max(value)', 'min': 'min(value)'}[how]
        counted = [dim for dim in now if dim in self.weights and how in ('sum', 'mean')]
        if counted:
            text, by = self._weighed(text, counted, columns), ' * '.join(map(_weight, counted))
            value = f'sum(value * {by})' + (f' / sum({by})' if how == 'mean' else '')
        kept = [
            f'{self._step(dim, sql.name(dim))} as {sql.name(dim)}' if dim in now else sql.name(dim) for dim in after
        ]
        return f'select {", ".join([*kept, value])} as value from ({text}) group by all having count(*) > 0', after

    def _step(self, dim: str, label: str) -> str:
        """The first label of the step that *label* is in, as SQL."""
        every = self.tile.every[dim]
        if isinstance(every, str):
            return f"date_trunc('{every}', {label})::timestamp"
        first = f'(select min({sql.name(dim)}) from {self._labels(dim)})'
        return f'({first} + floor(({label} - {first}) / {every}) * {every})::bigint'

    def _weighed(self, text: str, dims: list[str], columns: list[str]) -> str:
        """*text* with how many each label of *dims* stands for as a column of its own."""
        for dim in dims:
            table = f'source.{self.warehouse.project.settings.weights[dim]}'
            on = ['run', dim]
            if self.slices in self.warehouse.columns(table):
                if self.slices in columns:
                    on.append(self.slices)
                else:
                    self._refuse_uneven(dim, table)
            rows = f'select {_list(on)}, any_value(value) as {_weight(dim)} from ({self._rows(table)}) group by all'
            text = f'select * from ({text}) join ({rows}) using ({_list(on)})'
        return text

    def _rows(self, table: str, where: str = '') -> str:
        """The rows of an entry in the runs of this tile, with those a parameter's data leaves to the model, as SQL."""
        text = f'select * from {sql.table(table)} where run in ({self.runs})'
        fills = {
            run: one.filled[table] for run, one in zip(self.cases, self.natures, strict=True) if table in one.filled
        }
        if fills:
            dims = [dim for dim in self.warehouse.columns(table) if dim not in ('run', 'value')]
            grid = f'(values {", ".join(f"({sql.quoted(run)}, {fill!r}::double)" for run, fill in fills.items())}) as f(run, fill)'
            held = ['run']
            for dim in dims:
                on = [one for one in held if one in ('run', *self._columns(dim))]
                grid, held = f'{grid} join {self._labels(dim)} using ({_list(on)})', [*held, dim]
            text = (
                f'select {_list(["run", *dims])}, coalesce(value, fill) as value from {grid} '
                f'left join ({text}) using ({_list(["run", *dims])}) '
                f'union all by name select * from ({text}) where run not in ({", ".join(map(sql.quoted, fills))})'
            )
        return f'select * from ({text}){where}'

    def _columns(self, dim: str) -> list[str]:
        """The columns that name a label of *dim*: itself, and the slice where each has labels of its own."""
        if dim == self.slices:
            return [dim]
        return [one for one in self.warehouse.columns(f'source.{dim}') if one in (dim, self.slices)]

    def _labels(self, dim: str) -> str:
        """Every label of *dim* in the runs of this tile, as SQL."""
        source = 'solves' if dim == self.slices else sql.table(f'source.{dim}')
        named = sql.name(dim)
        return f'(select distinct run, {_list(self._columns(dim))} from {source} where run in ({self.runs}) and {named} is not null)'

    def _where(self, dims: Sequence[str]) -> str:
        """What the tile keeps of *dims*, as SQL."""
        found = []
        for dim in dims:
            named = sql.name(dim)
            if dim in self.at:
                found.append(f'{named} in ({", ".join(sql.quoted(str(label)) for label in self.at[dim])})')
            if dim in self.tile.range:
                first, last = (sql.quoted(str(label)) for label in self.tile.range[dim])
                found.append(f'{named} >= {first}')
                whole = len(last) == len("'2030-01-01'") and last.count('-') == 2
                found.append(f'{named} < {last}::date + interval 1 day' if whole else f'{named} <= {last}')
        return f' where {" and ".join(found)}' if found else ''

    def _refuse_gaps(self, dim: str, by: str) -> None:
        have = self.warehouse.query(f'select distinct run from {self._weights_of(dim, by)}')['run'].to_list()
        if lacking := [run for run in self.cases if run not in have]:
            asked = self.warehouse.query(f'select scenario from scenarios where run = {sql.quoted(lacking[0])}')
            raise ProjectError(
                f"'{asked['scenario'][0]}' was solved without '{by}', which project.yaml counts each {dim} by. Solve it again"
            )
        if any(f'source.{by}' in one.sparse for one in self.natures):
            raise ProjectError(f"'{by}' may leave a {dim} out, so it cannot be what project.yaml counts each {dim} by")

    def _weights_of(self, dim: str, by: str) -> str:
        try:
            self.warehouse.columns(f'source.{by}')
        except ProjectError:
            raise ProjectError(f"No run has '{by}', which project.yaml counts each {dim} by") from None
        return f'({self._rows(f"source.{by}")})'

    def _refuse_uneven(self, dim: str, table: str) -> None:
        """A label that counts differently in each slice has no one weight once the slices are put together."""
        uneven = self.warehouse.query(
            f'select {sql.name(dim)} from ({self._rows(table)}) group by run, {sql.name(dim)} having min(value) <> max(value)',
            limit=1,
        )
        if not uneven.is_empty():
            name = table.removeprefix('source.')
            raise ProjectError(
                f"'{name}' differs from {self.slices} to {self.slices}, so {self.slices} cannot be put together before {dim}. "
                f'Draw {self.slices}, or hold it at one label'
            )

    def _count(self, dim: str) -> pl.DataFrame:
        """How many labels of *dim* the tile is of in each run, and how many there are."""
        there = self._labels(dim)
        named = sql.name(dim)
        kept = f'select distinct run, {named} from {there}{self._where([dim])}'
        return self.warehouse.told(
            f'select run, count(k.{named}) as kept, count(*) as every '
            f'from (select distinct run, {named} from {there}) left join ({kept}) as k using (run, {named}) group by run'
        )

    def _left_out(self, text: str, columns: list[str]) -> list[str]:
        """Whether a mean is one of fewer than all, or a curve is shorter, because an entry has no row somewhere."""
        dims = [one for one in columns if one not in ('scenario', 'run', *self.parts)]
        stepped = any(self.how.get(dim) == 'sum' for dim in self.tile.every)
        sliced = any(self.slices in self._columns(dim) for dim in dims if dim != self.slices)
        if stepped or sliced or not any(self.table in one.sparse for one in self.natures):
            return []
        counts = [dict(self._count(dim).select('run', 'kept').iter_rows()) for dim in dims]
        whole = sum(times * prod(count.get(run, 0) for count in counts) for run, times in self.cases.items())
        found = self.warehouse.query(f'select count(*) as n from ({text})', seconds=SECONDS)['n'][0]
        if found >= whole:
            return []
        if self.lasting:
            return [f'{self._name} has no row at some labels. Those are left out, and the curve is shorter by them.']
        return [f'{self._name} has no row at some labels. Those are left out of the average, and do not count as zero.']

    def _infinite(self, text: str) -> list[str]:
        endless = f'select count(*) as n from ({text}) where not isfinite(value::double)'
        if found := self.warehouse.query(endless, seconds=SECONDS)['n'][0]:
            return [f'{found} {"number is" if found == 1 else "numbers are"} not finite, and no part of the curve.']
        return []

    @property
    def _name(self) -> str:
        return self.table.partition('.')[2]

    def _cautions(self) -> list[str]:
        """What makes a sum less than it looks: a number that does not add up, a step cut short, a gap in the data."""
        sweep = self.warehouse.project.settings.sweep
        handed, found = nature.handed(sweep), []
        if by := nature.started(sweep).get(self.table):
            found.append(f'This is what the first {self.slices} starts from. Each later one takes it from {by}.')
        for dim in [dim for dim, how in self.how.items() if how == 'sum']:
            usual = self.natures[0].usual(self.table, dim, handed) if self.natures else None
            if usual and usual.how == 'mean' and not self.price:
                found.append(
                    f'{self._name} is {usual.why}, so its average over {dim} is usually what is meant, and not a sum.'
                )
            if parts := [column for column, of in self.parts.items() if of == dim]:
                found += self._uneven(dim, parts)
            elif dim in self.tile.every and (cut := self._cut(dim)):
                found.append(f'{cut} not whole, so less is added up there.')
        return found

    def _uneven(self, dim: str, parts: list[str]) -> list[str]:
        """Whether some of *parts* have fewer labels of *dim* than others, as the hours that a cut day has not."""
        step = [self._step(dim, sql.name(dim))] if dim in self.tile.every else []
        labels = f'(select distinct {sql.name(dim)} from {self._labels(dim)}{self._where([dim])})'
        rows = self.warehouse.query(
            f'select count(*) as n from {labels} group by {", ".join([*step, *map(self._part, parts)])}'
        )
        if rows['n'].n_unique() < 2:
            return []
        words = ' and '.join(PARTS[one.rpartition('.')[2]].words for one in parts)
        return [f'Not every {words} has as many labels of {dim}, so less is added up at some.']

    def _cut(self, dim: str) -> str:
        """Which steps at the ends have fewer labels than they would, had the dimension gone on."""
        named = sql.name(dim)
        rows = self.warehouse.query(
            f'with labels as (select distinct {named} as label from {self._labels(dim)}{self._where([dim])}), '
            'gaps as (select label, label - lag(label) over (order by label) as gap from labels), '
            'ends as (select min(label) as first, max(label) as last, min(gap) as gap from gaps) '
            f'select {self._step(dim, "first - gap")} = {self._step(dim, "first")} as first, '
            f'{self._step(dim, "last + gap")} = {self._step(dim, "last")} as last from ends'
        )
        every = self.tile.every[dim]
        step = every if isinstance(every, str) else f'step of {every}'
        cut = [end for end in ('first', 'last') if rows[end][0]]
        return f'The {" and the ".join(cut)} {step} of {dim} {"are" if len(cut) > 1 else "is"}' if cut else ''

    def _said(self, unit: str) -> str:
        """What was done, in the order it was done, what the tile is of, and what that makes of its unit."""
        if not self.cases:
            return ''
        put = sorted(
            self.how, key=lambda dim: (dim in (*self.tile.every, *self.parts.values()), self.moving.index(dim))
        )
        done = [
            f'{words} over {_and([self._over(dim) for dim in put if self.how[dim] == how])}'
            for how, words in HOWS.items()
            if how in self.how.values()
        ]
        if self.lasting:
            done.append(f'sorted from the highest, over {_and([self._over(dim) for dim in self.lasting])}')
        of = [
            f'{dim} {_label(some[0])}'
            for dim, some in self.at.items()
            if len(some) == 1 and dim in self.dims and dim not in self.moving
        ]
        of += [f'{dim} {_label(first)} to {_label(last)}' for dim, (first, last) in self.tile.range.items()]
        said = [', then '.join(done), f'at {_and(of)}' if of else '']
        if unit and unit != (before := self.warehouse.project.settings.unit(self.table)):
            said.append(f'so {before} become {unit}')
        if self.price and self.weights:
            said.append(f'divided by {_and(list(self.weights.values()))}, to be the price of one')
        if fills := sorted({one.filled[self.table] for one in self.natures if self.table in one.filled}):
            said.append(f'a row that the data leaves out is {_and([f"{fill:g}" for fill in fills])}, as in the model')
        return ' '.join(f'{one[0].upper()}{one[1:]}.' for one in said if one)

    def _over(self, dim: str) -> str:
        """*dim* as it is put together: how many labels, or which step of them, and what each counts as."""
        by = self.weights.get(dim) if self.how.get(dim) in ('sum', 'mean') else None
        if dim in self.lasting:
            by = self.warehouse.project.settings.weights.get(dim)
        if parts := [one.rpartition('.')[2] for one, of in self.parts.items() if of == dim]:
            step = f' of each {self.tile.every[dim]}' if dim in self.tile.every else ''
            words = _and([one if step else PARTS[one].words for one in parts])
            return f'each {words}{step}, counted by {by}' if by else f'each {words}{step}'
        if dim in self.tile.every:
            every = self.tile.every[dim]
            step = f'each {every}' if isinstance(every, str) else f'each {every} of {dim}'
            return f'{step}, counted by {by}' if by else step
        if dim == 'scenario':
            return f'{sum(self.cases.values())} scenarios'
        kept, every = self._count(dim).select('kept', 'every').row(0)
        count = f'{kept}' if kept == every else f'{kept} of {every}'
        return f'{dim} ({count}, counted by {by})' if by else f'{dim} ({count})'


def _times(unit: str, by: str) -> str:
    """*unit* times *by*, as a reader writes it: MW times h is MWh, and EUR/h times h is EUR."""
    if by == '1' or unit == '1':
        return unit if by == '1' else by
    if unit.endswith(f'/{by}'):
        return unit.removesuffix(f'/{by}')
    return f'{unit}h' if by == 'h' and unit.endswith('W') else f'{unit}*{by}'


def _weight(dim: str) -> str:
    return sql.name(f'weight of {dim}')


def _list(columns: Sequence[str]) -> str:
    return ', '.join(map(sql.name, columns))


def _and(words: Sequence[str]) -> str:
    return f'{", ".join(words[:-1])} and {words[-1]}' if len(words) > 1 else ''.join(words)


def _label(label: Any) -> str:
    """A label as a reader writes it, midnight as a date alone."""
    if isinstance(label, datetime | date):
        label = label.isoformat()
    return str(label).removesuffix('T00:00:00').replace('T', ' ')
