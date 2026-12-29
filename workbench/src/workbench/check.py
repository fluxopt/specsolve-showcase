"""Everything that can be wrong in a project folder, found without solving."""

from __future__ import annotations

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
                problems, views = warehouse.check(project, case, bound.schemas)
                problems += dashboards.check(project, views)
        except ProjectError as error:
            problems = error.problems
        for problem in problems:
            found.setdefault(problem, []).append(scenario)
    if not found:
        return {f"bindings/{name}: no scenario's spec declares '{name}'": [] for name in sorted(unread)}
    return {problem: some if len(some) < len(scenarios) else [] for problem, some in found.items()}
