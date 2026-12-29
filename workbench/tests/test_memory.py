"""An answer that follows from the files is remembered by what is in them, and never outlives them."""

import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from workbench import runs
from workbench.memory import Memory


@pytest.fixture
def asked(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every scenario that is asked rather than remembered, with a memory of its own for the test."""
    found, ask = [], runs.ask
    monkeypatch.setattr(runs, '_NAMES', Memory(500))
    monkeypatch.setattr(runs, 'ask', lambda project, scenario: found.append(scenario) or ask(project, scenario))
    return found


def test_a_scenario_is_asked_again_only_once_a_file_of_its_question_changes(pathway, asked: list[str]):
    project = pathway({})
    every = list(project.scenarios)
    before = {name: runs.named(project, name) for name in every}
    assert {name: runs.named(pathway({}), name) for name in every} == before
    pathway({'views/headline.sql': 'select 1'})
    assert ({name: runs.named(pathway({}), name) for name in every}, asked) == (before, every), 'a view asks nothing'
    changed = pathway({'scenarios/cheap_solar.yaml': 'levers: {solar_cost: 0.5}'})
    after = {name: runs.named(changed, name) for name in every}
    assert [name for name in every if after[name] != before[name]] == ['cheap_solar']
    assert asked == [*every, 'cheap_solar'], 'a scenario file is its own scenario alone'
    data = (changed.root / 'data' / 'typical_day.csv').read_text()
    other = pathway({'data/typical_day.csv': data.replace('winter,120.0', 'winter,121.0')})
    assert runs.named(other, 'base') != before['base'], 'data of the same length is other data'


def test_what_cannot_be_asked_says_so_every_time(pathway):
    project = pathway({'scenarios/base.yaml': 'patches: [nope]'})
    for _ in range(2):
        with pytest.raises(runs.ProjectError, match='patches/nope'):
            runs.named(project, 'base')


def test_a_file_edited_during_the_work_leaves_nothing_behind(tmp_path: Path):
    file, memory = tmp_path / 'model.yaml', Memory(500)
    file.write_text('old')

    def work() -> str:
        file.write_text('newer')
        return 'of the newer file'

    memory.recall(tmp_path, ('model.yaml',), None, work)
    file.write_text('old')
    assert memory.recall(tmp_path, ('model.yaml',), None, lambda: 'of the old file') == 'of the old file'


def test_what_many_ask_at_once_is_worked_out_once_and_others_do_not_wait(tmp_path: Path):
    memory, worked, going = Memory(500), [], threading.Event()

    def slow() -> str:
        worked.append('slow')
        assert going.wait(10), 'the other question was not answered while this one was worked out'
        return 'slow'

    with ThreadPoolExecutor(5) as pool:
        asked = [pool.submit(memory.recall, tmp_path, (), 'slow', slow) for _ in range(4)]
        assert pool.submit(memory.recall, tmp_path, (), 'quick', lambda: 'quick').result(10) == 'quick'
        going.set()
        assert [one.result(10) for one in asked] == ['slow'] * 4, 'each of them has the answer'
    assert worked == ['slow'], 'and it was worked out once'


def test_the_oldest_answer_goes_first(tmp_path: Path):
    memory, worked = Memory(2), []
    for about in ['a', 'b', 'c', 'c', 'a']:
        memory.recall(tmp_path, (), about, lambda about=about: worked.append(about))
    assert worked == ['a', 'b', 'c', 'a'], 'c is still there, and a made room for it'
