"""A project folder: the spec, the data, the bindings between them, and the scenarios.

    project.yaml       the levers, the sweep and the solver
    model.yaml         the spec, in mathspec's language
    patches/*.yaml     changes to the spec, laid over it by the scenarios that name them
    data/*             raw tables, csv or parquet
    bindings/*         one query per name the spec declares, .sql or .py
    places/*.sql       where the labels of a dimension are, for a map
    scenarios/*.yaml   levers and patches, by name
    views/*.sql        queries over the runs
    dashboards/*.yaml  views as tables and charts

Everything here is a text file or a table, so the folder is what a team versions.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date
from functools import cached_property
from pathlib import Path
from typing import Annotated, Any, Literal, Self

import mathspec
import yaml
from mathspec.errors import MathSpecError
from mathspec.spec import Spec
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    ValidationError,
    model_validator,
)

#: Held while mathspec parses. Its parser settles how it calls each of its own functions the first time it
#: does, and two threads that get there at once each spoil it for the other.
PARSING = threading.Lock()

type Value = StrictBool | StrictInt | StrictFloat | StrictStr
#: A label of a dimension. YAML reads one such as 2030-06-01 as a date, and here it is the text again.
type Label = Annotated[Value, BeforeValidator(lambda one: one.isoformat() if isinstance(one, date) else one)]
#: A step of time that hours, or anything finer than the step, are put together to.
type Period = Literal['hour', 'day', 'week', 'month', 'quarter', 'year']
#: What a label may be drawn in, in the order a chart hands them out.
type Color = Literal['blue', 'orange', 'teal', 'yellow', 'pink', 'green', 'purple', 'red']


class ProjectError(Exception):
    """What is wrong in a project folder, one problem per line.

    Attributes:
        problems: Each problem, starting with the file it is in.
    """

    def __init__(self, *problems: str) -> None:
        super().__init__('\n'.join(problems))
        self.problems = list(problems)


def parsed(named: str, read: Callable[[], Spec]) -> Spec:
    """What mathspec has *read*, one spec at a time.

    Raises:
        ProjectError: What it refuses, as a problem of *named*.
    """
    try:
        with PARSING:
            return read()
    except yaml.YAMLError as error:
        raise ProjectError(f'{named}: this is not YAML: {error}') from error
    except (MathSpecError, FileNotFoundError) as error:
        raise ProjectError(f'{named}: {error}') from error


class _File(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)


class Lever(_File):
    """A value the bindings read as ``$name``, and a scenario may set, to one of ``choices`` where it lists any."""

    default: Value
    choices: list[Value] = []
    description: str = ''

    @model_validator(mode='after')
    def _chosen(self) -> Self:
        if self.choices and self.default not in self.choices:
            raise ValueError(f'the default {self.default!r} is none of the choices {self.choices}')
        return self


class Solver(_File):
    """Which solver runs, and the options it gets."""

    name: str = 'highs'
    options: dict[str, Any] = {}


class Scenario(_File):
    """What one scenario changes: levers it sets, and patches it lays over the spec, in order."""

    description: str = ''
    levers: dict[str, Value] = {}
    patches: list[str] = []


class Settings(_File):
    """``project.yaml``.

    ``sweep`` is a specsolve axis as plain data; without one, a run is a single
    solve. ``reference`` names the scenario that the others are held against,
    which comes first everywhere; without one, it is the first by name.
    ``figures`` names a view with one row per scenario, the numbers the page
    puts beside each; without one, they are the objective. ``colors`` gives labels of a dimension a colour of
    their own, as ``{generator: {wind: blue}}``. ``weights`` names the parameter
    that says how many each label of a dimension stands for, as ``{day: weight}``
    for typical days, and what is added up over it counts each that often.

    ``units`` gives an entry the unit it is in, named as a tile's ``show`` names
    it, and a dimension the unit that one of its labels counts, as
    ``{p: MW, hour: h}``. It is text that nothing converts, and ``1`` for a count.
    Of MW added up over hours it says MWh.
    """

    levers: dict[str, Lever] = {}
    sweep: dict[str, Any] | None = None
    solver: Solver = Field(default_factory=Solver)
    reference: str | None = None
    figures: str | None = None
    colors: dict[str, dict[str, Color]] = {}
    weights: dict[str, str] = {}
    units: dict[str, Annotated[str, Field(coerce_numbers_to_str=True)]] = {}

    def unit(self, table: str) -> str | None:
        """The unit of an entry by its *table*, as ``primal.p``."""
        return self.units.get(table if table.startswith('dual.') else table.partition('.')[2])


Finite = Annotated[StrictFloat, Field(allow_inf_nan=False)]


class Place(_File):
    """Where a tile is on its board, which is 12 columns wide.

    A tile left out of it stands beside the one before it where there is room,
    and is as high as what is in it. How far down it is follows from the tiles
    before it: every tile goes up as far as it can.

    Attributes:
        left: How many columns are left of it.
        width: How many columns it takes.
        height: How many rows it takes.
    """

    left: Annotated[StrictInt, Field(ge=0, lt=12)] | None = None
    width: Annotated[StrictInt, Field(ge=1, le=12)] | None = None
    height: Annotated[StrictInt, Field(ge=1, le=300)] | None = None

    @model_validator(mode='after')
    def _fits(self) -> Self:
        if (self.left or 0) + (self.width or 0) > 12:
            raise ValueError(
                f'{self.left} columns on the left and {self.width} of its own are more than the 12 there are'
            )
        return self


class Tile(_File):
    """One view, or one entry of the spec, as a table or a chart, a summary of what tells the scenarios apart, or a text.

    A chart names columns. ``bar`` stacks what ``color`` tells apart and lies on
    its side where ``y`` is text, ``grouped`` puts it side by side, and
    ``cells`` gives each x and y a colour by the number in ``color``. ``facet``
    repeats the chart per label.

    With ``view``, the columns are the view's. With ``show``, an entry such as
    ``p`` or ``dual.balance``, they are its dimensions and ``scenario``, and its
    value is the number drawn, which the tile does not name. Every dimension is
    then on a channel, held at a label by ``at``, or put together by ``over``.
    ``at`` with a list keeps those labels, and ``range`` all from the first to
    the last it names. ``every`` cuts a long scale on a channel into steps, as
    ``{snapshot: day}`` or ``{hour: 24}``, and draws the average of each, or
    what ``over`` says of it.

    ``map`` has a circle at the place of each ``x``, which ``places/<x>.sql``
    says. ``color`` makes it a pie, so the numbers of a circle add up.

    With ``summary``, it is one the page knows how to make: ``figures``, the key
    figures of every scenario side by side, or ``differences``, what each of the
    others sets and does otherwise than the first.

    A channel may name a part of a time, as ``snapshot.hour``, and also
    ``weekday`` and ``month``. Its labels are then put together by it, all the
    hours at six for one, or those of one step where ``every`` cuts the time on
    another channel. That is an average too, or what ``over`` says of the time.

    ``duration`` makes the line a duration curve: the numbers of the dimensions
    it lists, sorted from the highest, over how long each lasts, which is the
    weight of its label.

    ``axis`` sets the first and the last number of the axis, or of the colours
    of ``cells``, with null for an end that the rows decide. ``order: size``
    puts the names of bars and of cells from the largest to the smallest.

    With ``text``, it is what somebody wrote, in Markdown, and needs no title.
    ``place`` says where a tile of any kind is, and how large.
    """

    title: str = ''
    text: Annotated[str, Field(min_length=1)] | None = None
    summary: Literal['figures', 'differences'] | None = None
    view: str | None = None
    show: str | None = None
    mark: Literal['table', 'bar', 'grouped', 'line', 'area', 'cells', 'map'] = 'table'
    x: str | None = None
    y: str | None = None
    color: str | None = None
    facet: str | None = None
    at: dict[str, Label | Annotated[list[Label], Field(min_length=1)]] = {}
    range: dict[str, Annotated[list[Label], Field(min_length=2, max_length=2)]] = {}
    every: dict[str, Period | Annotated[StrictInt, Field(gt=1)]] = {}
    over: dict[str, Literal['sum', 'mean', 'max', 'min']] = {}
    duration: Annotated[list[str], Field(min_length=1)] | None = None
    axis: Annotated[list[StrictInt | Finite | None], Field(min_length=2, max_length=2)] | None = None
    order: Literal['size'] | None = None
    unit: str = ''
    description: str = ''
    place: Place = Field(default_factory=Place)

    def _lasting(self) -> None:
        """Refuse a duration curve that is no line, that says what x is, or that sorts what is somewhere else."""
        if self.duration is None:
            return
        if self.mark != 'line':
            raise ValueError(f"'duration' is drawn as a line, so 'mark' is 'line' and not '{self.mark}'")
        if self.x is not None:
            raise ValueError('how long a number lasts is drawn as x, so leave x out')
        if 'scenario' in self.duration:
            raise ValueError('scenarios are alternatives, so none lasts longer than another')
        if 'scenario' in self.over:
            raise ValueError(
                "a duration curve is of one scenario. Name 'scenario' as color or facet, or hold it with 'at'"
            )
        if twice := {self.color, self.facet, *self.over, *self.parts.values()} & set(self.duration):
            raise ValueError(f"'{min(twice)}' is sorted along 'duration', so it is on no channel and not in 'over'")

    @model_validator(mode='after')
    def _reaching(self) -> Self:
        if self.axis is None:
            return self
        if self.mark in ('table', 'map'):
            raise ValueError(f"a {self.mark} has no 'axis'")
        low, high = self.axis
        if low is not None and high is not None and low >= high:
            raise ValueError(f'axis: {low} is not below {high}')
        cut = low if low is not None and low > 0 else high if high is not None and high < 0 else None
        if cut is not None and self.mark not in ('line', 'cells'):
            raise ValueError(f"axis: a bar and an area start at 0, so '{cut}' cuts them off. Draw a line instead")
        return self

    @property
    def parts(self) -> dict[str, str]:
        """The time that each channel of an entry is of, where it names a part of one, as ``snapshot.hour``."""
        named = [self.x, self.y, self.color, self.facet] if self.show else []
        return {column: column.partition('.')[0] for column in named if column and '.' in column}

    @property
    def drawn(self) -> Self:
        """The tile with every channel named: an entry's value is the height of a chart, or the colour of its cells."""
        if self.show is None or self.mark == 'table':
            return self
        return self.model_copy(update={self._implied: 'value'} | ({'x': 'duration'} if self.duration else {}))

    @property
    def _implied(self) -> str:
        return 'color' if self.mark == 'cells' else 'y'

    @model_validator(mode='after')
    def _named(self) -> Self:
        if [self.text, self.summary, self.view, self.show].count(None) != 3:
            raise ValueError(
                "a tile names a view, an entry of the spec as 'show', a 'summary' or a 'text', and one of them alone"
            )
        if not self.title and self.text is None:
            raise ValueError('a tile has a title, unless it is a text')
        if made := next((kind for kind in ('summary', 'text') if getattr(self, kind) is not None), None):
            more = self.model_dump(exclude_defaults=True).keys() - {'title', 'description', 'place', made}
            if more:
                raise ValueError(f"a {made} is laid out by the page, so leave '{min(more)}' out")
        if self.order and self.mark not in ('bar', 'grouped', 'cells'):
            raise ValueError(f"a {self.mark} has no 'order': only bars and cells can stand by their size")
        if self.show is None and (self.at or self.over or self.range or self.every or self.duration):
            raise ValueError("'at', 'range', 'every', 'over' and 'duration' go with 'show'. Narrow a view in its query")
        if self.show is not None and getattr(self, self._implied) is not None:
            raise ValueError(f"the value of '{self.show}' is drawn as {self._implied}, so leave {self._implied} out")
        self._lasting()
        needed = {'table': [], 'cells': ['x', 'y', 'color']}.get(self.mark, ['x', 'y'])
        if missing := [channel for channel in needed if getattr(self.drawn, channel) is None]:
            raise ValueError(f"a tile with mark '{self.mark}' names a column as {' and '.join(missing)}")
        channels = {self.x, self.y, self.color, self.facet}
        if twice := (self.over.keys() & channels) - self.every.keys():
            raise ValueError(
                f"'{min(twice)}' is on a channel, so 'over' cannot put it together, unless 'every' cuts it into steps"
            )
        if whole := (set(self.parts.values()) & channels) - self.every.keys():
            raise ValueError(
                f"'{min(whole)}' is on a channel beside a part of it, "
                f"so cut it into steps with 'every', as {{{min(whole)}: day}}"
            )
        if off := self.every.keys() - channels:
            raise ValueError(f"'every' cuts '{min(off)}' into steps to draw, so name it as x, y, color or facet")
        if self.mark == 'map' and self.color == 'scenario':
            raise ValueError(
                'a pie has the parts of a whole, and scenarios are alternatives. Give each a map of its own with facet'
            )
        if self.over.get('scenario') == 'sum':
            raise ValueError('scenarios are alternatives, so they do not add up')
        if both := self.range.keys() & self.at.keys():
            raise ValueError(f"'at' and 'range' both say which labels of '{min(both)}' to keep. Name one of them")
        return self


