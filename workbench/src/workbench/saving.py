"""What the page writes into the project folder: dashboards, scenarios and the model, as the files a person would write.

Nothing else in a project folder is ever written. A dashboard keeps its
comments and the layout of every tile that did not change, so that its
difference to the last commit is the change that was made. The model is the
text a person typed.
"""

from __future__ import annotations

import hashlib
import io
import os
import re
import threading
from datetime import date, datetime
from pathlib import Path
from typing import Any

import mathspec
from pydantic import BaseModel, ValidationError
from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq
from ruamel.yaml.scalarstring import LiteralScalarString

from workbench.project import Dashboard, Project, ProjectError, Scenario, Tile, parsed

#: Held from reading a file's digest to writing the file, so that of two changes at once the second is refused.
SAVING = threading.Lock()


class Placed(BaseModel):
    """A tile of a dashboard to save, and its place in the file before, or ``None`` for a new one."""

    was: int | None = None
    tile: Tile


class Board(BaseModel):
    """A dashboard to save.

    Attributes:
        digest: The file it was read from, by :func:`digest`; ``None`` for a new one.
        filters: Only for a new one. A file that is there keeps its own.
    """

    digest: str | None
    title: str
    description: str = ''
    filters: dict[str, str] = {}
    tiles: list[Placed]


class Text(BaseModel):
    """``model.yaml`` to save, and the file it was read from, by :func:`digest`."""

    digest: str | None
    text: str


def digest(project: Project, name: str) -> str | None:
    """What tells one text of the file *name* from another, or ``None`` where there is no such file."""
    file = project.root / name
    return hashlib.sha256(file.read_bytes()).hexdigest()[:16] if file.is_file() else None


def dashboard(project: Project, name: str, board: Board) -> None:
    """Write ``dashboards/<name>.yaml``.

    Raises:
        ProjectError: A name that is no file name, a file that has changed
            since it was read, or a dashboard the project would refuse.
    """
    file = _file(project, 'dashboards', name)
    if board.digest != digest(project, f'dashboards/{name}.yaml'):
        raise ProjectError(
            f'dashboards/{name}.yaml has changed since this page read it. Read it again, and repeat your change'
            if file.is_file() and board.digest else f'dashboards/{name}.yaml exists already. Choose another name'
            if file.is_file() else f'dashboards/{name}.yaml is not there any more'
        )  # fmt: skip
    yaml = _yaml()
    if file.is_file():
        written = yaml.load(file.read_text())
        before = written['tiles']
        _set(written, 'title', board.title)
        _set(written, 'description', board.description, after='title')
    else:
        written = CommentedMap(title=board.title)
        if board.description:
            written['description'] = board.description
        if board.filters:
            written['filters'] = _flow(board.filters)
        before = CommentedSeq()
    tiles = CommentedSeq()
    for at, placed in enumerate(board.tiles):
        kept = placed.was is not None and placed.was < len(before)
        tiles.append(_changed(before[placed.was], placed.tile) if kept else _new(placed.tile))
        if kept and placed.was in before.ca.items:
            tiles.ca.items[at] = before.ca.items[placed.was]
    written['tiles'] = tiles
    _write(file, yaml, written, Dashboard)


def scenario(project: Project, name: str, one: Scenario) -> None:
    """Write ``scenarios/<name>.yaml``, a new file.

    Raises:
        ProjectError: A name that is no file name or is taken, or a scenario the project would refuse.
    """
    file = _file(project, 'scenarios', name)
    if file.exists():
        raise ProjectError(f'scenarios/{name}.yaml exists already. Choose another name')
    written = CommentedMap()
    if one.description:
        written['description'] = one.description
    if one.levers:
        written['levers'] = _flow(one.levers)
    if one.patches:
        written['patches'] = _flow(one.patches)
    _write(file, _yaml(), written, Scenario)
    try:
        Project(project.root).case(name)
    except ProjectError:
        file.unlink()
        raise


