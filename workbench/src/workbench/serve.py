"""The page's server: what the command line does, over HTTP.

It holds nothing of its own but the queue. The project folder is read on every
request, so an edited file shows at once, and runs are read from ``runs/``, so
one solved on the command line is there too. It never writes to the project.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Any

import mathspec
import polars as pl
import polars.selectors as cs
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from specsolve.errors import SpecsolveError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from workbench import bindings, dashboards, runs
from workbench.check import check
from workbench.jobs import Job, Queue
from workbench.project import Project, ProjectError, Tile, Value
from workbench.warehouse import Warehouse

#: Where the built page is, in a checkout and in an installed package alike.
PAGE = Path(__file__).parent / 'page'
#: How many rows a table on the page gets. The command line returns them all.
ROWS = 1_000
#: How long a query typed into the page may take.
SECONDS = 30


class Ask(BaseModel):
    """A scenario to solve, with levers on top of its own."""

    scenario: str
    levers: dict[str, Value] = {}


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
    queue = Queue(root, folder)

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
        }

    @app.get('/api/check')
    def checked() -> list[dict[str, Any]]:
        return [{'problem': problem, 'scenarios': some} for problem, some in check(Project(root)).items()]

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
        chosen = defaultdict(list)
        for column, label in request.query_params.multi_items():
            chosen[column].append(label)
        found = dashboards.read(Project(root), name, chosen, runs=folder)
        for tile in found['tiles']:
            if 'rows' in tile:
                tile |= table(tile['rows'])
        return found

    @app.post('/api/query')
    def query(asked: Select) -> dict[str, Any]:
        warehouse, tile = Warehouse(Project(root), folder), asked.tile
        most = dashboards.ROWS if tile else ROWS
        found = warehouse.query(asked.sql, limit=most + 1, seconds=SECONDS)
        problem = dashboards.problem(tile, found) if tile else None
        labels = dashboards.labels(warehouse, tile, found) if tile and not problem else {}
        shown = found.head(ROWS if problem else most)
        return table(shown) | {'more': found.height > shown.height, 'problem': problem, 'labels': labels}

    @app.get('/api/compare')
    def compare(one: str, other: str) -> dict[str, Any]:
        found = runs.compare(folder, one, other)
        moved = {
            name: None if rows is None else table(rows.head(ROWS)) | {'height': rows.height}
            for name, rows in found['sources'].items()
        }
        return found | {'sources': moved, 'objective': table(found['objective'])}

    @app.get('/api/model/{scenario}')
    def model(scenario: str) -> dict[str, Any]:
        found = Project(root)
        spec, files = found.case(scenario).spec, bindings.files(found)
        described = {**spec.dimensions, **spec.parameters, **spec.relations}
        return {
            'markdown': mathspec.to_markdown(spec),
            'yaml': spec.to_yaml(canonical=True),
            'tables': {
                'primal': list(spec.program.variables),
                'dual': list(spec.program.constraints),
                'expression': list(spec.program.expressions),
                'source': list(bindings.columns(spec)),
            },
            'inputs': [
                {
                    'name': name,
                    'description': getattr(described.get(name), 'description', None) or '',
                    'file': f'bindings/{files[name].name}' if name in files else None,
                    'text': files[name].read_text() if name in files else None,
                }
                for name in bindings.columns(spec)
            ],
        }

    @app.get('/api/inputs/{scenario}/{name}')
    def inputs(scenario: str, name: str) -> dict[str, Any]:
        rows = runs.ask(Project(root), scenario).sources.get(name)
        if rows is None:
            raise ProjectError(f"The spec of '{scenario}' declares no '{name}'")
        return table(rows.head(ROWS)) | {'height': rows.height}

    if (PAGE / 'index.html').is_file():
        app.mount('/', StaticFiles(directory=PAGE, html=True))
    else:

        @app.get('/', response_class=HTMLResponse, include_in_schema=False)
        def unbuilt() -> str:
            return '<p>The page is not built. Run <code>npm ci && npm run build</code> in workbench/page.'

    return app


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
