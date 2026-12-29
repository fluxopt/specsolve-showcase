"""From raw tables to the sources a spec asks for, one binding per name.

A binding is ``bindings/<name>.sql``, a query over ``raw.<table>`` that reads a
lever as ``$lever``, or ``bindings/<name>.py``, a function ``<name>(raw,
levers)`` that returns a polars frame. The spec is the contract for both: a
parameter's binding returns its dimensions and ``value``, a dimension's returns
its labels in order. :meth:`Bindings.check` holds every binding to that and
computes no rows; :meth:`Bindings.resolve` computes them.

SQL runs in a DuckDB that reads ``data/`` and nothing else. Python can do
anything, so it is for the few bindings SQL cannot write, and for committed
files only.
"""

from __future__ import annotations

import functools
import re
import runpy
from collections.abc import Iterable
from pathlib import Path

import duckdb
import polars as pl
from mathspec.spec import Spec

from workbench import sql
from workbench.project import Case, Project, ProjectError

#: How SQL and polars each read a raw table. Polars takes a CSV column's type from
#: the first 10,000 rows, which is a year of hours.
READERS = {
    '.csv': ('read_csv', functools.partial(pl.scan_csv, infer_schema_length=10_000, try_parse_dates=True)),
    '.parquet': ('read_parquet', pl.scan_parquet),
}

#: The polars type a source's column gets, by the dtype the spec declares.
TYPES = {'float': pl.Float64, 'int': pl.Int64, 'str': pl.String, 'bool': pl.Boolean, 'datetime': pl.Datetime('us')}


def columns(spec: Spec) -> dict[str, dict[str, str]]:
    """What each source holds: a dtype per column, by the name the spec declares."""
    dtype = {name: dimension.dtype for name, dimension in spec.dimensions.items()}
    return {
        **{name: {name: dtype[name]} for name in spec.dimensions},
        **{name: {c: dtype[dim] for c, dim in relation.columns} for name, relation in spec.program.relations.items()},
        **{name: {**{d: dtype[d] for d in p.dims}, 'value': p.dtype} for name, p in spec.parameters.items()},
    }


def sliced(project: Project) -> str | None:
    """The dimension a sweep cuts the sources by and the spec does not declare, such as the year."""
    sweep = project.settings.sweep
    return sweep['dim'] if sweep and sweep.get('each') == 'label' else None


class Bindings:
    """The bindings of one case, over the raw tables, with the levers the case sets.

    Attributes:
        schemas: The columns of each binding :meth:`check` found nothing wrong with.
    """

    def __init__(self, project: Project, case: Case) -> None:
        self.project, self.case = project, case
        self.files, self.slices = files(project), sliced(project)
        self.schemas: dict[str, pl.Schema] = {}
        self._con = raw(project)

    def check(self) -> list[str]:
        """Every problem in the bindings the case's spec needs."""
        problems = []
        for name, needed in columns(self.case.spec).items():
            if name not in self.files:
                problems.append(f"bindings/{name}.sql does not exist, and model.yaml declares '{name}'")
                continue
            where = f'bindings/{self.files[name].name}'
            try:
                found = self._frame(name, 'limit 0').collect_schema()
            except Exception as error:  # a binding is the user's code, and may raise anything
                problems.append(f'{where}: {str(error).splitlines()[0]}')
                continue
            if mismatch := _mismatch(found, needed, self.slices):
                problems.append(f'{where}: {mismatch}')
            else:
                self.schemas[name] = found
        return problems

    def resolve(self) -> dict[str, pl.DataFrame]:
        """The sources of the case: every binding computed, in the spec's columns and types.

        A parameter's rows are sorted by their labels, so the same rows give
        the same table whatever order a query returned them in. A dimension's
        rows keep their order, which is the order of its labels.

        Raises:
            ProjectError: Every problem :meth:`check` finds, or the first
                binding that fails on its rows, such as a text cast to a number.
        """
        if problems := self.check():
            raise ProjectError(*problems)
        sources = {}
        for name, needed in columns(self.case.spec).items():
            kept = [self.slices] * (self.slices in self.schemas[name]) + list(needed)
            labels = [column for column in kept if column != 'value']
            ordered = name in self.case.spec.dimensions or not labels
            try:
                table = self._frame(name).select(kept).with_columns(pl.col(c).cast(TYPES[t]) for c, t in needed.items())
                sources[name] = (table if ordered else table.sort(labels)).collect()
            except Exception as error:  # a binding is the user's code, and may raise anything
                raise ProjectError(f'bindings/{self.files[name].name}: {str(error).splitlines()[0]}') from error
        return sources

    def _frame(self, name: str, limit: str = '') -> pl.LazyFrame:
        """What the binding of *name* returns. SQL is computed here, up to *limit*, and polars when it is collected."""
        return self._sql(name, limit) if self.files[name].suffix == '.sql' else self._python(name)

    def _sql(self, name: str, limit: str) -> pl.LazyFrame:
        query = sql.statement(self._con, self.files[name].read_text())
        if name in self.case.spec.dimensions and not re.search(r'\border\s+by\b', query, re.IGNORECASE):
            raise duckdb.InvalidInputException(
                "The rows of a dimension are its labels in order, so the query needs an 'order by'"
            )
        values = sql.parameters(self._con, query, self.case.levers)
        return self._con.sql(f'select * from (\n{query}\n) {limit}', params=values).pl().lazy()

    def _python(self, name: str) -> pl.LazyFrame:
        data = by_name(self.project.root / 'data', READERS)
        raw = {table: READERS[file.suffix][1](file) for table, file in data.items()}
        return runpy.run_path(str(self.files[name]))[name](raw, dict(self.case.levers)).lazy()


