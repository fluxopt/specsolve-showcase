"""A change is its files and the scenarios it reaches."""

import subprocess
from pathlib import Path

import pytest

from workbench import Project, changes, run


def git(root: Path, *command: str) -> None:
    who = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
    subprocess.run(['git', *who, *command], cwd=root, check=True, capture_output=True)


@pytest.fixture
def committed(pathway) -> Path:
    """The pathway project in a folder of a repository of its own, all of it committed."""
    root = pathway({}).root
    git(root.parent, 'init', '-b', 'main')
    git(root.parent, 'add', 'pathway')
    git(root.parent, 'commit', '-m', 'start')
    return root


def test_nothing_changed(committed, tmp_path: Path):
    found = changes.read(Project(committed), tmp_path / 'runs')
    assert (found['files'], found['scenarios'], found['branch']) == ([], [], False)


def test_a_folder_outside_git_has_no_changes_to_tell(pathway, tmp_path: Path):
    assert changes.read(pathway({}), tmp_path / 'runs') is None


def test_a_lever_moved_reaches_its_scenario_alone(committed, tmp_path: Path):
    runs = tmp_path / 'runs'
    before, _ = run(Project(committed), 'cheap_solar', runs=runs)
    (committed / 'scenarios' / 'cheap_solar.yaml').write_text('levers: {solar_cost: 0.5}\n')
    (committed / 'scenarios' / 'new.yaml').write_text('levers: {solar_cost: 0.9}\n')
    (committed / 'scenarios' / 'high_demand.yaml').unlink()
    found = changes.read(Project(committed), runs)
    assert {file['path']: file['state'] for file in found['files']} == {
        'scenarios/cheap_solar.yaml': 'changed',
        'scenarios/high_demand.yaml': 'removed',
        'scenarios/new.yaml': 'added',
    }
    assert '+levers: {solar_cost: 0.5}' in found['files'][0]['diff']
    states = {one['scenario']: one for one in found['scenarios']}
    assert {name: one['state'] for name, one in states.items()} == {
        'cheap_solar': 'changed', 'new': 'added', 'high_demand': 'removed',
    }  # fmt: skip
    assert states['cheap_solar']['before'] == {'run': before.run, 'solved': True}
    assert states['cheap_solar']['now']['solved'] is False
    now, _ = run(Project(committed), 'cheap_solar', runs=runs)
    found = changes.read(Project(committed), runs)
    assert found['scenarios'][0]['now'] == {'run': now.run, 'solved': True}, (
        'the run that answers it is the one it names'
    )


def test_what_only_draws_reaches_no_scenario(committed, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """And no binding runs to find that out, which would take a second."""
    monkeypatch.setattr(changes, 'named', None)
    (committed / 'views' / 'headline.sql').write_text('select scenario from scenarios')
    found = changes.read(Project(committed), tmp_path / 'runs')
    assert ([file['path'] for file in found['files']], found['scenarios']) == (['views/headline.sql'], [])


def test_a_scenario_that_no_longer_loads_says_why(committed, tmp_path: Path):
    (committed / 'patches' / 'no_new_gas.yaml').unlink()
    (one,) = changes.read(Project(committed), tmp_path / 'runs')['scenarios']
    assert (one['scenario'], one['now']) == (
        'no_new_gas',
        {'problems': ['patches/no_new_gas.yaml does not exist, and a scenario names it']},
    )


def test_a_branch_is_compared_with_where_it_left_main(committed, tmp_path: Path):
    git(committed, 'checkout', '-b', 'mine')
    (committed / 'scenarios' / 'new.yaml').write_text('levers: {solar_cost: 0.9}\n')
    git(committed, 'add', '.')
    git(committed, 'commit', '-m', 'one more')
    project = Project(committed)
    assert changes.read(project, tmp_path / 'runs')['files'] == [], 'all of it is committed'
    found = changes.read(project, tmp_path / 'runs', 'main')
    assert ([file['path'] for file in found['files']], found['branch']) == (['scenarios/new.yaml'], True)
