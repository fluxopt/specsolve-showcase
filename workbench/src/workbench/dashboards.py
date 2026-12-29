"""Dashboards: views as tables and charts, held to the views' columns before anything is solved.

A dashboard says which view, which mark and which columns. What a chart looks
like is the page's own affair, so one dashboard file reads the same in any of
them.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import polars as pl

from workbench import sql
from workbench.project import Dashboard, Project, ProjectError, Tile
from workbench.warehouse import Warehouse

#: How many rows a tile may have. More than a page can draw, and a sign that the view should aggregate.
ROWS = 20_000
#: How long a tile's query may take.
SECONDS = 30


def check(project: Project, views: Mapping[str, pl.Schema]) -> list[str]:
    """Every tile and filter that names a view or a column there is none of.

    Args:
        project: The project folder.
        views: The columns of each view that holds to the spec. A tile of
            another view is left alone, because the view is reported already.
    """
    problems = []
    for name, dashboard in project.dashboards.items():
        where = f'dashboards/{name}.yaml'
        for at, tile in enumerate(dashboard.tiles):
            if tile.view not in project.views:
                problems.append(f'{where}: tiles.{at}: views/{tile.view}.sql does not exist')
            elif tile.view in views and (wrong := _mismatch(tile, views[tile.view])):
                problems.append(f'{where}: tiles.{at}: {wrong}')
        used = [views[tile.view] for tile in dashboard.tiles if tile.view in views]
        for column in dashboard.filters:
            if len(used) == len(dashboard.tiles) and not any(column in schema for schema in used):
                problems.append(f"{where}: filters: none of its views returns a column '{column}'")
    return problems


def _mismatch(tile: Tile, schema: pl.Schema) -> str | None:
    """The first column *tile* names that its view does not have, or that is no number where a number is drawn."""
    for channel in ('x', 'y', 'color', 'facet'):
        column = getattr(tile, channel)
        if column is not None and column not in schema:
            return f"{channel}: views/{tile.view}.sql returns no column '{column}'. It returns: {', '.join(schema)}"
    if tile.mark == 'table' or schema[value(tile, schema)].is_numeric():
        return None
    needs = {'bar': 'a number as x or y', 'cells': 'a number as color'}.get(tile.mark, 'a number as y')
    return f"a tile with mark '{tile.mark}' needs {needs}, and '{value(tile, schema)}' is text"


def value(tile: Tile, schema: Mapping[str, pl.DataType]) -> str:
    """The column a chart draws as length, height or colour. A bar lies on its side where ``y`` is no number."""
    if tile.mark == 'cells':
        return tile.color
    return tile.x if tile.mark == 'bar' and not schema[tile.y].is_numeric() else tile.y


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
    labels = {column: page.labels[column] for column in page.drawn}
    return dashboard.model_dump() | {'filters': filters, 'tiles': tiles, 'labels': labels}


class _Page:
    """A dashboard over the runs as they are now."""

    def __init__(self, warehouse: Warehouse, dashboard: Dashboard) -> None:
        self.warehouse, self.dashboard = warehouse, dashboard
        self.schemas = {tile.view: self._schema(tile.view) for tile in dashboard.tiles}
        self.drawn = self._drawn()
        self.present = {column: self._present(column) for column in {**dashboard.filters, **self.drawn}}
        self.labels = {column: _labels(warehouse, column, present) for column, present in self.present.items()}

    def _schema(self, view: str) -> pl.Schema | str:
        """The columns of *view*, or why it has none."""
        try:
            return self.warehouse.query(view, limit=0).schema
        except ProjectError as error:
            return str(error)

    def _present(self, column: str) -> list[Any]:
        """Every label of *column* that a view returns, whatever a filter keeps, sorted."""
        views = [view for view, schema in self.schemas.items() if not isinstance(schema, str) and column in schema]
        labels = f'select distinct {sql.name(column)} as label from {{}} where label is not null'
        found = [self.warehouse.query(labels.format(sql.name(view)), seconds=SECONDS)['label'] for view in views]
        return sorted({label for labels in found for label in labels})

    def _drawn(self) -> dict[str, None]:
        """Every column a chart reads as labels: all but the number it draws, and a scale such as a time."""
        found = {}
        for tile in self.dashboard.tiles:
            schema = self.schemas[tile.view]
            if not (tile.mark == 'table' or isinstance(schema, str) or _mismatch(tile, schema)):
                found |= dict.fromkeys(_labelled(tile, schema))
        return found

    def filter(self, column: str, pick: str, chosen: Sequence[str]) -> dict[str, Any]:
        options = [label for label in self.labels[column] if label in self.present[column]]
        kept = [option for option in options if str(option) in chosen]
        if pick == 'one':
            kept = (kept or options)[:1]
        return {'column': column, 'pick': pick, 'options': options, 'chosen': kept or options}

    def draw(self, tile: Tile, filters: list[dict[str, Any]]) -> dict[str, Any]:
        """The rows of *tile*, or the problem that keeps it from having any."""
        schema = self.schemas[tile.view]
        if isinstance(schema, str):
            return {'problem': schema}
        kept = [one for one in filters if one['column'] in schema and one['chosen'] != one['options']]
        where = ' and '.join(
            f'{sql.name(one["column"])} in ({", ".join(sql.quoted(str(label)) for label in one["chosen"])})'
            for one in kept
        )
        text = f'from {sql.name(tile.view)}' + (f' where {where}' if where else '')
        try:
            rows = self.warehouse.query(text, limit=ROWS + 1, seconds=SECONDS)
        except ProjectError as error:
            return {'problem': str(error)}
        found = problem(tile, rows)
        return {'problem': found} if found else {'rows': rows}


def problem(tile: Tile, rows: pl.DataFrame) -> str | None:
    """Why *tile* cannot draw *rows*: too many, a column that is not there, or several numbers drawn as one.

    Five scenarios stacked into one bar look like one scenario that costs five
    times as much, so rows that no channel tells apart are refused.
    """
    if rows.height > ROWS:
        return f'There are more than {ROWS:,} rows. Aggregate or filter them in the view'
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
    return {column: _labels(warehouse, column, some) for column, some in present.items()}


def _labelled(tile: Tile, schema: Mapping[str, pl.DataType]) -> list[str]:
    """Every column of a chart that is read as labels: all but the number it draws, and a scale such as a time."""
    named = [column for column in (tile.x, tile.y, tile.color, tile.facet) if column not in (None, value(tile, schema))]
    return [column for column in named if not (schema[column].is_float() or schema[column].is_temporal())]


def _labels(warehouse: Warehouse, column: str, present: list[Any]) -> list[Any]:
    """*present* in the column's own order: the scenarios' files, a dimension's binding, or as they are.

    A label no row has is in it too, so that a chart gives the others the same
    colours once it is there.
    """
    if column == 'scenario':
        known = list(warehouse.project.scenarios)
    else:
        try:
            rows = warehouse.query(f'select {sql.name(column)} as label from source.{sql.name(column)}')
            known = rows['label'].unique(maintain_order=True).to_list()
        except ProjectError:
            known = []
    return known + [label for label in present if label not in known]
