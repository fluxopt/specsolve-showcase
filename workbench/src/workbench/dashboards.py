"""Dashboards: views and entries of the spec as tables and charts, held to their columns before anything is solved.

A tile says which view or which entry, which mark and which columns. What a
chart looks like is the page's own affair, so one dashboard file reads the same
in any of them.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime
from pathlib import Path
from typing import Any

import polars as pl

from workbench import aggregate, places, sql
from workbench.project import Dashboard, Project, ProjectError, Tile
from workbench.warehouse import SEARCHED, SECONDS, Warehouse

#: What a summary has to be narrowed by.
SUMMED = pl.Schema({'scenario': pl.String})
#: How many rows a tile may have. More than a page can draw, and a sign that the view should aggregate.
ROWS = 20_000


def check(project: Project, views: Mapping[str, pl.Schema], tables: Mapping[str, pl.Schema]) -> list[str]:
    """Every tile and filter that names a view, an entry or a column there is none of.

    Args:
        project: The project folder.
        views: The columns of each view that holds to the spec. A tile of
            another view is left alone, because the view is reported already.
        tables: The columns of each entry of the spec, by its table, as ``primal.p``.
    """
    problems, placed = [], places.files(project)
    for name, dashboard in project.dashboards.items():
        where, used = f'dashboards/{name}.yaml', []
        for at, tile in enumerate(dashboard.tiles):
            schema = _columns(tile, views, tables)
            if isinstance(schema, str):
                problems.append(f'{where}: tiles.{at}: {schema}')
            elif schema is not None:
                used.append(schema)
                held = {column for column, pick in dashboard.filters.items() if pick == 'one'}
                if wrong := _unsettled(tile, schema, held, project.settings.weights) or _mismatch(
                    tile.drawn, _made(tile, schema)
                ):
                    problems.append(f'{where}: tiles.{at}: {wrong}')
                elif tile.mark == 'map' and tile.x not in placed:
                    problems.append(f'{where}: tiles.{at}: x: {places.NOWHERE.format(tile.x)}')
            elif tile.view not in project.views:
                problems.append(f'{where}: tiles.{at}: views/{tile.view}.sql does not exist')
        for column in dashboard.filters:
            if len(used) == len(dashboard.tiles) and not any(column in schema for schema in used):
                problems.append(f"{where}: filters: none of its tiles has a column '{column}'")
    return problems


def _columns(
    tile: Tile, views: Mapping[str, pl.Schema], tables: Mapping[str, pl.Schema]
) -> pl.Schema | dict[str, pl.DataType] | str | None:
    """The columns *tile* may name, why there are none, or ``None`` for a view that is not among *views*."""
    if tile.text is not None:
        return pl.Schema()
    if tile.summary:
        return SUMMED
    if tile.show is None:
        return views.get(tile.view)
    names = [tile.show] if '.' in tile.show else [f'{schema}.{tile.show}' for schema in SEARCHED]
    found = next((tables[name] for name in names if name in tables), None)
    if found is None:
        also = f". Its price is 'dual.{tile.show}'" if f'dual.{tile.show}' in tables else ''
        return f"show: the spec has no '{tile.show}'{also}"
    if 'value' not in found:
        return f"show: '{tile.show}' is a list of labels, and has no value to draw"
    return {'scenario': pl.String(), **{name: dtype for name, dtype in found.items() if name != 'run'}}


def _made(tile: Tile, schema: Mapping[str, pl.DataType]) -> Mapping[str, pl.DataType]:
    """The columns that *tile* has once it is drawn: those of its entry, the parts of a time, and how long a number lasts."""
    parts = {column: aggregate.PARTS[_part(column)].dtype for column in tile.parts}
    return {**schema, **parts, **({'duration': pl.Float64()} if tile.duration else {})}


def _part(column: str) -> str:
    return column.rpartition('.')[2]


def _mismatch(tile: Tile, schema: Mapping[str, pl.DataType]) -> str | None:
    """The first column *tile* names that it does not have, or that is no number where a number is drawn."""
    for channel in ('x', 'y', 'color', 'facet'):
        column = getattr(tile, channel)
        if column is not None and column not in schema:
            what = f"views/{tile.view}.sql returns no column '{column}'. It returns" if tile.view else (
                f"{tile.show} has no dimension '{column}'. It has")  # fmt: skip
            return f'{channel}: {what}: {", ".join(name for name in schema if tile.view or name != "value")}'
    if tile.mark == 'table' or schema[value(tile, schema)].is_numeric():
        return None
    needs = {'bar': 'a number as x or y', 'cells': 'a number as color'}.get(tile.mark, 'a number as y')
    return f"a tile with mark '{tile.mark}' needs {needs}, and '{value(tile, schema)}' is text"


def _unsettled(tile: Tile, schema: Mapping[str, pl.DataType], held: set[str], weights: Mapping[str, str]) -> str | None:
    """What *tile* says of a dimension that the entry does not have or that is of another kind, or the first it leaves open.

    Adding a dimension up unasked draws a number nobody meant, so it is refused.

    Args:
        tile: A tile of an entry. One of a view has nothing to settle.
        schema: The entry's columns.
        held: What a filter holds at one label.
        weights: The parameter that each dimension counts by, as project.yaml has it.
    """
    if tile.show is None:
        return None
    dims = _dims(schema)
    lasting = tile.duration or []
    for key, named in (
        ('at', tile.at), ('range', tile.range), ('every', tile.every), ('over', tile.over), ('duration', lasting),
    ):  # fmt: skip
        if wrong := [column for column in named if column not in dims]:
            return f"{key}: {tile.show} has no dimension '{wrong[0]}'. It has: {', '.join(dims)}"
    if wrong := _misjudged(tile, schema):
        return wrong
    if lasting and 'duration' in schema:
        return f"{tile.show} has a dimension 'duration' of its own, which a curve over how long cannot have beside it"
    if wrong := [dim for dim in lasting if dim not in weights and not _is_scale(schema[dim])]:
        return (
            f"duration: the labels of '{wrong[0]}' are names, and nothing says how long one lasts. "
            "Say so with 'weights' in project.yaml, or put it together with 'over'"
        )
    if wrong := _parted(tile, schema):
        return wrong
    held = held | {column for column, kept in tile.at.items() if len(_listed(kept)) == 1}
    shown = {tile.x, tile.y, tile.color, tile.facet, *lasting, *tile.parts.values()} | tile.over.keys()
    if loose := [column for column in dims if column not in shown | held]:
        return (
            f"nothing says what to do with '{loose[0]}'. "
            "Draw it as x, color or facet, hold it at one label with 'at', or add it up with 'over'"
        )
    return None


def _parted(tile: Tile, schema: Mapping[str, pl.DataType]) -> str | None:
    """A channel that names a part of what is no time, or a part that a time has not."""
    for channel in ('x', 'y', 'color', 'facet'):
        column = getattr(tile, channel)
        if (dim := tile.parts.get(column)) is None:
            continue
        if dim not in schema:
            return f"{channel}: {tile.show} has no dimension '{column}'. It has: {', '.join(_dims(schema))}"
        if _part(column) not in aggregate.PARTS:
            return f"{channel}: '{dim}' has no part '{_part(column)}'. It has: {', '.join(aggregate.PARTS)}"
        if not schema[dim].is_temporal():
            return f"{channel}: '{dim}' is no time, so it has no {_part(column)}"
    return None


def _dims(schema: Mapping[str, pl.DataType]) -> list[str]:
    return [column for column in schema if column != 'value']


def _misjudged(tile: Tile, schema: Mapping[str, pl.DataType]) -> str | None:
    """A range or a step that the labels of its dimension are of no kind for."""
    for column in [*tile.range, *tile.every]:
        if not _is_scale(schema[column]):
            key = 'range' if column in tile.range else 'every'
            return f"{key}: the labels of '{column}' are names, in no order of size. Keep some of them with 'at'"
    for column, every in tile.every.items():
        if schema[column].is_numeric() and isinstance(every, str):
            return f"every: '{column}' is a number and no time. Say how many go together, as {{{column}: 24}}"
        if schema[column].is_temporal() and not isinstance(every, str):
            return f"every: '{column}' is a time. Say which step of it, as {{{column}: day}}"
    for column, ends in tile.range.items():
        kind = 'a number' if schema[column].is_numeric() else 'a date, as 2030-06-01'
        if wrong := [end for end in ends if not (_is_time if schema[column].is_temporal() else _is_number)(end)]:
            return f"range: '{wrong[0]}' is not {kind}, which the labels of '{column}' are"
    return None


def _is_scale(dtype: pl.DataType) -> bool:
    return dtype.is_numeric() or dtype.is_temporal()


def _is_number(label: Any) -> bool:
    return isinstance(label, int | float) and not isinstance(label, bool)


def _is_time(label: Any) -> bool:
    try:
        return bool(datetime.fromisoformat(label))
    except (TypeError, ValueError):
        return False


def _listed(kept: Any) -> list[Any]:
    return kept if isinstance(kept, list) else [kept]


def value(tile: Tile, schema: Mapping[str, pl.DataType]) -> str:
    """The column a chart draws as length, height or colour. A bar lies on its side where ``y`` is no number."""
    if tile.mark == 'cells':
        return tile.color
    return tile.x if tile.mark in ('bar', 'grouped') and not schema[tile.y].is_numeric() else tile.y


def read(project: Project, name: str, chosen: Mapping[str, Sequence[str]], *, runs: Path) -> dict[str, Any]:
    """A dashboard with its rows.

    Args:
        project: The project folder.
        name: A file under ``dashboards/``, by name.
        chosen: The labels to keep of each column the dashboard filters by, as
            text. A filter left out keeps all of ``many`` and the first of ``one``.
        runs: The folder of runs.

    Returns:
        ``filters`` with the labels there are and the ones that were kept,
        ``labels`` with every label of each column that is no measure, in the
        order a chart lays them out and colours them, and ``tiles``, each with
        its ``rows`` or the ``problem`` that kept it from having any. A summary
        has neither, because :mod:`workbench.effects` makes it, and no more has a text. A tile of
        an entry also has what was ``said`` of how its numbers were put
        together, and what there is to ``mind`` in them.

    Raises:
        ProjectError: No dashboard by that name, or no run to read.
    """
    if name not in project.dashboards:
        raise ProjectError(f'dashboards/{name}.yaml does not exist. There are: {", ".join(project.dashboards)}')
    dashboard = project.dashboards[name]
    page = _Page(Warehouse(project, runs), dashboard)
    filters = [page.filter(column, pick, chosen.get(column, [])) for column, pick in dashboard.filters.items()]
    tiles = [tile.model_dump() | page.draw(tile, filters) for tile in dashboard.tiles]
    return dashboard.model_dump() | {'filters': filters, 'tiles': tiles, 'labels': page.colours()}


def draw(warehouse: Warehouse, tile: Tile) -> dict[str, Any]:
    """One tile on its own, as :func:`read` returns it, with the ``labels`` it is drawn by."""
    page = _Page(warehouse, Dashboard(title=tile.title, tiles=[tile]))
    return tile.model_dump() | page.draw(tile, []) | {'labels': page.colours()}


class _Page:
    """A dashboard over the runs as they are now."""

    def __init__(self, warehouse: Warehouse, dashboard: Dashboard) -> None:
        self.warehouse, self.dashboard = warehouse, dashboard
        self.tiles = [tile for tile in dashboard.tiles if tile.text is None]
        self.schemas = {_named(tile): self._schema(tile) for tile in self.tiles}
        self.drawn = self._drawn()
        self.present = {column: self._present(column) for column in {**dashboard.filters, **self.drawn}}
        self.labels = {column: labelled(warehouse, column, present) for column, present in self.present.items()}

    def colours(self) -> dict[str, list[Any]]:
        """Every label of each column a chart reads as labels, in order."""
        return {column: self.labels[column] for column in self.drawn}

    def _schema(self, tile: Tile) -> pl.Schema | str:
        """The columns *tile* may name, or why there are none."""
        if tile.summary:
            return SUMMED
        try:
            if tile.show is None:
                return self.warehouse.query(f'from {sql.name(tile.view)}', limit=0).schema
            stored = self.warehouse.columns(self.warehouse.named(tile.show))
            return pl.Schema(
                {'scenario': pl.String, **{name: dtype for name, dtype in stored.items() if name != 'run'}}
            )
        except ProjectError as error:
            return str(error)

    def _present(self, column: str) -> list[Any]:
        """Every label of *column* that a tile has, whatever a filter keeps, sorted.

        An entry has those of its dimension, which a run keeps beside the
        millions of rows that would have to be read for them otherwise.
        """
        found = set()
        for (view, _), schema in self.schemas.items():
            if not isinstance(schema, str) and column in schema:
                source = sql.name(view) if view else self._table(column)
                rows = self.warehouse.query(
                    f'select distinct {sql.name(column)} as label from {source}', seconds=SECONDS
                )
                found |= set(rows['label'].drop_nulls())
        return sorted(found)

    def _table(self, column: str) -> str:
        """Where the labels of an entry's *column* are, as SQL."""
        if column in ('scenario', self.warehouse.slices):
            return 'scenarios' if column == 'scenario' else 'solves'
        return sql.table(f'source.{column}')

    def _drawn(self) -> dict[str, None]:
        """Every column a chart reads as labels: all but the number it draws, and a scale such as a time."""
        found = {}
        for tile in self.tiles:
            schema = self.schemas[_named(tile)]
            if not (isinstance(schema, str) or _mismatch(tile.drawn, _made(tile, schema))):
                found |= dict.fromkeys(_labelled(tile.drawn, _made(tile, schema)))
        return found

    def filter(self, column: str, pick: str, chosen: Sequence[str]) -> dict[str, Any]:
        options = [label for label in self.labels[column] if label in self.present[column]]
        kept = [option for option in options if str(option) in chosen]
        if pick == 'one':
            kept = (kept or options)[:1]
        return {'column': column, 'pick': pick, 'options': options, 'chosen': kept or options}

    def draw(self, tile: Tile, filters: list[dict[str, Any]]) -> dict[str, Any]:
        """The rows of *tile*, or the problem that keeps it from having any."""
        if tile.summary or tile.text is not None:
            return {}
        schema = self.schemas[_named(tile)]
        if isinstance(schema, str):
            return {'problem': schema}
        kept = {one['column']: one['chosen'] for one in filters if one['column'] in schema}
        one = {column for column, labels in kept.items() if len(labels) == 1 and column not in tile.at}
        if wrong := _unsettled(tile, schema, one, self.warehouse.project.settings.weights):
            return {'problem': wrong}
        said = {}
        try:
            if tile.show is None:
                rows = self.warehouse.query(_select(tile, kept), limit=ROWS + 1, seconds=SECONDS)
            else:
                drawn = aggregate.draw(self.warehouse, tile, kept, ROWS + 1)
                rows, said = drawn.rows, {'said': drawn.said, 'mind': drawn.mind, 'measured': drawn.unit}
                said |= {'lasting': drawn.lasting} if tile.duration else {}
                said |= {'rate': drawn.rate} if tile.mark == 'map' else {}
            said |= {'places': places.read(self.warehouse.project, tile.x)} if tile.mark == 'map' else {}
        except ProjectError as error:
            return {'problem': str(error)}
        found = problem(tile.drawn, rows)
        return {'problem': found} if found else {'rows': rows, **said}


