"""What a change does to the results: two runs side by side, by the project's figures and by what moved."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import polars as pl

from workbench import sql
from workbench.project import Project
from workbench.runs import Run, find
from workbench.warehouse import SECONDS, Warehouse

#: Of all that an entry adds up to, the share that has to differ before it counts as moved. Solvers differ by less.
NOISE = 1e-6


def read(project: Project, runs: Path, one: str, other: str) -> dict[str, Any]:
    """What differs between the answers of two runs.

    Args:
        project: The project folder, for its figures.
        runs: The folder of runs.
        one: A scenario label or a run, as :func:`workbench.runs.find` takes it.
        other: The same, for the second run.

    Returns:
        ``figures``, the two rows of the project's own view, the scenarios in
        it named ``one`` and ``other``, or ``None``; and ``moved``: each
        variable and named expression that differs, the one with the largest
        share first, with the coordinate ``at`` which it differs most.

    Raises:
        ProjectError: No run by one of the names, or a view of figures that fails.
    """
    cases = {'one': find(runs, one), 'other': find(runs, other)}
    warehouse = Warehouse(project, runs, cases)
    if any(run.status != 'optimal' for run in cases.values()):
        return {'figures': None, 'moved': []}
    return {'figures': figures(warehouse), 'moved': _moved(warehouse, runs, *cases.values())}


def figures(warehouse: Warehouse) -> pl.DataFrame | None:
    """The rows of the view that ``figures`` in project.yaml names, or ``None`` where it names none."""
    name = warehouse.project.settings.figures
    return None if name is None else warehouse.query(name, seconds=SECONDS)


def _moved(warehouse: Warehouse, runs: Path, one: Run, other: Run) -> list[dict[str, Any]]:
    found = []
    for schema in ('primal', 'expression'):
        folders = [runs / run.run / 'answer' / schema for run in (one, other)]
        for name in sorted(set.intersection(*({file.stem for file in folder.glob('*')} for folder in folders))):
            if moved := _most(warehouse, f'{schema}.{name}', one, other):
                found.append(moved)
    return sorted(found, key=lambda entry: -entry['share'])


def _most(warehouse: Warehouse, table: str, one: Run, other: Run) -> dict[str, Any] | None:
    """How much of *table* differs, and where most. A coordinate that one of them has not is a zero there."""
    rows = [
        f'(select * exclude (run) from {sql.table(table)} where run = {sql.quoted(run.run)})' for run in (one, other)
    ]
    dims = [name for name in warehouse.query(f'from {rows[0]}', limit=0).columns if name != 'value']
    keys = ', '.join(map(sql.name, dims))
    joined = f'full join {rows[1]} as b using ({keys})' if dims else f'cross join {rows[1]} as b'
    both = warehouse.query(
        f'select {keys + ", " if dims else ""}coalesce(a.value, 0) as before, coalesce(b.value, 0) as after '
        f'from {rows[0]} as a {joined}',
        seconds=SECONDS,
    ).filter(pl.col('before').is_finite() & pl.col('after').is_finite())
    apart = both.select((pl.col('after') - pl.col('before')).abs().alias('by'))['by']
    whole = max(both['before'].abs().sum(), both['after'].abs().sum())
    if not whole or apart.sum() / whole < NOISE:
        return None
    ((*at, before, after),) = both[int(apart.arg_max())].rows()
    return {
        'table': table,
        'share': apart.sum() / whole,
        'at': dict(zip(dims, at, strict=True)),
        'before': before,
        'after': after,
    }
