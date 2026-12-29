"""The queue behind the page: one solve at a time, each in a process of its own.

A process, so that a solve that crashes or is cancelled takes nothing with it.
It runs ``workbench run``, the command a person would type, and leaves the same
run behind. The queue remembers what it was asked since it started and nothing
before: what was solved is in ``runs/``.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import threading
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from workbench.project import Project, Value
from workbench.runs import scratch_prefix


@dataclass
class Job:
    """One request to solve.

    Attributes:
        id: Its place in the order of requests, from 1.
        label: What it solves, as a run names who asked: ``base solar_cost=0.7``.
        state: ``queued``, ``running``, ``done``, ``failed`` or ``cancelled``.
            An infeasible scenario is ``done``: its run says how it ended.
        run: The run that answers it, once ``done``.
        error: What went wrong, once ``failed``.
    """

    id: int
    scenario: str
    levers: dict[str, Value]
    label: str
    state: str = 'queued'
    run: str | None = None
    error: str | None = None
    submitted: str = field(default_factory=lambda: _now())
    started: str | None = None
    ended: str | None = None


class Queue:
    """Solves what it is asked in order, into *runs*."""

    def __init__(self, root: Path, runs: Path) -> None:
        self.root, self.runs = root, runs
        self.jobs: list[Job] = []
        self._changed = threading.Condition()
        self._process: subprocess.Popen[str] | None = None
        self._closed = False
        self._worker = threading.Thread(target=self._work, name='workbench-solve', daemon=True)
        self._worker.start()

    def submit(self, scenario: str, levers: Mapping[str, Value]) -> Job:
        """Queue a scenario with *levers* on top, or return the job that already waits for the same.

        Raises:
            ProjectError: A scenario or a lever the project does not declare.
        """
        label = Project(self.root).case(scenario, levers).label
        with self._changed:
            waiting = [job for job in self.jobs if job.label == label and job.state in ('queued', 'running')]
            if waiting:
                return waiting[0]
            job = Job(len(self.jobs) + 1, scenario, dict(levers), label)
            self.jobs.append(job)
            self._changed.notify_all()
            return job

    def cancel(self, job: int) -> None:
        """Stop *job*, or take it out of the queue. One that has ended is left as it is."""
        with self._changed:
            found = next((one for one in self.jobs if one.id == job), None)
            if found is None or found.state not in ('queued', 'running'):
                return
            if found.state == 'running' and self._process:
                self._process.terminate()
            found.state, found.ended = 'cancelled', _now()

    def close(self) -> None:
        """Stop the solve that is running, and start no other."""
        with self._changed:
            self._closed = True
            if self._process:
                self._process.terminate()
            self._changed.notify_all()
        self._worker.join(timeout=10)

    def _work(self) -> None:
        while True:
            with self._changed:
                self._changed.wait_for(lambda: self._closed or self._next())
                if self._closed:
                    return
                job = self._next()
                job.state, job.started = 'running', _now()
                process = self._process = subprocess.Popen(
                    self._command(job), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
                )
            out, err = process.communicate()
            with self._changed:
                self._process = None
                if process.returncode and process.returncode < 0:
                    self._clear(process.pid)
                if job.state == 'cancelled':
                    continue
                if process.returncode == 0:
                    job.state, job.run = 'done', json.loads(out)[0]['run']
                else:
                    job.state, job.error = 'failed', err.strip()[-2000:] or f'exit status {process.returncode}'
                job.ended = _now()

    def _next(self) -> Job | None:
        return next((job for job in self.jobs if job.state == 'queued'), None)

    def _command(self, job: Job) -> list[str]:
        """The command line of *job*, each lever written as JSON, which ``--set`` reads back in its type."""
        moved = [part for name, value in job.levers.items() for part in ('--set', f'{name}={json.dumps(value)}')]
        folders = ['--project', str(self.root), '--runs', str(self.runs)]
        return [sys.executable, '-m', 'workbench.cli', 'run', job.scenario, *folders, '--json', *moved]

    def _clear(self, pid: int) -> None:
        """Remove what a killed solve had written so far, which it could not remove itself."""
        for left in self.runs.glob(f'{scratch_prefix(pid)}*'):
            shutil.rmtree(left, ignore_errors=True)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec='milliseconds')
