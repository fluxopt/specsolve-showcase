"""The command line over a project folder.

workbench check                              every scenario, binding and view held to the spec, nothing solved
workbench run                                every scenario
workbench status                             which scenarios have changed since they were solved
workbench run base --set solar_cost=0.7      one, with a lever moved
workbench inputs base cost                   what a binding returns
workbench query headline                     a view, or one SELECT in quotes
workbench compare base cheap_solar           what two runs ask differently, and what comes of it
workbench serve                              the page, at http://localhost:8000
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import polars as pl
import uvicorn
import yaml
from specsolve.errors import SpecsolveError

from workbench import bindings, effects, runs, warehouse
from workbench.check import check
from workbench.project import Project, ProjectError, Value
from workbench.serve import create_app


def main(argv: list[str] | None = None) -> None:
    """Run one command. Exits 1 on a problem, after printing each on a line of its own."""
    args = _parser().parse_args(argv)
    try:
        project = Project(args.project)
        found = args.command(project, args.runs or project.root / 'runs', args)
    except (ProjectError, SpecsolveError) as error:
        sys.exit(str(error))
    if args.json:
        print(json.dumps(_plain(found), default=str))
    if isinstance(found, dict) and found.get('ok') is False:
        sys.exit(1)


def _parser() -> argparse.ArgumentParser:
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument('--project', type=Path, default=Path(), help='the project folder; this folder by default')
    shared.add_argument('--runs', type=Path, help="the folder of runs; the project's runs/ by default")
    shared.add_argument('--json', action='store_true', help='print the result as JSON, for a program to read')
    parser = argparse.ArgumentParser(prog='workbench', description='Run a specsolve model from a project folder.')
    commands = parser.add_subparsers(required=True, metavar='command')

    def command(name: str, does: Any, text: str) -> argparse.ArgumentParser:
        added = commands.add_parser(name, help=text, description=text, parents=[shared])
        added.set_defaults(command=does)
        return added

    command('check', _check, 'hold every scenario, binding, view and dashboard to the spec, and solve nothing')
    command('status', _status, 'say which scenarios have changed since they were solved')
    run = command('run', _run, 'solve scenarios, or read back the runs that already answer them')
    run.add_argument('scenarios', nargs='*', help='which to run; all by default')
    inputs = command('inputs', _inputs, 'print what the bindings of one scenario return')
    inputs.add_argument('scenario')
    inputs.add_argument('name', help='a parameter, a dimension or a relation of the spec')
    for added in (run, inputs):
        added.add_argument('--set', action='append', default=[], metavar='lever=value', help='move a lever; repeatable')
    query = command('query', _query, 'select from the runs')
    query.add_argument('sql', help='one SELECT, or the name of a view under views/')
    compare = command('compare', _compare, 'print what two runs ask differently, and what comes of it')
    compare.add_argument('one', help='a scenario that has run, or a run')
    compare.add_argument('other', help='a scenario that has run, or a run')
    serve = command('serve', _serve, 'serve the page')
    serve.add_argument('--host', default='localhost', help='who can reach it: localhost, or 0.0.0.0 for the network')
    serve.add_argument('--port', type=int, default=8000)
    return parser


def _check(project: Project, _: Path, args: argparse.Namespace) -> dict[str, Any]:
    problems = check(project)
    if not args.json:
        for problem, scenarios in problems.items():
            some = f' (in {", ".join(scenarios)})' if scenarios else ''
            print(f'{problem}{some}', file=sys.stderr)
        if not problems:
            print(
                f'{len(project.scenarios)} scenarios, {len(project.views)} views and {len(project.dashboards)} dashboards hold to the spec'
            )
    return {'ok': not problems, 'problems': [{'problem': p, 'scenarios': s} for p, s in problems.items()]}


def _status(project: Project, folder: Path, args: argparse.Namespace) -> list[dict[str, Any]]:
    found = runs.status(project, folder)
    if not args.json:
        for one in found:
            print(f'{one["scenario"]:<20} {one["run"] or "-":<12}  {one["status"] or "-":<10}  {one["state"]}')
    return found


def _serve(project: Project, folder: Path, args: argparse.Namespace) -> None:
    """Serve the page. Bound to this machine, it answers to this machine's names alone."""
    here = ['localhost', '127.0.0.1']
    app = create_app(project.root, folder, here if args.host in here else None)
    print(f'http://{args.host}:{args.port}')
    uvicorn.run(app, host=args.host, port=args.port, log_level='warning')


