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

import threading
from collections.abc import Callable, Mapping
from pathlib import Path

import duckdb
import polars as pl

from workbench import bindings, nature, sql
from workbench.project import Case, Project, ProjectError
from workbench.runs import Run, every, last

SCHEMAS = {'primal': 'answer/primal', 'dual': 'answer/dual', 'expression': 'answer/expression', 'source': 'sources'}
#: Where a name without its schema is looked up, in order.
SEARCHED = ['primal', 'expression', 'source']
#: How long a query that the page asks for may take.
SECONDS = 30
SOLVES = {'termination_condition': pl.String, 'objective': pl.Float64, 'solved_at': pl.Datetime('us', 'UTC')}


def query(project: Project, text: str, *, runs: Path) -> pl.DataFrame:
    """The rows of one query over the runs.

    Args:
        project: The project folder, for its views.
        text: One SELECT, or the name of a view.
        runs: The folder of runs.

    Raises:
        ProjectError: No run to query, or what DuckDB refuses in the query. A
            query reads ``runs/`` and nothing else, and writes nothing.
    """
    return Warehouse(project, runs).query(text)


class Warehouse:
    """The runs as they are now, for one query or several.

    Args:
        project: The project folder, for its views.
        runs: The folder of runs.
        cases: The runs that ``scenarios`` has, by the name each goes by there.
            By default every label that asked, with the run that answered it last.

    Raises:
        ProjectError: No run to query.

    Attributes:
        order: The scenarios as the project's files name them, or the *cases* as they were given.
        slices: The dimension a sweep solves label by label, if there is a sweep.
    """

    def __init__(self, project: Project, runs: Path, cases: Mapping[str, Run] | None = None) -> None:
        self.project, self.runs, self.known = project, runs, every(runs)
        if not self.known:
            raise ProjectError(f'{runs} has no run yet. Solve one first: workbench run')
        self._con, self._defined, self._columns, self._told = _connection(runs), set(), {}, {}
        self.slices = bindings.sliced(project)
        self.order = list(project.scenarios if cases is None else cases)
        _create(self._con, 'scenarios', _scenarios(project, _latest(self.known) if cases is None else cases))
        _solves(self._con, runs, self.known, self.slices)

    def query(self, text: str, *, limit: int | None = None, seconds: float | None = None) -> pl.DataFrame:
        """The rows of *text*, one SELECT or the name of a view.

        Args:
            text: What to select.
            limit: How many rows to return at most; all by default.
            seconds: When to give up; never by default.

        Raises:
            ProjectError: What DuckDB refuses in the query, or a query that took longer than *seconds*.
        """
        timer = threading.Timer(seconds or 0, self._con.interrupt)
        if seconds:
            timer.start()
        try:
            asked = sql.statement(self._con, f'from {sql.name(text)}' if text in self.project.views else text)
            _define(self._con, self.project, asked, self._stored, self._defined)
            rows = self._con.sql(asked)
            return (rows if limit is None else rows.limit(limit)).pl()
        except duckdb.InterruptException as error:
            raise ProjectError(f'The query was stopped after {seconds:g} seconds') from error
        except duckdb.Error as error:
            raise ProjectError(str(error)) from error
        finally:
            timer.cancel()

    def told(self, text: str) -> pl.DataFrame:
        """The rows of *text*, asked once: for the few rows that every chart of a dimension needs again."""
        if text not in self._told:
            self._told[text] = self.query(text)
        return self._told[text]

    def columns(self, table: str) -> pl.Schema:
        """The columns of a table over the runs, by its name with its schema.

        Raises:
            ProjectError: No run has it.
        """
        if table not in self._columns:
            self._columns[table] = self.query(f'from {sql.table(table)}', limit=0).schema
        return self._columns[table]

    def named(self, show: str) -> str:
        """The table that *show* names, as ``primal.p`` for ``p``, looked up as a query looks it up.

        Raises:
            ProjectError: No run has it.
        """
        for table in [show] if '.' in show else [f'{schema}.{show}' for schema in SEARCHED]:
            try:
                self.columns(table)
            except ProjectError:
                continue
            return table
        raise ProjectError(f"No run has '{show}' yet. Solve a scenario whose spec declares it")

    def nature(self, run: str) -> nature.Nature:
        """What the spec that *run* was solved with says of its entries."""
        return nature.written((self.runs / run / 'spec.yaml').read_text())

    def _stored(self, schema: str, name: str) -> None:
        """``<schema>.<name>`` over every run that has it: one file for a solve, one per slice for a sweep."""
        under = f'{SCHEMAS[schema]}/{name}'
        files = [
            file.as_posix()
            for folder in (self.runs / one.run for one in self.known)
            for file in [folder / f'{under}.parquet', *sorted((folder / under).glob('*.parquet'))]
            if file.is_file()
        ]
        if files:
            self._con.execute(
                f'create view {schema}.{sql.name(name)} as '
                f'select * exclude (specsolve_run), specsolve_run as run from {_parquet(files)}'
            )


