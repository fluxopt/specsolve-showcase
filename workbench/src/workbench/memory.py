"""What follows from the project's files alone, remembered by what is in them.

Resolving the bindings of every scenario takes a second and drawing a board
half of one, and the page asks for both on every visit. The files say all there
is to it, so the same files have the same answer, those of an earlier commit in
another folder included.
"""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import Any

#: The files and folders that make a scenario's question. Any other one changes what is drawn, and no answer.
ASKING = ('project.yaml', 'model.yaml', 'data', 'bindings', 'patches', 'scenarios')
#: And with those that say what is drawn.
DRAWING = (*ASKING, 'places', 'views', 'dashboards')


class _Answer:
    """What one question comes to, held while somebody works it out."""

    def __init__(self) -> None:
        self.working, self.known, self.found = threading.Lock(), False, None


class Memory:
    """Answers by the content of the files they follow from, each worked out once however many ask at the same time.

    Args:
        most: How many answers are kept, the oldest going first.
    """

    def __init__(self, most: int) -> None:
        self._most, self._answers, self._choosing = most, {}, threading.Lock()

    def recall(self, root: Path, parts: tuple[str, ...], about: Any, work: Callable[[], Any]) -> Any:
        """What *work* returns, or what it did for the same files.

        Args:
            root: The project folder.
            parts: The files and folders in it that the answer follows from.
            about: What else tells one answer from another.
            work: What finds the answer. It is remembered only where no file
                has changed meanwhile, so it is never the answer to other files.
        """
        now = contents(root, parts)
        with self._choosing:
            answer = self._answers.setdefault((now, about), _Answer())
            if len(self._answers) > self._most:
                del self._answers[next(iter(self._answers))]
        with answer.working:
            if answer.known:
                return answer.found
            found = work()
            if now == contents(root, parts):
                answer.found, answer.known = found, True
            return found


def contents(root: Path, parts: tuple[str, ...]) -> str:
    """A digest of the files at *parts* of a folder, their names included."""
    found = hashlib.sha256()
    for part in parts:
        for file in [root / part, *sorted((root / part).rglob('*'))]:
            if file.is_file() and file.suffix != '.pyc':
                now = file.stat()
                found.update(f'{file.relative_to(root)}\0{_digest(file, now.st_size, now.st_mtime_ns)}\0'.encode())
    return found.hexdigest()


@lru_cache(maxsize=10_000)
def _digest(file: Path, _size: int, _changed: int) -> str:
    """The digest of a file, read again once its size or its time says that it is another."""
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()
