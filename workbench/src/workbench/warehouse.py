"""SQL over every run, and the check that holds a view to the spec before any run exists.

A query sees these tables, each with a ``run`` column:

    scenarios                  one row per scenario label, for the run that answered it last: scenario, status, levers
    solves                     one row per solve, so per slice of a sweep: termination_condition, objective, solved_at
    primal.<variable>          the dimensions and value
    dual.<constraint>          the same, for a shadow price
    expression.<name>          the same, for a named expression
    source.<name>              an input, as it was solved
    <view>                     a query under views/, by name

A name without its schema is looked up in that order, duals apart: ``p`` is
``primal.p``. In a sweep by label every answer also has the sweep's own column.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import duckdb
import polars as pl

from workbench import bindings, sql
from workbench.project import Case, Project, ProjectError
from workbench.runs import Run, every

SCHEMAS = {'primal': 'answer/primal', 'dual': 'answer/dual', 'expression': 'answer/expression', 'source': 'sources'}
SOLVES = {'termination_condition': pl.String, 'objective': pl.Float64, 'solved_at': pl.Datetime('us', 'UTC')}


def query(project: Project, text: str, *, runs: Path) -> pl.DataFrame:
    """The rows *text* selects over the runs.

    Args:
        project: The project folder, for its views and the levers.
        text: One SELECT, or the name of a view.
        runs: The folder of runs.

    Raises:
        ProjectError: No run to query, or what DuckDB refuses in the query. A
            query reads ``runs/`` and nothing else, and writes nothing.
    """
    known = every(runs)
    if not known:
        raise ProjectError(f'{runs} has no run yet. Solve one first: workbench run')
    con = _connection(runs)
    try:
        asked = sql.statement(f'from {sql.name(text)}' if text in project.views else text)
        _create(con, 'scenarios', _scenarios(project, known))
        _solves(con, runs, known, bindings.sliced(project))
        _define(con, project, asked, lambda schema, name: _stored(con, runs, known, schema, name))
        return con.sql(asked).pl()
    except duckdb.Error as error:
        raise ProjectError(str(error)) from error


def check(project: Project, case: Case, sources: dict[str, pl.Schema]) -> list[str]:
    """Every view that names a table or a column that *case* does not have.

    Each view is bound over empty tables in the shapes the spec declares, so
    nothing is solved and no row is read.
    """
    slices = bindings.sliced(project)
    key = next(({slices: found[slices]} for found in sources.values() if slices in found), {})
    program, dtype = case.spec.program, {name: bindings.TYPES[d.dtype] for name, d in case.spec.dimensions.items()}
    declared = {'primal': program.variables, 'dual': program.constraints, 'expression': program.expressions}
    shapes = {
        (schema, name): key | {dim: dtype[dim] for dim in entry.dims} | {'value': pl.Float64}
        for schema, entries in declared.items()
        for name, entry in entries.items()
    } | {('source', name): dict(found) for name, found in sources.items()}

    problems = []
    for name in project.views:
        con = _connection(project.root / 'views')
        _create(con, 'scenarios', _scenarios(project, []))
        _create(con, 'solves', pl.DataFrame(schema={'run': pl.String, **key, **SOLVES}))
        for (schema, table), shape in shapes.items():
            _create(con, f'{schema}.{sql.name(table)}', pl.DataFrame(schema={**shape, 'run': pl.String}))
        try:
            asked = sql.statement(f'from {sql.name(name)}')
            _define(con, project, asked, lambda schema, table: None)
            con.execute(f'describe {asked}')
        except (duckdb.Error, ProjectError) as error:
            problems.append(f'views/{name}.sql: {str(error).splitlines()[0]}')
    return problems


def _connection(folder: Path) -> duckdb.DuckDBPyConnection:
    """A database with the schemas a query may name, that reads *folder* and nothing else."""
    con = duckdb.connect()
    for schema in SCHEMAS:
        con.execute(f'create schema {schema}')
    con.execute("set search_path = 'main,primal,expression,source'")
    sql.lock(con, folder)
    return con


def _define(con: duckdb.DuckDBPyConnection, project: Project, asked: str, stored: Any, inside: tuple = ()) -> None:
    """Create each table and view that *asked* names, and that those name in turn, and no other.

    Opening a table reads the head of every run's file, so the ones a query
    does not name are left alone.
    """
    for schema, name in sorted(sql.tables(asked)):
        if not schema and name in project.views:
            if name in inside:
                raise ProjectError(f'views/{name}.sql reads itself')
            text = sql.statement(project.views[name])
            _define(con, project, text, stored, (*inside, name))
            con.execute(f'create or replace view main.{sql.name(name)} as {text}')
            continue
        for candidate in [schema] if schema else ['primal', 'expression', 'source']:
            if candidate in SCHEMAS:
                stored(candidate, name)


def _stored(con: duckdb.DuckDBPyConnection, runs: Path, known: list[Run], schema: str, name: str) -> None:
    """``<schema>.<name>`` over every run that has it: one file for a solve, one per slice for a sweep."""
    under = f'{SCHEMAS[schema]}/{name}'
    files = [
        file.as_posix()
        for one in known
        for file in [runs / one.run / f'{under}.parquet', *sorted((runs / one.run / under).glob('*.parquet'))]
        if file.is_file()
    ]
    if files:
        con.execute(
            f'create or replace view {schema}.{sql.name(name)} as '
            f'select * exclude (specsolve_run), specsolve_run as run from {_parquet(files)}'
        )


def _solves(con: duckdb.DuckDBPyConnection, runs: Path, known: list[Run], slices: str | None) -> None:
    """``solves`` over every run's record, which names a slice as text: it is cast to the type of its own dimension."""
    answers = [runs / one.run / 'answer' for one in known]
    files = [file.as_posix() for answer in answers for file in sorted(answer.glob('record*'))]
    record = _parquet([file if file.endswith('.parquet') else f'{file}/*.parquet' for file in files])
    keys = [file.as_posix() for answer in answers if (file := answer / 'keys.parquet').is_file()]
    key = ''
    if slices and keys:
        column = sql.name(slices)
        ((_, dtype, *_),) = con.execute(f'describe select {column} from {_parquet(keys)}').fetchall()
        key = f'case slice_axis when {sql.quoted(slices)} then slice::{dtype} end as {column}, '
    con.execute(f'create view solves as select specsolve_run as run, {key}{", ".join(SOLVES)} from {record}')