def _named(tile: Tile) -> tuple[str | None, str | None]:
    """What *tile* is of: its view, or its entry."""
    return tile.view, tile.show


def _select(tile: Tile, kept: Mapping[str, list[Any]]) -> str:
    """The rows of a view that have the labels *kept* by a filter, as SQL."""
    where = ' and '.join(
        f'{sql.name(column)} in ({", ".join(sql.quoted(str(label)) for label in some)})'
        for column, some in kept.items()
    )
    return f'from {sql.name(tile.view)}' + (f' where {where}' if where else '')


def problem(tile: Tile, rows: pl.DataFrame) -> str | None:
    """Why *tile* cannot draw *rows*: too many, a column that is not there, or several numbers drawn as one.

    Five scenarios stacked into one bar look like one scenario that costs five
    times as much, so rows that no channel tells apart are refused.
    """
    if rows.height > ROWS:
        rewrite = (
            "Take fewer steps with 'every', a part of them with 'range', or put a dimension together with 'over'"
            if tile.show else 'Aggregate or filter them in the query'
        )  # fmt: skip
        return f'There are more than {ROWS:,} rows. {rewrite}'
    if (mismatch := _mismatch(tile, rows.schema)) or tile.mark == 'table':
        return mismatch
    drawn = value(tile, rows.schema)
    keys = [column for column in dict.fromkeys([tile.x, tile.y, tile.color, tile.facet]) if column not in (None, drawn)]
    repeated = rows.select(keys).filter(rows.select(keys).is_duplicated()).sort(keys)
    if repeated.is_empty():
        return None
    at = ', '.join(f'{column} {repeated[column][0]}' for column in keys)
    return (
        f'There are several rows for {at}. '
        'Name the column that tells them apart as color or facet, or let a filter pick one of it'
    )


