"""What tells cases apart: the project's figures side by side, and what in each case makes it differ from the first."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass, replace
from functools import cached_property
from pathlib import Path
from typing import Any, Literal

import polars as pl

from workbench import aggregate, nature
from workbench.project import Project, Tile
from workbench.runs import find
from workbench.warehouse import SECONDS, Warehouse

#: Of all that an entry comes to, the share that has to differ before it counts as moved. Solvers differ by less.
NOISE = 1e-6
#: The entries that a case decides or that follow from it, and the ones that say what a limit is worth.
OF = {'quantities': ('primal', 'expression'), 'prices': ('dual',)}


@dataclass(frozen=True)
class Move:
    """How far one entry is from what it is in the first case, whole or at the label that its change is in.

    Attributes:
        tile: The entry as a chart by scenario and, where it is at a label, by the dimension of that.
        at: The label by its dimension, or nothing where the entry is whole.
        before: What it comes to in the first case, or ``None`` where that has none.
        after: The same in the other.
        how: How its labels were put together, in a word or two.
        said: The same in a sentence, as under a chart.
        unit: What both are in, or ``''`` where project.yaml does not say.
        share: How far apart they are, of the most that any entry comes to in the same unit.
    """

    tile: Tile
    at: dict[str, Any]
    before: float | None
    after: float | None
    how: str
    said: str
    unit: str
    share: float


def read(project: Project, runs: Path, one: str, other: str) -> dict[str, Any]:
    """What differs between the answers of two runs.

    Args:
        project: The project folder, for its figures.
        runs: The folder of runs.
        one: A scenario label or a run, as :func:`workbench.runs.find` takes it.
        other: The same, for the second run.

    Returns:
        ``figures``, the two rows of the project's own view, the scenarios in
        it named ``one`` and ``other``, or ``None``; and ``quantities`` and
        ``prices``, what :func:`moved` finds of each.

    Raises:
        ProjectError: No run by one of the names, or a view of figures that fails.
    """
    warehouse = Warehouse(project, runs, {'one': find(runs, one), 'other': find(runs, other)})
    cases = answered(warehouse)
    if len(cases) < 2:
        return {'figures': None} | {of: [] for of in OF}
    return {'figures': figures(warehouse)} | {of: moved(warehouse, cases, of)['other'] for of in OF}


def answered(warehouse: Warehouse, some: Sequence[str] | None = None) -> list[str]:
    """The cases that have an answer, of *some* or of all, in the project's own order."""
    found = warehouse.query("select scenario from scenarios where status = 'optimal' order by all")['scenario']
    known = [*warehouse.order, *(name for name in found if name not in warehouse.order)]
    return [name for name in known if name in set(found) and (some is None or name in some)]


def figures(warehouse: Warehouse) -> pl.DataFrame | None:
    """A row per case with what the project judges it by.

    That is the view ``figures`` in project.yaml names or, without one, the
    objective. A sweep has an objective per slice and nothing that says what
    they come to together, so it has ``None``.
    """
    if name := warehouse.project.settings.figures:
        return warehouse.query(name, seconds=SECONDS)
    if warehouse.slices:
        return None
    return warehouse.query("select scenario, objective from scenarios join solves using (run) where status = 'optimal'")


def moved(warehouse: Warehouse, cases: Sequence[str], of: Literal['quantities', 'prices']) -> dict[str, list[Move]]:
    """What makes each of *cases* differ from the first, the entry that is furthest apart first.

    An entry is put together over its dimensions as its maths says: output adds
    up, and a price is averaged. Slices of a sweep are averaged, as nothing
    says how many years each stands for. Where one label of a dimension of
    names has nine tenths of the change or more, or where changes cancel out,
    the entry is shown at that label, and whole otherwise. A dimension whose
    labels have weights in project.yaml is never shown at one of them.

    Args:
        warehouse: The runs.
        cases: The scenarios to put side by side, all of them answered.
        of: What a case decides, or what its limits are worth.

    Returns:
        The entries that differ, by each case but the first, and nothing where there is one case or none.

    Raises:
        ProjectError: What :func:`workbench.aggregate.draw` refuses.
    """
    if len(cases) < 2:
        return {}
    first, *others = cases
    found: dict[str, list[Move]] = {case: [] for case in others}
    most: dict[tuple[str, str], float] = {}
    for table, says in _entries(warehouse, cases, of):
        drawings = list(_drawings(warehouse, table, says, cases))
        for case in others:
            unit = case, drawings[0].drawn.unit or table
            most[unit] = max(most.get(unit, 0), *(one.whole(first, case) for one in drawings))
            if telling := _telling([move for one in drawings if (move := one.move(first, case))]):
                found[case].append(telling)
    ranked = {
        case: [replace(one, share=one.share / most[case, one.unit or one.tile.show]) for one in moves]
        for case, moves in found.items()
    }
    return {case: sorted(moves, key=lambda one: -one.share) for case, moves in ranked.items()}


