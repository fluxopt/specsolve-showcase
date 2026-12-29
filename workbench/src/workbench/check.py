"""Everything that can be wrong in a project folder, found without solving."""

from __future__ import annotations

import polars as pl
from mathspec.spec import Spec

from workbench import bindings, dashboards, places, warehouse
from workbench.project import Project, ProjectError


def check(project: Project) -> dict[str, list[str]]:
    """Every problem, with the scenarios it is in where that is not all of them."""
    try:
        scenarios, unread, _ = list(project.scenarios), set(bindings.files(project)), project.dashboards
        unmeasured, prices, first = set(project.settings.units), set(), project.settings.reference
        found: dict[str, list[str]] = {problem: [] for problem in places.check(project)}
    except ProjectError as error:
        return {problem: [] for problem in error.problems}
    if first is not None and first not in scenarios:
        return {f'project.yaml: reference: scenarios/{first}.yaml does not exist': []}
    for scenario in scenarios:
        try:
            case = project.case(scenario)
            unmeasured -= _measured(project, case.spec)
            prices |= {name for name in unmeasured if name in case.spec.constraints}
            bound = bindings.Bindings(project, case)
            unread -= bindings.columns(case.spec).keys()
            problems = bound.check() + _weights(project, case.spec)
            if not problems:
                problems, views, tables = warehouse.check(project, case, bound.schemas)
                problems += _figures(project, views) + dashboards.check(project, views, tables)
        except ProjectError as error:
            problems = error.problems
        for problem in problems:
            found.setdefault(problem, []).append(scenario)
    if not found:
        idle = [f"bindings/{name}: no scenario's spec declares '{name}'" for name in sorted(unread)]
        idle += [
            f"project.yaml: units: no scenario's spec has '{name}'"
            + (f". Its price is 'dual.{name}'" if name in prices else '')
            for name in sorted(unmeasured)
        ]
        return {problem: [] for problem in idle}
    return {problem: some if len(some) < len(scenarios) else [] for problem, some in found.items()}


def _measured(project: Project, spec: Spec) -> set[str]:
    """What ``units`` can name: the dimensions, and the entries as a tile's ``show`` names them."""
    sliced = bindings.sliced(project)
    named = [*spec.dimensions, *spec.parameters, *spec.variables, *spec.expressions]
    return {*named, *(f'dual.{name}' for name in spec.constraints), *([sliced] if sliced else [])}


def _weights(project: Project, spec: Spec) -> list[str]:
    """What keeps a parameter from saying how many each label of a dimension stands for."""
    problems = []
    for dim, by in project.settings.weights.items():
        one = spec.parameters.get(by)
        wrong = (
            f"the spec has no dimension '{dim}'" if dim not in spec.dimensions
            else f"the spec has no parameter '{by}'" if one is None
            else f"'{by}' has the dimensions {', '.join(one.dims) or 'none'}, and has to have {dim} alone"
            if one.dims != [dim]
            else f"'{by}' is {one.dtype}, and has to be a number" if one.dtype not in ('int', 'float')
            else f"'{by}' may leave a {dim} out, and each has to count for something" if one.missing == 'absent'
            else None
        )  # fmt: skip
        if wrong:
            problems.append(f'project.yaml: weights: {wrong}')
    return problems


def _figures(project: Project, views: dict[str, pl.Schema]) -> list[str]:
    """What keeps ``figures`` from being a view with a row per scenario, one that is reported already aside."""
    name = project.settings.figures
    if name is None:
        return []
    if name not in project.views:
        return [f'project.yaml: figures: views/{name}.sql does not exist']
    if name in views and 'scenario' not in views[name]:
        return [f"project.yaml: figures: views/{name}.sql returns no column 'scenario', so its rows belong to none"]
    return []
