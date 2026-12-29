"""The model as a reader meets it: every entry of the spec, with its maths, what it is made from, and its data.

An entry is a parameter, a variable, a named expression or a constraint. Each
is known by its table, as a query names it: ``source.load``, ``primal.p``,
``expression.capex``, ``dual.balance``.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field, fields, is_dataclass
from pathlib import Path
from typing import Any

import mathspec
from mathspec import program
from mathspec.errors import MathSpecError
from mathspec.spec import Spec

from workbench import bindings, nature, places, sql
from workbench.dashboards import labelled
from workbench.project import PARSING, Project, ProjectError
from workbench.warehouse import Warehouse

#: What a node of the program is a use of: the schema of what it names, and the field that has the name.
USES = {
    program.ParameterReference: ('source', 'name'),
    program.ParameterDefined: ('source', 'name'),
    program.ParameterComparison: ('source', 'name'),
    program.VariableReference: ('primal', 'name'),
    program.VariableDefined: ('primal', 'name'),
    program.ExpressionReference: ('expression', 'name'),
    program.Dual: ('dual', 'constraint'),
}


@dataclass
class Entry:
    """One entry of the spec.

    Attributes:
        table: Where a query finds its values, as ``primal.p``.
        dims: Its dimensions, a sweep's own first where its values have it.
        tex: Its maths, as LaTeX. A parameter has none.
        uses: The table of each entry its maths or its bounds name.
        file: The binding that makes a parameter's rows.
        text: The text of that binding.
        scenarios: The scenarios whose spec has it, where that is not all of them.
        usual: How it is put together over each dimension, and why, where its maths says so.
        unit: What it is in, where project.yaml says so.
    """

    table: str
    dims: list[str]
    description: str
    tex: str | None = None
    uses: list[str] = field(default_factory=list)
    file: str | None = None
    text: str | None = None
    scenarios: list[str] = field(default_factory=list)
    usual: dict[str, nature.Usual] = field(default_factory=dict)
    unit: str | None = None


def read(project: Project, runs: Path) -> dict[str, Any]:
    """The entries of every scenario's spec, and the dimensions with their labels.

    Returns:
        ``entries``, those of the first scenario first, and ``dimensions``,
        each with the ``kind`` of its labels, whether the sweep ``swept`` it,
        the parameter that says how many each label ``stands`` for, whether a
        map knows where they are, as ``placed``, and, once something has run, its ``labels`` in order.

    Raises:
        ProjectError: No scenario whose spec loads.
    """
    specs, refused = {}, []
    for scenario in project.scenarios:
        try:
            specs[scenario] = project.case(scenario).spec
        except ProjectError as error:
            refused += error.problems
    if not specs:
        raise ProjectError(*refused)
    found: dict[str, Entry] = {}
    for scenario, spec in specs.items():
        for entry in _entries(project, spec):
            found.setdefault(entry.table, entry).scenarios.append(scenario)
    for entry in found.values():
        entry.scenarios = [] if len(entry.scenarios) == len(specs) else entry.scenarios
    try:
        warehouse = Warehouse(project, runs)
    except ProjectError:
        warehouse = None
    sliced = bindings.sliced(project)
    if warehouse and sliced:
        for entry in found.values():
            if sliced in _stored(warehouse, entry.table):
                entry.dims.insert(0, sliced)
    natures = {scenario: nature.of(spec) for scenario, spec in specs.items()}
    handed = nature.handed(project.settings.sweep)
    for entry in found.values():
        one = natures[(entry.scenarios or list(specs))[0]]
        usual = {dim: one.usual(entry.table, dim, handed) for dim in entry.dims}
        entry.usual = {dim: how for dim, how in usual.items() if how}
        entry.unit = project.settings.unit(entry.table)
    declared = {name: one for spec in specs.values() for name, one in spec.dimensions.items()}
    dimensions = [
        *([_dimension(warehouse, sliced, 'number', 'what the sweep solves one after the other', swept=True)] if sliced else []),
        *(_dimension(warehouse, name, KINDS.get(one.dtype, 'text'), one.description or '') for name, one in declared.items()),
    ]  # fmt: skip
    placed = places.files(project)
    for one in dimensions:
        one['stands'] = project.settings.weights.get(one['name'])
        one['placed'] = one['name'] in placed
    return {'entries': list(found.values()), 'dimensions': dimensions}


#: The kind of a dimension's labels, by the dtype the spec declares: a chart runs along a number or a time.
KINDS = {'int': 'number', 'float': 'number', 'datetime': 'time'}


def _dimension(
    warehouse: Warehouse | None, name: str, kind: str, description: str, swept: bool = False
) -> dict[str, Any]:
    labels = _labels(warehouse, name) if warehouse else []
    if any(isinstance(label, str) for label in labels):
        kind = 'text'
    return {'name': name, 'kind': kind, 'swept': swept, 'description': description, 'labels': labels}


def _labels(warehouse: Warehouse, name: str) -> list[Any]:
    """The labels of a dimension, in order, a sweep's own being those that were solved."""
    try:
        solved = warehouse.query(
            f'select distinct {sql.name(name)} as label from solves where label is not null order by all'
        )
        return solved['label'].to_list()
    except ProjectError:
        return labelled(warehouse, name, [])


def _stored(warehouse: Warehouse, table: str) -> list[str]:
    """The columns of *table* over the runs, none where no run has it."""
    try:
        return warehouse.query(f'from {sql.table(table)}', limit=0).columns
    except ProjectError:
        return []


def _entries(project: Project, spec: Spec) -> Iterator[Entry]:
    files, built = bindings.files(project), spec.program
    for name, one in spec.parameters.items():
        file = files.get(name)
        text = file.read_text() if file else None
        yield Entry(
            f'source.{name}', list(one.dims), one.description or '', file=file and f'bindings/{file.name}', text=text
        )
    for schema, group in (('primal', built.variables), ('expression', built.expressions), ('dual', built.constraints)):
        for name, one in group.items():
            uses = [f'{found}.{used}' for found, used in dict.fromkeys(_uses(one))]
            table = f'{schema}.{name}'
            yield Entry(
                table, list(one.dims), one.description or '', _tex(spec, name), [use for use in uses if use != table]
            )


def _tex(spec: Spec, name: str) -> str | None:
    """The line the typeset spec has for *name*; none where a variable and a constraint share it, which names two."""
    try:
        with PARSING:
            return mathspec.typeset_line(spec, name, 'latex', inline_expressions=False)
    except MathSpecError:
        return None


def _uses(node: Any) -> Iterator[tuple[str, str]]:
    """Every entry that *node* names, in the order it names them, a named expression counting as itself."""
    if use := USES.get(type(node)):
        schema, name = use
        yield schema, getattr(node, name)
    elif is_dataclass(node):
        for one in fields(node):
            yield from _uses(getattr(node, one.name))
    elif isinstance(node, tuple | list):
        for one in node:
            yield from _uses(one)
