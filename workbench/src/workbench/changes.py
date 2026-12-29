"""What has changed in the project folder since a commit, and which scenarios ask something else because of it."""

from __future__ import annotations

import difflib
import io
import subprocess
import tarfile
import tempfile
from pathlib import Path
from typing import Any

from workbench.project import Project, ProjectError
from workbench.runs import ask, every

#: The files that make a scenario's question. Any other one changes what is drawn, and no answer.
ASKING = ('project.yaml', 'model.yaml', 'data/', 'bindings/', 'patches/', 'scenarios/')
#: How many lines of one file's difference the page gets.
LINES = 400


def read(project: Project, runs: Path, since: str = 'HEAD') -> dict[str, Any] | None:
    """What has changed since a commit, saved files that git does not know yet included.

    Args:
        project: The project folder.
        runs: The folder of runs.
        since: ``HEAD``, or ``main`` for the commit where this branch left the
            repository's default branch.

    Returns:
        ``commit``, the one compared with; ``branch``, whether ``main`` would be
        another; ``files``, each with its ``path``, ``state`` and ``diff``; and
        ``scenarios``, each that asks another question now, with the run that
        would answer it ``before`` and ``now`` and whether each is there.
        ``None`` outside a git repository, or before its first commit.
    """
    root = project.root
    head = _git(root, 'rev-parse', '--short=12', 'HEAD')
    if head is None:
        return None
    left = _left(root)
    commit = left or head if since == 'main' else head
    files = _files(root, commit)
    asking = any(file['path'].startswith(ASKING) for file in files)
    return {
        'commit': commit.strip()[:12],
        'branch': left is not None,
        'files': files,
        'scenarios': _scenarios(project, runs, commit) if asking else [],
    }


def _git(root: Path, *command: str) -> str | None:
    """What git prints, or ``None`` where it fails."""
    done = subprocess.run(['git', *command], cwd=root, capture_output=True)
    return None if done.returncode else done.stdout.decode(errors='replace').strip('\n')


def _left(root: Path) -> str | None:
    """The commit where this branch left the default one, or ``None`` on that branch itself."""
    named = _git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
    for branch in [named, 'origin/main', 'origin/master', 'main', 'master']:
        if branch and (left := _git(root, 'merge-base', 'HEAD', branch)):
            return None if left == _git(root, 'rev-parse', 'HEAD') else left
    return None


def _files(root: Path, commit: str) -> list[dict[str, str]]:
    known = _git(root, 'diff', '--name-only', '--no-renames', '--relative', '-z', commit, '--', '.') or ''
    new = _git(root, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.') or ''
    found = []
    for path in sorted({name for name in (known + '\0' + new).split('\0') if name}):
        before, after = _git(root, 'show', f'{commit}:./{path}'), _text(root / path)
        lines = list(difflib.unified_diff((before or '').splitlines(), (after or '').splitlines(), lineterm='', n=2))[
            2:
        ]
        found.append({
            'path': path,
            'state': 'added' if before is None else 'removed' if after is None else 'changed',
            'diff': lines[:LINES],
            'left': max(0, len(lines) - LINES),
        })  # fmt: skip
    return found


def _text(file: Path) -> str | None:
    return file.read_bytes().decode(errors='replace').strip('\n') if file.is_file() else None


def _scenarios(project: Project, runs: Path, commit: str) -> list[dict[str, Any]]:
    """Every scenario whose question is another than it was at *commit*."""
    solved = {one.run for one in every(runs)}
    with tempfile.TemporaryDirectory(prefix='workbench-') as folder:
        old = _committed(project.root, commit, Path(folder))
        before = {name: _asked(old, name) for name in old.scenarios} if old else {}
    now = {name: _asked(project, name) for name in project.scenarios}
    return [
        {
            'scenario': name,
            'state': 'added' if name not in before else 'removed' if name not in now else 'changed',
            'before': _known(before.get(name), solved),
            'now': _known(now.get(name), solved),
        }
        for name in [*now, *(name for name in before if name not in now)]
        if before.get(name) != now.get(name)
    ]


def _committed(root: Path, commit: str, folder: Path) -> Project | None:
    """The project folder as it was at *commit*, or ``None`` where it was no project yet."""
    packed = subprocess.run(['git', 'archive', '--format=tar', commit, '.'], cwd=root, capture_output=True)
    if packed.returncode:
        return None
    with tarfile.open(fileobj=io.BytesIO(packed.stdout)) as tar:
        tar.extractall(folder, filter='data')
    try:
        old = Project(folder)
        return old if old.scenarios else None
    except ProjectError:
        return None


def _asked(project: Project, scenario: str) -> str | list[str]:
    """The run that would answer *scenario*, or the problems that keep it from being asked."""
    try:
        return ask(project, scenario).name
    except ProjectError as error:
        return error.problems


def _known(asked: str | list[str] | None, solved: set[str]) -> dict[str, Any] | None:
    if asked is None:
        return None
    return {'problems': asked} if isinstance(asked, list) else {'run': asked, 'solved': asked in solved}