class Dashboard(_File):
    """Tiles on one page, and the columns a reader narrows them by, to ``one`` label or to ``many``."""

    title: str
    description: str = ''
    filters: dict[str, Literal['one', 'many']] = {}
    tiles: list[Tile] = Field(min_length=1)


#: The page to start on where a project has not written ``dashboards/overview.yaml``.
OVERVIEW = Dashboard(
    title='Overview',
    description='What each case comes to, and what makes it differ from the first.',
    filters={'scenario': 'many'},
    tiles=[
        Tile(title='Key figures', summary='figures'),
        Tile(title='What makes the difference', summary='differences'),
    ],
)


@dataclass(frozen=True)
class Case:
    """A scenario with every lever settled: what a run answers.

    Attributes:
        label: The scenario's name, then each lever set on top of it, as ``base solar_cost=0.7``.
        spec: The spec with the scenario's patches laid over it.
        levers: Every lever the project declares, with the value this case gives it.
    """

    label: str
    spec: Spec
    levers: Mapping[str, Value]


class Project:
    """A project folder, read when it is asked."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root).resolve()
        if not (self.root / 'project.yaml').is_file():
            raise ProjectError(f'{self.root} has no project.yaml, so it is not a project folder')

    @cached_property
    def settings(self) -> Settings:
        return self._read(self.root / 'project.yaml', Settings)

    @cached_property
    def scenarios(self) -> dict[str, Scenario]:
        files = sorted((self.root / 'scenarios').glob('*.yaml'))
        if not files:
            raise ProjectError('scenarios/ has no scenario. Write scenarios/base.yaml; it may be empty')
        found = {file.stem: self._read(file, Scenario) for file in files}
        return {name: found[name] for name in sorted(found, key=lambda name: name != self.settings.reference)}

    @cached_property
    def views(self) -> dict[str, str]:
        """The queries under ``views/``, by name."""
        return {file.stem: file.read_text() for file in sorted((self.root / 'views').glob('*.sql'))}

    @cached_property
    def dashboards(self) -> dict[str, Dashboard]:
        """The files under ``dashboards/``, by name, the ``overview`` first. A project that has written none has one."""
        files = sorted((self.root / 'dashboards').glob('*.yaml'))
        return {'overview': OVERVIEW} | {file.stem: self._read(file, Dashboard) for file in files}

    def case(self, scenario: str, changes: Mapping[str, Value] | None = None) -> Case:
        """The scenario, with *changes* to its levers on top.

        Raises:
            ProjectError: A scenario or a lever the project does not declare, a
                value of another type than the lever's default, or a spec that
                does not load.
        """
        if scenario not in self.scenarios:
            raise ProjectError(
                f'scenarios/{scenario}.yaml does not exist. The scenarios are: {", ".join(self.scenarios)}'
            )
        chosen, changes = self.scenarios[scenario], changes or {}
        levers = {name: lever.default for name, lever in self.settings.levers.items()}
        for name, value in [*chosen.levers.items(), *changes.items()]:
            levers[name] = self._settled(name, value, f'scenarios/{scenario}.yaml')
        label = ' '.join([scenario, *(f'{name}={levers[name]}' for name in sorted(changes))])
        return Case(label, self._spec(chosen.patches), levers)

    def _settled(self, name: str, value: Value, where: str) -> Value:
        """*value* in the type of the lever's default, a whole number passing for a float."""
        if name not in self.settings.levers:
            declared = ', '.join(self.settings.levers) or 'none'
            raise ProjectError(f"{where}: project.yaml declares no lever '{name}'. The levers are: {declared}")
        lever = self.settings.levers[name]
        if isinstance(lever.default, float) and type(value) is int:
            value = float(value)
        if type(value) is not type(lever.default):
            raise ProjectError(
                f"{where}: lever '{name}' is {value!r}, and its default in project.yaml is {lever.default!r}. "
                f'Write a {type(lever.default).__name__}'
            )
        if lever.choices and value not in lever.choices:
            choices = ', '.join(map(str, lever.choices))
            raise ProjectError(f"{where}: lever '{name}' is {value!r}. project.yaml lets it be: {choices}")
        return value

    def _spec(self, patches: list[str]) -> Spec:
        files = [self.root / 'patches' / f'{name}.yaml' for name in patches]
        if missing := [file.name for file in files if not file.is_file()]:
            raise ProjectError(f'patches/{missing[0]} does not exist, and a scenario names it')
        named = ' with '.join(['model.yaml', *(f'patches/{file.name}' for file in files)])
        return parsed(named, lambda: mathspec.override(self.root / 'model.yaml', files))

    def _read[F: _File](self, file: Path, model: type[F]) -> F:
        where = file.relative_to(self.root)
        try:
            return model.model_validate(yaml.safe_load(file.read_text()) or {})
        except yaml.YAMLError as error:
            raise ProjectError(f'{where} is not YAML: {error}') from error
        except ValidationError as error:
            at = {
                '.'.join(str(part) for part in e['loc'][:4]): e['msg'].removeprefix('Value error, ')
                for e in error.errors()
            }
            raise ProjectError(*(f'{where}: {key}: {message}' for key, message in at.items())) from error