def _parquet(files: list[str]) -> str:
    return f'read_parquet([{", ".join(map(sql.quoted, files))}], union_by_name = true)'


def _scenarios(project: Project, known: list[Run]) -> pl.DataFrame:
    """One row per scenario label, for the run that answered it last, with its levers as one struct."""
    levers = {name: pl.Series([lever.default]).dtype for name, lever in project.settings.levers.items()}
    every_ask = [(asked.at, label, one) for one in known for label, asked in one.asked.items()]
    latest = {label: one for _, label, one in sorted(every_ask, key=lambda ask: ask[0])}
    rows = [
        {'scenario': label, 'run': one.run, 'status': one.status, 'commit': asked.commit, 'asked_at': asked.at}
        | ({'levers': {name: asked.levers.get(name) for name in levers}} if levers else {})
        for label, one in sorted(latest.items())
        for asked in [one.asked[label]]
    ]
    text = dict.fromkeys(['scenario', 'run', 'status', 'commit', 'asked_at'], pl.String)
    return pl.DataFrame(rows, schema=text | ({'levers': pl.Struct(levers)} if levers else {}), strict=False)


def _create(con: duckdb.DuckDBPyConnection, table: str, rows: pl.DataFrame) -> None:
    con.register('rows_', rows.to_arrow())
    con.execute(f'create table {table} as from rows_')
    con.unregister('rows_')