def raw(project: Project) -> duckdb.DuckDBPyConnection:
    """A DuckDB with every table under ``data/`` as ``raw.<table>``, that reads nothing else.

    Raises:
        ProjectError: A table that DuckDB cannot read.
    """
    con = duckdb.connect()
    con.execute('create schema raw')
    for name, file in by_name(project.root / 'data', READERS).items():
        reader, _ = READERS[file.suffix]
        try:
            con.execute(f'create view raw.{sql.name(name)} as from {reader}({sql.quoted(file.as_posix())})')
        except duckdb.Error as error:
            raise ProjectError(f'data/{file.name}: {str(error).splitlines()[0]}') from error
    sql.lock(con, project.root / 'data')
    return con


def files(project: Project) -> dict[str, Path]:
    """The file that binds each name.

    Raises:
        ProjectError: A name with both a ``.sql`` and a ``.py``.
    """
    return by_name(project.root / 'bindings', ['.sql', '.py'])


def by_name(folder: Path, suffixes: Iterable[str]) -> dict[str, Path]:
    """Each file in *folder* with one of *suffixes*, by its name without it. Any other file is left alone."""
    found: dict[str, Path] = {}
    for file in sorted(folder.glob('*')):
        if file.suffix not in suffixes:
            continue
        if other := found.get(file.stem):
            raise ProjectError(f'{folder.name}/{file.stem} is both {other.suffix} and {file.suffix}. Keep one')
        found[file.stem] = file
    return found


def _mismatch(found: pl.Schema, needed: dict[str, str], slices: str | None) -> str | None:
    """How *found* differs from the columns the spec needs, a sweep's own column being allowed."""
    if found.keys() - {slices} != needed.keys():
        also = f", and may return '{slices}'" if slices else ''
        return f'returns the columns {", ".join(found)}. It has to return {", ".join(needed)}{also}'
    wrong = [column for column, dtype in needed.items() if not _fits(found[column], dtype)]
    if wrong:
        return f"column '{wrong[0]}' is {found[wrong[0]]}, and model.yaml declares it as {needed[wrong[0]]}"
    return None


def _fits(found: pl.DataType, dtype: str) -> bool:
    match dtype:
        case 'float':
            return found.is_numeric()
        case 'int':
            return found.is_integer()
        case 'str':
            return found == pl.String or isinstance(found, pl.Enum | pl.Categorical)
        case 'bool':
            return found == pl.Boolean
        case _:
            return found == pl.Datetime or found == pl.Date
