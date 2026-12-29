import shutil
from collections.abc import Callable
from pathlib import Path

import pytest

from workbench import Project, run

PATHWAY = Path(__file__).parents[1] / 'projects' / 'pathway'

#: A project that is one solve rather than a sweep, over the types pathway has none of: a datetime, a relation, parquet.
DISPATCH = {
    'project.yaml': 'levers: {demand: {default: 1.0}}',
    'model.yaml': """
        dimensions:
          time: {dtype: datetime, ordered: true}
          unit: {dtype: str}
          site: {dtype: str}
        relations:
          located: {key: unit, values: site}
        parameters:
          cost: {dims: [unit]}
          size: {dims: [unit], dtype: int}
          load: {dims: [time]}
        variables:
          p: {dims: [time, unit], bounds: {lower: 0, upper: size}}
        constraints:
          balance: {dims: [time], expression: "sum(p, over=unit) == load"}
        objective: {sense: minimize, expression: sum(p * cost)}
        """,
    'data/units.csv': 'unit,site,cost,size\ncoal,north,20,50\ngas,south,45.5,80\n',
    'data/demand.csv': 'time,mw\n2030-01-01 01:00:00,90\n2030-01-01 00:00:00,40\n',
    'bindings/time.sql': 'select time from raw.demand order by time',
    'bindings/unit.sql': 'select unit from raw.units order by unit',
    'bindings/site.sql': 'select distinct site from raw.units order by site',
    'bindings/located.sql': 'select unit, site from raw.units',
    'bindings/cost.sql': 'select unit, cost as value from raw.units',
    'bindings/size.sql': 'select unit, size as value from raw.units',
    'bindings/load.sql': 'select time, mw * $demand as value from raw.demand',
    'scenarios/base.yaml': '',
    'scenarios/peak.yaml': 'levers: {demand: 1.4}',
    'scenarios/impossible.yaml': 'levers: {demand: 2}',
}


def write(root: Path, files: dict[str, str | None]) -> Project:
    """The project at *root* with *files* written over it, a file given as ``None`` being removed."""
    for name, text in files.items():
        file = root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        if text is None:
            file.unlink(missing_ok=True)
        else:
            file.write_text(text)
    return Project(root)


@pytest.fixture
def pathway(tmp_path: Path) -> Callable[[dict[str, str | None]], Project]:
    """A copy of the pathway project, with some of its files changed."""
    shutil.copytree(PATHWAY, tmp_path / 'pathway', ignore=shutil.ignore_patterns('runs'))
    return lambda files: write(tmp_path / 'pathway', files)


@pytest.fixture
def regions(tmp_path: Path) -> Callable[[dict[str, str | None]], Project]:
    """A copy of the year in ten regions, with some of its files changed."""
    shutil.copytree(PATHWAY.parent / 'regions', tmp_path / 'regions', ignore=shutil.ignore_patterns('runs'))
    return lambda files: write(tmp_path / 'regions', files)


@pytest.fixture
def dispatch(tmp_path: Path) -> Callable[[dict[str, str | None]], Project]:
    """The dispatch project, with some of its files changed."""
    return lambda files: write(tmp_path / 'dispatch', DISPATCH | files)


@pytest.fixture(scope='session')
def solved(tmp_path_factory: pytest.TempPathFactory) -> tuple[Project, Path]:
    """The pathway project as committed, with every scenario solved once for the whole session."""
    project, runs = Project(PATHWAY), tmp_path_factory.mktemp('runs')
    for scenario in project.scenarios:
        run(project, scenario, runs=runs)
    return project, runs
