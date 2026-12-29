"""Everything that can be wrong in a project folder, found without solving."""

from __future__ import annotations

import polars as pl

from workbench import bindings, dashboards, warehouse
from workbench.project import Project, ProjectError


def check(project: Project) -> dict[str, list[str]]:
    """Every problem, with the scenarios it is in where that is not all of them."""
    try:
        scenarios, unread, _ = list(project.scenarios), set(bindings.files(project)), project.dashboards
    except ProjectError as error:
        return {problem: [] for problem in error.problems}
    found: dict[str, list[str]] = {}
    for scenario in scenarios:
        try:
            case = project.case(scenario)
            bound = bindings.Bindings(project, case)
            unread -= bindings.columns(case.spec).keys()
            problems = bound.check()
            if not problems:
                problems, views, tables = warehouse.check(project, case, bound.schemas)
                problems += _figures(project, views) + dashboards.check(project, views, tables)
        except ProjectError as error:
            problems = error.problems
        for problem in problems:
            found.setdefault(problem, []).append(scenario)
    if not found:
        return {f"bindings/{name}: no scenario's spec declares '{name}'": [] for name in sorted(unread)}
    return {problem: some if len(some) < len(scenarios) else [] for problem, some in found.items()}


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
