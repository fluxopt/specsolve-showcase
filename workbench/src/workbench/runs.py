"""Runs: a question, its answer as a specsolve archive, and who asked it.

    runs/<run>/        the archive, as specsolve writes it
    runs/<run>.json    the question's parts by digest, how it ended, and each scenario that asked it

A run is named by a digest of its question: the spec, every row of data, the
sweep and the solver. The same question asked again is therefore the same run,
and is read back rather than solved. A run is never changed once it is
written; only the list of who asked it grows.
"""

from __future__ import annotations

import difflib
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from collections.abc import Mapping
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import mathspec
import polars as pl
import specsolve as sps
from mathspec.spec import Spec
from specsolve.errors import SpecsolveError

from workbench import bindings
from workbench.memory import ASKING, Memory
from workbench.project import PARSING, Case, Project, ProjectError, Settings, Solver, Value

#: The run that answers a scenario, by the files that ask it.
_NAMES = Memory(500)


@dataclass(frozen=True)
class Asked:
    """One scenario that asked a run's question.

    Attributes:
        levers: Every lever, with the value it had.
        at: When it was last asked, UTC, as ISO 8601.
        commit: The project's commit, ending in ``+`` where files had changed
            since; ``None`` outside a git repository.
    """

    levers: dict[str, Value]
    at: str
    commit: str | None


@dataclass(frozen=True)
class Run:
    """One question and how it ended. The answer is the archive of the same name.

    Attributes:
        run: The digest that names it.
        status: ``optimal`` where every solve was, else how the first other one ended.
        conflict: For an infeasible run, the constraints and bounds that exclude each other.
        sources: A digest of each source's rows, by name.
        bindings: The text of each binding that made them, by name.
        asked: Who asked, by scenario label.
    """

    run: str
    status: str
    conflict: str | None
    sources: dict[str, str]
    bindings: dict[str, str]
    asked: dict[str, Asked] = field(default_factory=dict)


def run(project: Project, scenario: str, changes: Mapping[str, Value] | None = None, *, runs: Path) -> tuple[Run, bool]:
    """Answer a scenario: solve it into ``runs/``, or read back the run that answered it before.

    Args:
        project: The project folder.
        scenario: A file under ``scenarios/``, by name.
        changes: Levers set on top of the scenario's own.
        runs: The folder of runs, created where it is missing.

    Returns:
        The run, and whether it was solved now. A run without a solution is a
        run too: its ``status`` says how it ended.

    Raises:
        ProjectError: Every problem in the scenario, its spec or its bindings.
        SpecsolveError: Data the spec refuses, such as a missing row.
    """
    asking = ask(project, scenario, changes)
    known = {found.run: found for found in every(runs)}.get(asking.name)
    solved = known is None
    if known is None:
        status, conflict = _solve(asking, project.settings, runs)
        files = bindings.files(project)
        texts = {source: files[source].read_text() for source in asking.sources}
        known = Run(asking.name, status, conflict, asking.digests, texts)
    asked = Asked(dict(asking.case.levers), datetime.now(UTC).isoformat(timespec='milliseconds'), commit(project.root))
    known = Run(**{**vars(known), 'asked': {**known.asked, asking.case.label: asked}})
    _write(runs / f'{known.run}.json', json.dumps(asdict(known), indent=1))
    return known, solved


@dataclass(frozen=True)
class Question:
    """A case with its data: everything a solve needs, and the name of the run that answers it."""

    name: str
    case: Case
    sources: dict[str, pl.DataFrame]
    digests: dict[str, str]


def ask(project: Project, scenario: str, changes: Mapping[str, Value] | None = None) -> Question:
    """The question a scenario asks now, from the files as they are. Nothing is solved."""
    case = project.case(scenario, changes)
    sources = bindings.Bindings(project, case).resolve()
    digests = {name: digest(table, bindings.columns(case.spec)[name]) for name, table in sources.items()}
    return Question(
        question(case.spec, digests, project.settings.sweep, project.settings.solver), case, sources, digests
    )


def named(project: Project, scenario: str) -> str:
    """The run that would answer *scenario*, as `ask` names it, without its data and remembered.

    Raises:
        ProjectError: As `ask`.
    """

    def work() -> str | list[str]:
        try:
            return ask(project, scenario).name
        except ProjectError as error:
            return error.problems

    shared = tuple(part for part in ASKING if part != 'scenarios')
    about = (scenario, project.scenarios[scenario].model_dump_json())
    name = _NAMES.recall(project.root, shared, about, work)
    if isinstance(name, list):
        raise ProjectError(*name)
    return name