def _entries(warehouse: Warehouse, cases: Sequence[str], of: str) -> Iterator[tuple[str, nature.Nature]]:
    """Every entry that a run of *cases* has, by its table, with what the spec of the first such run says of it."""
    runs = dict(warehouse.query('select scenario, run from scenarios').iter_rows())
    seen = set()
    for run in dict.fromkeys(runs[case] for case in cases):
        for schema in OF[of]:
            for file in sorted((warehouse.runs / run / 'answer' / schema).glob('*')):
                if (table := f'{schema}.{file.stem}') not in seen:
                    seen.add(table)
                    yield table, warehouse.nature(run)


@dataclass(frozen=True)
class _Drawing:
    """An entry in every case, whole or by the labels of *dim*, whose average it is where *mean*."""

    tile: Tile
    dim: str | None
    mean: bool
    drawn: aggregate.Drawn

    @cached_property
    def values(self) -> dict[Any, dict[str, float]]:
        """The number of each label that has one, by case."""
        found: dict[Any, dict[str, float]] = {}
        for row in self.drawn.rows.to_dicts():
            if row['value'] is not None:
                found.setdefault(row[self.dim] if self.dim else None, {})[row['scenario']] = row['value']
        return found

    def whole(self, first: str, case: str) -> float:
        """What all labels come to in the one of two cases that has more, a mean being the mean of its labels."""
        most = max(sum(abs(at.get(one, 0)) for at in self.values.values()) for one in (first, case))
        return most / (len(self.values) or 1 if self.mean else 1)

    def move(self, first: str, case: str) -> Move | None:
        """The label that is furthest apart, by how far that moves the whole; or ``None`` where nothing moves.

        A label that a case does not have counts as a zero there.
        """
        whole = self.whole(first, case)
        apart = {label: abs(at.get(case, 0) - at.get(first, 0)) for label, at in self.values.items()}
        label = max(apart, key=apart.__getitem__, default=None)
        by = apart.get(label, 0) / (len(apart) if self.mean else 1)
        if by <= NOISE * whole:
            return None
        at = self.values[label]
        how = ', then '.join(words for one, words in aggregate.HOWS.items() if one in self.tile.over.values())
        return Move(
            self.tile, {self.dim: label} if self.dim else {}, at.get(first), at.get(case), how,
            self.drawn.said, self.drawn.unit, by,
        )  # fmt: skip


def _drawings(warehouse: Warehouse, table: str, says: nature.Nature, cases: Sequence[str]) -> Iterator[_Drawing]:
    """*table* whole, and by each of its dimensions of names, put together as *says* has it.

    A label of a dimension with weights moves the whole by its weight as well
    as by its number, so such a dimension is only ever put together.
    """
    settings = warehouse.project.settings
    handed = nature.handed(settings.sweep)
    schema = {dim: dtype for dim, dtype in warehouse.columns(table).items() if dim not in ('run', 'value')}
    usual = {dim: says.usual(table, dim, handed) for dim in schema}
    hows = {dim: 'mean' if dim == warehouse.slices else one.how for dim, one in usual.items() if one}
    names = [dim for dim, dtype in schema.items() if not (dtype.is_numeric() or dtype.is_temporal())]
    for dim in [None, *(dim for dim in names if dim not in settings.weights)]:
        over = {one: how for one, how in hows.items() if one != dim}
        tile = Tile(title=table, show=table, mark='bar', x=dim or 'scenario', color=dim and 'scenario', over=over)
        drawn = aggregate.draw(warehouse, tile, {'scenario': cases}, None)
        yield _Drawing(tile, dim, hows.get(dim) == 'mean', drawn)


def _telling(moves: Sequence[Move]) -> Move | None:
    """Of one entry, whole and at a label of each dimension, the one that has most of its change."""
    whole = max((move.share for move in moves if not move.at), default=0)
    named = [move for move in moves if move.at and move.share >= 0.9 * whole]
    return max(named or moves, key=lambda move: move.share, default=None)