def check(
    project: Project, case: Case, sources: dict[str, pl.Schema]
) -> tuple[list[str], dict[str, pl.Schema], dict[str, pl.Schema]]:
    """Every view that names a table or a column that *case* does not have, and the columns of the others.

    Each view is bound over empty tables in the shapes the spec declares, so
    nothing is solved and no row is read.

    Returns:
        The problems, the columns of each view without one, and the columns of
        each table, by its name with its schema.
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

    con = _connection(project.root / 'views')
    _create(con, 'scenarios', _scenarios(project, {}))
    _create(con, 'solves', pl.DataFrame(schema={'run': pl.String, **key, **SOLVES}))
    for (schema, table), shape in shapes.items():
        _create(con, f'{schema}.{sql.name(table)}', pl.DataFrame(schema={**shape, 'run': pl.String}))
    problems, columns, defined = [], {}, set()
    for name in project.views:
        try:
            asked = sql.statement(con, f'from {sql.name(name)}')
            _define(con, project, asked, lambda schema, table: None, defined)
            columns[name] = con.sql(asked).limit(0).pl().schema
        except (duckdb.Error, ProjectError) as error:
            problems.append(f'views/{name}.sql: {str(error).splitlines()[0]}')
    return problems, columns, {f'{schema}.{table}': pl.Schema(shape) for (schema, table), shape in shapes.items()}


def _connection(folder: Path) -> duckdb.DuckDBPyConnection:
    """A database with the schemas a query may name, that reads *folder* and nothing else."""
    con = duckdb.connect()
    for schema in SCHEMAS:
        con.execute(f'create schema {schema}')
    con.execute(f"set search_path = 'main,{','.join(SEARCHED)}'")
    sql.lock(con, folder)
    return con


def _define(
    con: duckdb.DuckDBPyConnection,
    project: Project,
    asked: str,
    stored: Callable[[str, str], None],
    defined: set[tuple[str, str]],
    inside: tuple[str, ...] = (),
) -> None:
    """Create each table and view that *asked* names, and that those name in turn, and no other.

    Opening a table reads the head of every run's file, so the ones a query
    does not name are left alone, and the ones in *defined* are not opened again.
    """
    for schema, name in sorted(sql.tables(con, asked)):
        if not schema and name in project.views:
            if name in inside:
                raise ProjectError(f'views/{name}.sql reads itself')
            if ('', name) not in defined:
                text = sql.statement(con, project.views[name])
                _define(con, project, text, stored, defined, (*inside, name))
                con.execute(f'create view main.{sql.name(name)} as {text}')
                defined.add(('', name))
            continue
        for candidate in [schema] if schema else SEARCHED:
            if candidate in SCHEMAS and (candidate, name) not in defined:
                stored(candidate, name)
                defined.add((candidate, name))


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


def _latest(known: list[Run]) -> dict[str, Run]:
    """Every scenario label, with the run that answered it last."""
    every_ask = [(asked.at, label, one) for one in known for label, asked in one.asked.items()]
    return {label: one for _, label, one in sorted(every_ask, key=lambda ask: ask[0])}


def _scenarios(project: Project, cases: Mapping[str, Run]) -> pl.DataFrame:
    """One row per case, with its levers as one struct."""
    levers = {name: pl.Series([lever.default]).dtype for name, lever in project.settings.levers.items()}
    rows = [
        {'scenario': label, 'run': one.run, 'status': one.status, 'commit': asked.commit, 'asked_at': asked.at}
        | ({'levers': {name: asked.levers.get(name) for name in levers}} if levers else {})
        for label, one in sorted(cases.items())
        for asked in [one.asked.get(label) or last(one)]
    ]
    text = dict.fromkeys(['scenario', 'run', 'status', 'commit', 'asked_at'], pl.String)
    return pl.DataFrame(rows, schema=text | ({'levers': pl.Struct(levers)} if levers else {}), strict=False)


def _create(con: duckdb.DuckDBPyConnection, table: str, rows: pl.DataFrame) -> None:
    con.register('rows_', rows.to_arrow())
    con.execute(f'create table {table} as from rows_')
    con.unregister('rows_')