def state(runs: Path) -> tuple[tuple[str, int], ...]:
    """What tells ``runs/`` now from what it was before a run was added or asked again: each record, and when it was written."""
    return tuple(sorted((file.name, file.stat().st_mtime_ns) for file in runs.glob('*.json')))


def status(project: Project, runs: Path) -> list[dict[str, Any]]:
    """Every scenario, with the run that answered it last and whether that is still its question.

    ``state`` is ``current``; ``changed`` where a file or a table has changed
    the question since; ``unsolved`` where it never ran; or ``refused``, with
    the problems, where its question cannot be asked.
    """
    known, found = every(runs), []
    for scenario in project.scenarios:
        last = max(
            (one for one in known if scenario in one.asked), key=lambda one: one.asked[scenario].at, default=None
        )
        row = {'scenario': scenario, 'run': last and last.run, 'status': last and last.status}
        try:
            name = named(project, scenario)
            row['state'] = 'unsolved' if last is None else 'current' if name == last.run else 'changed'
        except ProjectError as error:
            row |= {'state': 'refused', 'problems': error.problems}
        found.append(row)
    return found


def digest(table: pl.DataFrame, needed: Mapping[str, str]) -> str:
    """A digest of the rows, the same for the same rows in the same order and types."""
    text = json.dumps([table.columns, dict(needed)]) + table.write_csv()
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def question(spec: Spec, digests: Mapping[str, str], sweep: Mapping[str, Any] | None, solver: Solver) -> str:
    """The digest a run is named by. How an archive is laid out is no part of it, so a new layout keeps the name."""
    asked = [spec.to_yaml(canonical=True), dict(digests), sweep, solver.model_dump()]
    return hashlib.sha256(json.dumps(asked, sort_keys=True).encode()).hexdigest()[:12]


def every(runs: Path) -> list[Run]:
    """Every run in the folder, the one asked last coming last."""
    found = []
    for file in runs.glob('*.json'):
        written = json.loads(file.read_text())
        written['asked'] = {label: Asked(**asked) for label, asked in written['asked'].items()}
        found.append(Run(**written))
    return sorted(found, key=lambda one: max(asked.at for asked in one.asked.values()))


def last(one: Run) -> Asked:
    """Who asked for *one* last."""
    return max(one.asked.values(), key=lambda asked: asked.at)


def find(runs: Path, named: str) -> Run:
    """The run a scenario label asked for last, or the run whose digest starts with *named*.

    Raises:
        ProjectError: No run, or more than one, by that name.
    """
    known = every(runs)
    if asked := [one for one in known if named in one.asked]:
        return max(asked, key=lambda one: one.asked[named].at)
    matching = [one for one in known if one.run.startswith(named)]
    if len(matching) != 1:
        raise ProjectError(f"{len(matching)} runs are named '{named}'. Name a scenario that has run, or a run")
    return matching[0]


def compare(runs: Path, one: str, other: str) -> dict[str, Any]:
    """What differs between two runs: the levers, the spec, the rows of each source, and the objectives.

    Args:
        runs: The folder of runs.
        one: A scenario label or a run, as :func:`find` takes it.
        other: The same, for the second run.

    Returns:
        ``levers`` as pairs by name, ``spec`` as the lines of a diff,
        ``sources`` as one table of differing rows by name, and ``objective``
        as one row per solve.
    """
    a, b = find(runs, one), find(runs, other)
    asked = [found.asked.get(named) or last(found) for found, named in ((a, one), (b, other))]
    levers = {name: tuple(one_.levers.get(name) for one_ in asked) for name in asked[0].levers | asked[1].levers}
    with PARSING:
        specs = [mathspec.to_spec(runs / found.run / 'spec.yaml') for found in (a, b)]
    texts = [spec.to_yaml(canonical=True).splitlines() for spec in specs]
    moved = [name for name in sorted(a.sources | b.sources) if a.sources.get(name) != b.sources.get(name)]
    return {
        'runs': (a.run, b.run),
        'levers': {name: pair for name, pair in levers.items() if pair[0] != pair[1]},
        'spec': list(difflib.unified_diff(*texts, one, other, lineterm='', n=1)),
        'sources': {name: _moved(runs, a, b, name) for name in moved},
        'objective': _side_by_side(
            _record(runs / a.run), _record(runs / b.run), ['objective', 'termination_condition']
        ),
    }


def _moved(runs: Path, a: Run, b: Run, name: str) -> pl.DataFrame | None:
    """The rows of source *name* that differ, or ``None`` where only one of the runs has it."""
    files = [runs / found.run / 'sources' / f'{name}.parquet' for found in (a, b)]
    if not all(file.is_file() for file in files):
        return None
    tables = [pl.read_parquet(file).drop('specsolve_run', strict=False) for file in files]
    if 'value' not in tables[0].columns:
        return pl.concat([tables[0].join(tables[1], on=tables[0].columns, how='anti'),
                          tables[1].join(tables[0], on=tables[0].columns, how='anti')])  # fmt: skip
    both = _side_by_side(*tables, ['value'])
    return both.filter(pl.col('value').ne_missing(pl.col('value_other')))


