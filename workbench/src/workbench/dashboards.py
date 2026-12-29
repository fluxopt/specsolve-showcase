"""Dashboards: views and entries of the spec as tables and charts, held to their columns before anything is solved.

A tile says which view or which entry, which mark and which columns. What a
chart looks like is the page's own affair, so one dashboard file reads the same
in any of them.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import polars as pl

from workbench import sql
from workbench.project import Dashboard, Project, ProjectError, Tile
from workbench.warehouse import SEARCHED, SECONDS, Warehouse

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
    problems = []
    for name, dashboard in project.dashboards.items():
        where, used = f'dashboards/{name}.yaml', []
        for at, tile in enumerate(dashboard.tiles):
            schema = _columns(tile, views, tables)
            if isinstance(schema, str):
                problems.append(f'{where}: tiles.{at}: {schema}')
            elif schema is not None:
                used.append(schema)
                held = {column for column, pick in dashboard.filters.items() if pick == 'one'}
                if wrong := _unsettled(tile, schema, held) or _mismatch(tile.drawn, schema):
                    problems.append(f'{where}: tiles.{at}: {wrong}')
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


def _unsettled(tile: Tile, schema: Mapping[str, pl.DataType], held: set[str]) -> str | None:
    """The first dimension of an entry that *tile* says nothing about, or that it names and the entry does not have.

    Adding a dimension up unasked draws a number nobody meant, so it is refused.

    Args:
        tile: A tile of an entry. One of a view has nothing to settle.
        schema: The entry's columns.
        held: What a filter holds at one label.
    """
    if tile.show is None:
        return None
    dims = [column for column in schema if column != 'value']
    for key, named in (('at', tile.at), ('over', tile.over)):
        if wrong := [column for column in named if column not in dims]:
            return f"{key}: {tile.show} has no dimension '{wrong[0]}'. It has: {', '.join(dims)}"
    held = held | {column for column, kept in tile.at.items() if len(_listed(kept)) == 1}
    shown = {tile.x, tile.y, tile.color, tile.facet} | tile.over.keys()
    if loose := [column for column in dims if column not in shown | held]:
        return (
            f"nothing says what to do with '{loose[0]}'. "
            "Draw it as x, color or facet, hold it at one label with 'at', or add it up with 'over'"
        )
    return None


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
        its ``rows`` or the ``problem`` that kept it from having any.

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
        self.schemas = {_source(tile): self._schema(tile) for tile in dashboard.tiles}
        self.drawn = self._drawn()
        self.present = {column: self._present(column) for column in {**dashboard.filters, **self.drawn}}
        self.labels = {column: labelled(warehouse, column, present) for column, present in self.present.items()}

    def colours(self) -> dict[str, list[Any]]:
        """Every label of each column a chart reads as labels, in order."""
        return {column: self.labels[column] for column in self.drawn}

    def _schema(self, tile: Tile) -> pl.Schema | str:
        """The columns *tile* may name, or why there are none."""
        try:
            return self.warehouse.query(f'from {_source(tile)}', limit=0).schema
        except ProjectError as error:
            if tile.show is None:
                return str(error)
            return f"No run has '{tile.show}' yet. Solve a scenario whose spec declares it"

    def _present(self, column: str) -> list[Any]:
        """Every label of *column* that a tile has, whatever a filter keeps, sorted."""
        sources = [one for one, schema in self.schemas.items() if not isinstance(schema, str) and column in schema]
        labels = f'select distinct {sql.name(column)} as label from {{}} where label is not null'
        found = [self.warehouse.query(labels.format(one), seconds=SECONDS)['label'] for one in sources]
        return sorted({label for labels in found for label in labels})

    def _drawn(self) -> dict[str, None]:
        """Every column a chart reads as labels: all but the number it draws, and a scale such as a time."""
        found = {}
        for tile in self.dashboard.tiles:
            schema = self.schemas[_source(tile)]
            if not (isinstance(schema, str) or _mismatch(tile.drawn, schema)):
                found |= dict.fromkeys(_labelled(tile.drawn, schema))
        return found

    def filter(self, column: str, pick: str, chosen: Sequence[str]) -> dict[str, Any]:
        options = [label for label in self.labels[column] if label in self.present[column]]
        kept = [option for option in options if str(option) in chosen]
        if pick == 'one':
            kept = (kept or options)[:1]
        return {'column': column, 'pick': pick, 'options': options, 'chosen': kept or options}

    def draw(self, tile: Tile, filters: list[dict[str, Any]]) -> dict[str, Any]:
        """The rows of *tile*, or the problem that keeps it from having any."""
        schema = self.schemas[_source(tile)]
        if isinstance(schema, str):
            return {'problem': schema}
        kept = {one['column']: one['chosen'] for one in filters if one['column'] in schema}
        one = {column for column, labels in kept.items() if len(labels) == 1 and column not in tile.at}
        if wrong := _unsettled(tile, schema, one):
            return {'problem': wrong}
        try:
            rows = self.warehouse.query(_select(tile, schema, kept), limit=ROWS + 1, seconds=SECONDS)
        except ProjectError as error:
            return {'problem': str(error)}
        found = problem(tile.drawn, rows)
        return {'problem': found} if found else {'rows': rows}


def _source(tile: Tile) -> str:
    """What *tile* selects from, as SQL: its view, or its entry with the scenarios that asked for each run."""
    if tile.show is None:
        return sql.name(tile.view)
    return f'(select scenario, entry.* exclude (run) from scenarios join {sql.table(tile.show)} as entry using (run))'


def _select(tile: Tile, schema: pl.Schema, kept: Mapping[str, list[Any]]) -> str:
    """The rows *tile* draws, as SQL: of the labels *kept* by a filter, or by the tile, whose own word goes first.

    Of an entry, what is added up is added up before a mean is taken of it, so
    the mean day of a sum over hours is the mean of the days' sums.
    """
    labels = {**kept, **{column: _listed(some) for column, some in tile.at.items()}}
    where = ' and '.join(
        f'{sql.name(column)} in ({", ".join(sql.quoted(str(label)) for label in some)})'
        for column, some in labels.items()
    )
    text = f'from {_source(tile)}' + (f' where {where}' if where else '')
    if tile.show is None:
        return text
    shown = [column for column in schema if column in {tile.x, tile.y, tile.color, tile.facet}]
    means = [column for column, how in tile.over.items() if how == 'mean']
    text = f'select {_and([*shown, *means])}sum(value) as value {text} group by all having count(*) > 0'
    return f'select {_and(shown)}avg(value) as value from ({text}) group by all having count(*) > 0' if means else text


def _and(columns: list[str]) -> str:
    return ''.join(f'{sql.name(column)}, ' for column in columns)


def problem(tile: Tile, rows: pl.DataFrame) -> str | None:
    """Why *tile* cannot draw *rows*: too many, a column that is not there, or several numbers drawn as one.

    Five scenarios stacked into one bar look like one scenario that costs five
    times as much, so rows that no channel tells apart are refused.
    """
    if rows.height > ROWS:
        return f'There are more than {ROWS:,} rows. Aggregate or filter them' + (' in the view' if tile.view else '')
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
    else:
        try:
            rows = warehouse.query(f'select {sql.name(column)} as label from source.{sql.name(column)}')
            known = rows['label'].unique(maintain_order=True).to_list()
        except ProjectError:
            known = []
    return known + [label for label in present if label not in known]