def model(project: Project, typed: Text) -> None:
    """Write ``model.yaml`` as it was typed, once mathspec loads it.

    A binding, a patch or a dashboard that no longer fits does not keep it
    from being written, because a change may take more than one file.
    ``check`` names them.

    Raises:
        ProjectError: A file that has changed since it was read, or a text that mathspec refuses.
    """
    if typed.digest != digest(project, 'model.yaml'):
        raise ProjectError('model.yaml has changed since this page read it. Read it again, and repeat your change')
    text = typed.text.removesuffix('\n') + '\n'
    parsed('model.yaml', lambda: mathspec.to_spec(text))
    _put(project.root / 'model.yaml', text)


def _file(project: Project, folder: str, name: str) -> Path:
    if not re.fullmatch(r'\w[\w-]*', name):
        raise ProjectError(f"'{name}' cannot be the name of a file. Use letters, digits, - and _")
    return project.root / folder / f'{name}.yaml'


def _yaml() -> YAML:
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 10_000
    yaml.indent(mapping=2, sequence=4, offset=2)
    return yaml


def _write(file: Path, yaml: YAML, written: CommentedMap, model: type[BaseModel]) -> None:
    """*written* at *file*, once *model* accepts what the text says."""
    text = io.StringIO()
    yaml.dump(written, text)
    try:
        model.model_validate(YAML(typ='safe').load(text.getvalue()) or {})
    except ValidationError as error:
        raise ProjectError(
            *(f'{file.name}: {one["msg"].removeprefix("Value error, ")}' for one in error.errors())
        ) from error
    _put(file, text.getvalue())


def _put(file: Path, text: str) -> None:
    """*text* at *file*, renamed into place, so that nobody reads half of it."""
    file.parent.mkdir(exist_ok=True)
    part = file.with_name(f'.{file.name}.{os.getpid()}')
    part.write_text(text)
    part.replace(file)


def _set(node: CommentedMap, key: str, value: Any, after: str | None = None) -> None:
    """*key* as *value*, left alone where it says so already, and gone where it says nothing."""
    if value in (None, '', {}):
        node.pop(key, None)
    elif key not in node:
        node.insert(list(node).index(after) + 1 if after in node else len(node), key, value)
    elif _text(node[key]) != _text(value):
        node[key] = value


def _new(tile: Tile) -> CommentedMap:
    """A tile as a person writes one: a key a line, and what it holds or adds up on one."""
    return CommentedMap((key, _flow(one)) for key, one in _said(tile).items())


def _changed(node: CommentedMap, tile: Tile) -> CommentedMap:
    """*node* saying what *tile* does, with the keys that say so already as they were."""
    said, before = _said(tile), None
    for key in Tile.model_fields:
        if key in said or key in node:
            _set(node, key, _flow(said.get(key)), after=before)
        if key in node:
            before = key
    return node


def _said(tile: Tile) -> dict[str, Any]:
    """What a file has to say of *tile*: every key but those at their default."""
    said = tile.model_dump(exclude_defaults=True)
    return said | {key: _dated(said[key]) for key in ('at', 'range') if key in said}


def _dated(value: Any) -> Any:
    """*value* with each label that is a date or a time as one, which YAML writes without quotes."""
    if isinstance(value, dict):
        return {dim: _dated(one) for dim, one in value.items()}
    if isinstance(value, list):
        return [_dated(one) for one in value]
    if not isinstance(value, str) or not re.match(r'\d{4}-\d\d-\d\d', value):
        return value
    try:
        return date.fromisoformat(value) if len(value) == 10 else datetime.fromisoformat(value)
    except ValueError:
        return value


def _text(value: Any) -> Any:
    """*value* with each date as its text, which is the same label whether a file has it in quotes or not."""
    if isinstance(value, dict):
        return {key: _text(one) for key, one in value.items()}
    if isinstance(value, list):
        return [_text(one) for one in value]
    return value.isoformat() if isinstance(value, date) else value


def _flow(value: Any) -> Any:
    """*value*, a mapping or a list on one line, and a text of several lines on as many."""
    if isinstance(value, str) and '\n' in value:
        return LiteralScalarString(value)
    if isinstance(value, dict):
        node = CommentedMap((key, _flow(one)) for key, one in value.items())
    elif isinstance(value, list):
        node = CommentedSeq(value)
    else:
        return value
    node.fa.set_flow_style()
    return node