def _side_by_side(a: pl.DataFrame, b: pl.DataFrame, values: list[str]) -> pl.DataFrame:
    """*a* and *b* joined on every column but *values*, the second's values ending in ``_other``."""
    keys = [column for column in a.columns if column not in values]
    if not keys:
        return pl.concat([a, b.rename({value: f'{value}_other' for value in values})], how='horizontal')
    return a.join(b, on=keys, how='full', coalesce=True, suffix='_other').sort(keys)


def _record(archive: Path) -> pl.DataFrame:
    """How each solve in *archive* ended, one row per slice of a sweep."""
    with PARSING:
        answer = sps.scan_archive(archive)
    if not hasattr(answer, 'records'):
        return pl.DataFrame({'termination_condition': [answer.termination_condition], 'objective': [answer.objective]})
    return answer.records.select(answer.key_name, 'termination_condition', 'objective')


def _solve(asking: Question, settings: Settings, runs: Path) -> tuple[str, str | None]:
    """Solve into ``runs/<name>/`` and return how it ended, and what conflicts where it is infeasible.

    Solved in a folder beside it and renamed once whole, so a run that was
    interrupted leaves nothing a reader could take for an answer. The folder
    has the run's own name, because specsolve writes that name in every table.
    One already there has no ``<name>.json`` beside it, so it is the rest of a
    run that stopped in between, and is replaced. The folder beside it names
    this process, so that whoever kills the process can tell what to clear.
    """
    runs.mkdir(parents=True, exist_ok=True)
    spec, sources, sweep, solver = asking.case.spec, asking.sources, settings.sweep, settings.solver
    how = {'solver_name': solver.name, 'solver_options': solver.options or None}
    with tempfile.TemporaryDirectory(dir=runs, prefix=scratch_prefix(os.getpid())) as scratch:
        archive = Path(scratch) / asking.name
        try:
            if sweep:
                sps.solve_over(spec, sources, sweep, archive=archive, **how)
            else:
                sps.solve(spec, sources, archive=archive, **how)
        except SpecsolveError:
            # A sweep that carries stops at a slice without a solution, and archives how that slice ended.
            if not sweep or not any(archive.glob('answer/record/*.parquet')) or _ended(archive) == 'optimal':
                raise
        status = _ended(archive)
        conflict = _conflict(spec, sources, sweep, archive, how) if status == 'infeasible' else None
        shutil.rmtree(runs / asking.name, ignore_errors=True)
        archive.rename(runs / asking.name)
    return status, conflict


def scratch_prefix(pid: int) -> str:
    """How the folder that process *pid* solves in starts."""
    return f'.solving-{pid}-'


def _ended(archive: Path) -> str:
    """``optimal`` where every solve was, else how the first other one ended."""
    ended = _record(archive)['termination_condition'].to_list()
    return next((one for one in ended if one != 'optimal'), 'optimal')


def _conflict(
    spec: Spec, sources: dict[str, pl.DataFrame], sweep: dict[str, Any] | None, archive: Path, how: dict[str, Any]
) -> str:
    """The constraints and bounds that exclude each other, in the first slice that has no solution."""
    if sweep:
        solved = sps.scan_archive(archive)
        key = solved.records.filter(pl.col('termination_condition') == 'infeasible')[solved.key_name][0]
        model = sps.build_slice(spec, sources, sweep, key, sweep=solved)
    else:
        model = sps.build(spec, sources)
    model.solve(**how)
    where = f'{sweep["dim"]} {key}:\n' if sweep else ''
    try:
        return f'{where}{model.infeasible_subsystem()}'
    except SpecsolveError as error:
        return f'{where}{error}'


def commit(root: Path) -> str | None:
    """The commit the project folder is at, ending in ``+`` where a file in it has changed since."""
    head = subprocess.run(['git', 'rev-parse', '--short=12', 'HEAD'], cwd=root, capture_output=True, text=True)
    if head.returncode:
        return None
    changed = subprocess.run(['git', 'status', '--porcelain', '.'], cwd=root, capture_output=True, text=True)
    return head.stdout.strip() + ('+' if changed.stdout else '')


def _write(file: Path, text: str) -> None:
    """*text* at *file*, renamed into place so that a reader finds it whole or not at all."""
    part = file.with_name(f'.{file.name}.{os.getpid()}')
    part.write_text(text)
    part.replace(file)
