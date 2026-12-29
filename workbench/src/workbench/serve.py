"""The page's server: what the command line does, over HTTP.

It holds nothing of its own but the queue, and what it has drawn for as long as
the files behind it are the same. So an edited file shows at once, and a run that
was solved on the command line is there too. It writes dashboards and new
scenarios into the project, as `saving` does, and nothing else.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Annotated, Any, Literal

import mathspec
import polars as pl
import polars.selectors as cs
from fastapi import FastAPI, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from specsolve.errors import SpecsolveError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from workbench import changes, dashboards, effects, entries, places, runs, saving, sql
from workbench.check import check
from workbench.jobs import Job, Queue
from workbench.memory import DRAWING, Memory
from workbench.project import Project, ProjectError, Scenario, Tile, Value
from workbench.warehouse import SECONDS, Warehouse

#: Where the built page is, in a checkout and in an installed package alike.
PAGE = Path(__file__).parent / 'page'
#: How many rows a table on the page gets. The command line returns them all.
ROWS = 1_000


class Ask(BaseModel):
    """A scenario to solve, with levers on top of its own."""

    scenario: str
    levers: dict[str, Value] = {}


class Draw(BaseModel):
    """A tile on its own.

    Attributes:
        cases: The runs that ``scenario`` tells apart, by the name each goes by
            on the chart. By default every scenario, with its last run.
    """

    tile: Tile
    cases: dict[str, str] | None = None


class Select(BaseModel):
    """One SELECT, or the name of a view, and the tile it is drawn as, if any."""

    sql: str
    tile: Tile | None = None


def create_app(root: Path, folder: Path, hosts: list[str] | None = None) -> FastAPI:
    """The app over one project folder.

    Args:
        root: The project folder.
        folder: The folder of runs.
        hosts: The names a browser may reach it by; any by default. Naming
            them keeps a web page elsewhere from reaching a server on this
            machine under a name of its own.
    """
    queue, checks, drawings = Queue(root, folder), Memory(10), Memory(200)

    def remembered(about: Any, work: Callable[[], Any]) -> Any:
        """What *work* draws of the project and its runs, drawn again only once one of them has changed."""
        return drawings.recall(root, DRAWING, (runs.state(folder), about), work)

    @asynccontextmanager
    async def life(_: FastAPI) -> AsyncIterator[None]:
        yield
        queue.close()

    app = FastAPI(title='workbench', lifespan=life)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts or ['*'])

    @app.exception_handler(ProjectError)
    @app.exception_handler(SpecsolveError)
    def refused(_: Request, error: Exception) -> JSONResponse:
        problems = error.problems if isinstance(error, ProjectError) else [str(error)]
        return JSONResponse({'problems': problems}, status_code=422)

    @app.get('/api/project')
    def project() -> dict[str, Any]:
        found = Project(root)
        return {
            'name': found.root.name,
            'levers': {name: lever.model_dump() for name, lever in found.settings.levers.items()},
            'scenarios': {name: scenario.model_dump() for name, scenario in found.scenarios.items()},
            'views': list(found.views),
            'dashboards': {name: one.title for name, one in found.dashboards.items()},
            'colors': found.settings.colors,
        }

    @app.get('/api/check')
    def checked() -> list[dict[str, Any]]:
        found = Project(root)
        problems = checks.recall(root, DRAWING, None, lambda: check(found))
        return [{'problem': problem, 'scenarios': some} for problem, some in problems.items()]

    @app.get('/api/status')
    def status() -> list[dict[str, Any]]:
        return runs.status(Project(root), folder)

    @app.get('/api/runs')
    def every_run() -> list[dict[str, Any]]:
        return [
            {'run': one.run, 'status': one.status, 'conflict': one.conflict, 'asked': asdict(one)['asked']}
            for one in reversed(runs.every(folder))
        ]

    @app.get('/api/jobs')
    def jobs() -> list[Job]:
        return queue.jobs[::-1]

    @app.post('/api/jobs', status_code=202)
    def submit(asked: Ask) -> Job:
        return queue.submit(asked.scenario, asked.levers)

    @app.delete('/api/jobs/{job}', status_code=204)
    def cancel(job: int) -> None:
        queue.cancel(job)

    @app.get('/api/dashboards/{name}')
    def dashboard(name: str, request: Request) -> dict[str, Any]:
        asked = request.query_params.multi_items()
        chosen = defaultdict(list)
        for column, label in asked:
            chosen[column].append(label)

        def work() -> dict[str, Any]:
            found = dashboards.read(Project(root), name, chosen, runs=folder)
            return found | {
                'tiles': [_drawn(tile) for tile in found['tiles']],
                'digest': saving.digest(Project(root), f'dashboards/{name}.yaml'),
            }

        return remembered(('dashboard', name, *asked), work)

    @app.put('/api/dashboards/{name}')
    def save_dashboard(name: str, board: saving.Board) -> dict[str, Any]:
        project = Project(root)
        with saving.SAVING:
            saving.dashboard(project, name, board)
            return {'digest': saving.digest(project, f'dashboards/{name}.yaml')}

    @app.put('/api/scenarios/{name}', status_code=204)
    def save_scenario(name: str, scenario: Scenario) -> None:
        with saving.SAVING:
            saving.scenario(Project(root), name, scenario)

    @app.post('/api/tile')
    def tile(asked: Draw) -> dict[str, Any]:
        def work() -> dict[str, Any]:
            cases = asked.cases and {name: runs.find(folder, run) for name, run in asked.cases.items()}
            return _drawn(dashboards.draw(Warehouse(Project(root), folder, cases), asked.tile))

        return remembered(('tile', asked.model_dump_json()), work)

    @app.get('/api/entries')
    def model_entries() -> dict[str, Any]:
        return remembered('entries', lambda: entries.read(Project(root), folder))

    @app.get('/api/figures')
    def figures() -> dict[str, Any] | None:
        def work() -> dict[str, Any] | None:
            found = Project(root)
            rows = effects.figures(Warehouse(found, folder))
            view = found.settings.figures
            note = sql.note(found.views[view]) if view else 'The objective of each scenario.'
            return None if rows is None else table(rows) | {'note': note}

        return remembered('figures', work)

    @app.post('/api/query')
    def query(asked: Select) -> dict[str, Any]:
        warehouse, tile = Warehouse(Project(root), folder), asked.tile
        most = dashboards.ROWS if tile else ROWS
        found = warehouse.query(asked.sql, limit=most + 1, seconds=SECONDS)
        problem, placed = dashboards.problem(tile, found) if tile else None, {}
        if tile and tile.mark == 'map' and not problem:
            try:
                placed = {'places': places.read(warehouse.project, tile.x)}
            except ProjectError as error:
                problem = str(error)
        labels = dashboards.labels(warehouse, tile, found) if tile and not problem else {}
        shown = found.head(ROWS if problem else most)
        return table(shown) | {'more': found.height > shown.height, 'problem': problem, 'labels': labels} | placed

    @app.get('/api/compare')
    def compare(one: str, other: str) -> dict[str, Any]:
        return remembered(('compare', one, other), lambda: _compared(Project(root), folder, one, other))

    @app.get('/api/differences')
    def differences(case: Annotated[list[str] | None, Query()] = None) -> dict[str, Any]:
        def work() -> dict[str, Any]:
            warehouse = Warehouse(Project(root), folder)
            cases = effects.answered(warehouse, case)
            found = {of: effects.moved(warehouse, cases, of) for of in effects.OF}
            others = {name: {of: moves[name] for of, moves in found.items()} for name in cases[1:]}
            return {'first': cases[0] if cases else None, 'others': others}

        return remembered(('differences', *(case or [])), work)

    @app.get('/api/changes')
    def changed(since: Literal['HEAD', 'main'] = 'HEAD') -> dict[str, Any] | None:
        return changes.read(Project(root), folder, since)

    @app.get('/api/model')
    def model_file() -> dict[str, str | None]:
        """``model.yaml`` as it stands. The digest is taken first, so a change in between is not saved over."""
        file = Project(root).root / 'model.yaml'
        return {'digest': saving.digest(Project(root), file.name), 'text': file.read_text() if file.is_file() else ''}

    @app.put('/api/model')
    def save_model(typed: saving.Text) -> dict[str, Any]:
        project = Project(root)
        with saving.SAVING:
            saving.model(project, typed)
            return {'digest': saving.digest(project, 'model.yaml')}

    @app.get('/api/model/{scenario}')
    def model(scenario: str) -> dict[str, Any]:
        spec = Project(root).case(scenario).spec
        return {'markdown': mathspec.to_markdown(spec), 'yaml': spec.to_yaml(canonical=True)}

    if (PAGE / 'index.html').is_file():
        app.mount('/', StaticFiles(directory=PAGE, html=True))
    else:

        @app.get('/', response_class=HTMLResponse, include_in_schema=False)
        def unbuilt() -> str:
            return '<p>The page is not built. Run <code>npm ci && npm run build</code> in workbench/page.'

    return app


def _compared(project: Project, folder: Path, one: str, other: str) -> dict[str, Any]:
    found = runs.compare(folder, one, other)
    sources = {
        name: None if rows is None else table(rows.head(ROWS)) | {'height': rows.height}
        for name, rows in found['sources'].items()
    }
    effect = effects.read(project, folder, one, other)
    figures = effect['figures']
    return found | effect | {
        'sources': sources,
        'objective': table(found['objective']),
        'figures': None if figures is None else table(figures),
    }  # fmt: skip


def _drawn(tile: dict[str, Any]) -> dict[str, Any]:
    return tile | table(tile['rows']) if 'rows' in tile else tile


def table(rows: pl.DataFrame) -> dict[str, Any]:
    """*rows* as JSON has it: the kind of each column, and one object per row. JSON has no decimals, only floats."""
    rows = rows.with_columns(cs.decimal().cast(pl.Float64))
    kinds = {name: _kind(dtype) for name, dtype in rows.schema.items()}
    return {'columns': kinds, 'rows': [{name: _plain(cell) for name, cell in row.items()} for row in rows.to_dicts()]}


def _kind(dtype: pl.DataType) -> str:
    return 'number' if dtype.is_numeric() else 'time' if dtype.is_temporal() else 'text'


def _plain(cell: Any) -> Any:
    """*cell*, with a number JSON has no word for, such as a cap of infinity, as text, and no minus on a zero."""
    if not isinstance(cell, float):
        return cell
    return cell + 0.0 if math.isfinite(cell) else str(cell)