def _run(project: Project, folder: Path, args: argparse.Namespace) -> list[dict[str, Any]]:
    done = []
    for scenario in args.scenarios or project.scenarios:
        run, solved = runs.run(project, scenario, _changes(args), runs=folder)
        done.append({'scenario': scenario, 'run': run.run, 'status': run.status, 'solved': solved})
        if not args.json:
            print(f'{scenario:<20} {run.run}  {run.status}{"" if solved else "  (already solved)"}')
            for line in (run.conflict or '').splitlines()[:8]:
                print(f'    {line}')
        done[-1] |= {'conflict': run.conflict} if run.conflict else {}
    return done


def _inputs(project: Project, _: Path, args: argparse.Namespace) -> pl.DataFrame:
    sources = bindings.Bindings(project, project.case(args.scenario, _changes(args))).resolve()
    if args.name not in sources:
        raise ProjectError(f"model.yaml declares no '{args.name}'. It declares: {', '.join(sources)}")
    return _shown(sources[args.name], args)


def _query(project: Project, folder: Path, args: argparse.Namespace) -> pl.DataFrame:
    return _shown(warehouse.query(project, args.sql, runs=folder), args)


def _compare(project: Project, folder: Path, args: argparse.Namespace) -> dict[str, Any]:
    found = runs.compare(folder, args.one, args.other) | effects.read(project, folder, args.one, args.other)
    if not args.json:
        print(f'{args.one} is run {found["runs"][0]}, {args.other} is run {found["runs"][1]}')
        for name, (one, other) in found['levers'].items():
            print(f'lever {name}: {one} -> {other}')
        for line in found['spec']:
            print(line)
        for name, rows in found['sources'].items():
            print(f'source {name}: ' + ('only one of them has it' if rows is None else f'{rows.height} rows differ'))
            if rows is not None:
                _shown(rows.head(5), args)
        _shown(found['objective'], args)
        if found['figures'] is not None:
            _shown(found['figures'], args)
        for of in effects.OF:
            print(f'{of} that move most:' if found[of] else f'no {of} move')
            for move in found[of][:8]:
                print(f'  {_moved(move)}')
    return found


def _moved(move: effects.Move) -> str:
    """One line for a person, as ``p, tech gas: 6766870 -> 6382005 MWh, added up``."""
    at = ''.join(f', {dim} {label}' for dim, label in move.at.items())
    before, after = ('none' if one is None else f'{one:.6g}' for one in (move.before, move.after))
    name = move.tile.show.removeprefix('primal.').removeprefix('expression.')
    return f'{name}{at}: {before} -> {after}{move.unit and f" {move.unit}"}{move.how and f", {move.how}"}'


def _changes(args: argparse.Namespace) -> dict[str, Value]:
    """``--set lever=value``, each value read as JSON where it is JSON, and as YAML reads it otherwise."""
    changes = {}
    for text in args.set:
        name, equals, value = text.partition('=')
        if not equals:
            raise ProjectError(f"--set {text} has no '='. Write --set lever=value")
        try:
            changes[name] = json.loads(value)
        except json.JSONDecodeError:
            changes[name] = yaml.safe_load(value)
    return changes


def _shown(table: pl.DataFrame, args: argparse.Namespace) -> pl.DataFrame:
    if not args.json:
        with pl.Config(tbl_rows=40, tbl_cols=-1, tbl_hide_dataframe_shape=True, tbl_hide_column_data_types=True,
                       tbl_formatting='ASCII_MARKDOWN', fmt_str_lengths=60, float_precision=2):  # fmt: skip
            print(table)
        if table.height > 40:
            print(f'{table.height} rows. --json prints them all')
    return table


def _plain(found: Any) -> Any:
    """*found* with every table as a list of rows, and every move as a file would have it."""
    if isinstance(found, pl.DataFrame):
        return found.to_dicts()
    if isinstance(found, dict):
        return {key: _plain(value) for key, value in found.items()}
    if isinstance(found, list):
        return [_plain(one) for one in found]
    if isinstance(found, effects.Move):
        return vars(found) | {'tile': found.tile.model_dump(exclude_defaults=True)}
    return found


if __name__ == '__main__':
    main()
