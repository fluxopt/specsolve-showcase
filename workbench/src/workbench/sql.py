"""One DuckDB connection that reads one folder and nothing else, and the queries it accepts.

Everything here takes the connection it works on. The ``duckdb`` module has one
of its own that every thread shares, where one request would read the result of
another.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import duckdb


def lock(con: duckdb.DuckDBPyConnection, folder: Path) -> None:
    """Let *con* read files under *folder* only, for as long as it lives.

    A ``COPY`` could still write there, which is why :func:`statement` accepts
    a query and nothing else.
    """
    con.execute('set python_enable_replacements = false')
    con.execute(f'set allowed_directories = [{quoted(folder.resolve().as_posix() + "/")}]')
    con.execute('set enable_external_access = false')
    con.execute('set lock_configuration = true')


def quoted(text: str) -> str:
    """*text* as an SQL string."""
    return "'" + text.replace("'", "''") + "'"


def name(text: str) -> str:
    """*text* as an SQL identifier."""
    return '"' + text.replace('"', '""') + '"'


def table(text: str) -> str:
    """*text*, a table as ``total`` or as ``dual.balance``, as an SQL identifier."""
    return '.'.join(map(name, text.split('.', 1)))


def note(text: str) -> str:
    """What the comment above a query says of it."""
    lines = [line.strip() for line in text.strip().splitlines()]
    first = next((at for at, line in enumerate(lines) if not line.startswith('--')), len(lines))
    return ' '.join(line.removeprefix('--').strip() for line in lines[:first])


def statement(con: duckdb.DuckDBPyConnection, sql: str) -> str:
    """The one query *sql* is, without its semicolon.

    Raises:
        duckdb.Error: Text that does not parse, or is anything but one query.
    """
    found = con.extract_statements(sql)
    if len(found) != 1 or found[0].type != duckdb.StatementType.SELECT:
        raise duckdb.InvalidInputException('Write one SELECT. A statement that writes, or a second one, is refused')
    return found[0].query.strip().rstrip(';')


def parameters(con: duckdb.DuckDBPyConnection, sql: str, values: Mapping[str, Any]) -> dict[str, Any]:
    """The *values* that *sql* names as ``$name``, which are all DuckDB accepts.

    Raises:
        duckdb.Error: A ``$name`` that *values* does not have.
    """
    named = con.extract_statements(sql)[0].named_parameters
    if unknown := sorted(named - values.keys()):
        raise duckdb.InvalidInputException(f'${unknown[0]} is no lever in project.yaml')
    return {key: values[key] for key in named}


def tables(con: duckdb.DuckDBPyConnection, sql: str) -> set[tuple[str, str]]:
    """Every table *sql* names, as ``(schema, table)``, the schema empty where it names none.

    Read off the parsed query, so the tables need not exist yet.
    """
    ((serialized,),) = con.execute('select json_serialize_sql(?::varchar)', [sql]).fetchall()
    found: set[tuple[str, str]] = set()

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            if node.get('type') == 'BASE_TABLE':
                found.add((node['schema_name'], node['table_name']))
            node = list(node.values())
        if isinstance(node, list):
            for child in node:
                walk(child)

    walk(json.loads(serialized))
    return found