def labels(warehouse: Warehouse, tile: Tile, rows: pl.DataFrame) -> dict[str, list[Any]]:
    """Every label of each column *tile* reads as labels, as `read` orders them, for *rows* it can draw."""
    present = {column: rows[column].drop_nulls().unique().sort().to_list() for column in _labelled(tile, rows.schema)}
    return {column: labelled(warehouse, column, some) for column, some in present.items()}


def _labelled(tile: Tile, schema: Mapping[str, pl.DataType]) -> list[str]:
    """Every column of a chart that is read as labels: all but the number it draws, and a scale such as a time."""
    if tile.mark == 'table':
        return [column for column in (tile.x, tile.color, tile.facet) if column is not None]
    named = [column for column in (tile.x, tile.y, tile.color, tile.facet) if column not in (None, value(tile, schema))]
    return [column for column in named if not (schema[column].is_float() or schema[column].is_temporal())]


def labelled(warehouse: Warehouse, column: str, present: list[Any]) -> list[Any]:
    """*present* in the column's own order: the scenarios' as named, a dimension's binding, or as they are.

    A label no row has is in it too, so that a chart gives the others the same
    colours once it is there.
    """
    if column == 'scenario':
        known = warehouse.order
    elif (part := _part(column)) != column and part in aggregate.PARTS:
        known = list(aggregate.PARTS[part].labels)
    else:
        try:
            rows = warehouse.query(f'select {sql.name(column)} as label from source.{sql.name(column)}')
            known = rows['label'].unique(maintain_order=True).to_list()
        except ProjectError:
            known = []
    return known + [label for label in present if label not in known]
