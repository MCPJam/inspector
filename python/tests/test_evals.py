"""EvalTest and EvalSuite: evaluators, expected tool calls, callbacks and
metrics, against both APIs."""

from __future__ import annotations

from typing import Any

import pytest

import mcpjam
from conftest import runner_config
from modes import Api, connected, eventually


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


async def runner(api: Api, fixtures: dict[str, str]) -> tuple[Any, Any]:
    manager = await connected(api, fixtures)
    tools = await api.call(manager.get_tools)
    return manager, await api.new("HostRunner", runner_config(fixtures, tools, manager))


DEFINITION = {
    "scorer_id": "python-said-yes",
    "id_source": "explicit",
    "scorer_version": "1",
    "implementation_hash": "python-said-yes@1",
    "deterministic": True,
    "pass_threshold": 1,
    "role": "required",
}


async def test_evaluators_and_expected_tool_calls_decide_iterations(api: Api, fixtures: dict[str, str]) -> None:
    manager, host = await runner(api, fixtures)
    seen: list[dict[str, Any]] = []

    def evaluate(context: dict[str, Any]) -> dict[str, Any]:
        seen.append(context)
        return {"kind": "scored", "score": 1, "explanation": "checked in Python"}

    config = {
        "id": "confirms",
        "name": "confirms",
        "execute": api.execute(lambda _result: None),
        "expected_tool_calls": [{"tool_name": "confirm", "arguments": {"topic": "tea"}}],
        "match_options": {"argument_matching": "partial"},
        "intent": "confirmation",
        "evaluators": {
            "mode": "extend",
            "list": [mcpjam.assertion({"type": "noToolErrors"}), mcpjam.evaluator(DEFINITION, evaluate)],
        },
    }
    test = await api.new("EvalTest", config)
    progress: list[list[Any]] = []
    result = await api.call(
        test.run, host, {"iterations": 2, "concurrency": 2, "on_progress": lambda *args: progress.append(list(args))}
    )
    assert result["successes"] == 2
    assert len(seen) == 2
    await eventually(lambda: [2, 2] in progress)
    assert await api.call(test.accuracy) == 1
    assert await api.call(test.get_name) == "confirms"
    assert len(await api.call(test.get_all_iterations)) == 2
    assert await api.call(test.get_failed_iterations) == []
    assert len(await api.call(test.get_successful_iterations)) == 2
    assert (await api.call(test.get_config))["id"] == "confirms"
    assert (await api.call(test.get_results))["iterations"] == 2
    assert isinstance(await api.call(test.average_token_use), (int, float))
    await api.call(manager.disconnect_all_servers)


async def test_a_missing_expected_call_fails_and_reports(api: Api, fixtures: dict[str, str]) -> None:
    manager, host = await runner(api, fixtures)
    reports: list[str] = []
    config = {
        "id": "expects-booking",
        "name": "expects booking",
        "execute": api.execute(lambda _result: None),
        "expected_tool_calls": [{"tool_name": "book"}],
    }
    test = await api.new("EvalTest", config)
    result = await api.call(test.run, host, {"iterations": 1, "on_failure": reports.append})
    assert result["successes"] == 0
    assert len(await api.call(test.get_failed_iterations)) == 1
    report = await api.call(test.get_failure_report)
    assert report.startswith("=== Failed Iteration 1/1 ===")
    await eventually(lambda: reports == [report])
    await api.call(manager.disconnect_all_servers)


async def test_a_suite_applies_default_evaluators_and_finds_its_tests(api: Api, fixtures: dict[str, str]) -> None:
    manager, host = await runner(api, fixtures)
    suite = await api.new(
        "EvalSuite",
        {"name": f"evals-{api.mode}", "defaults": {"evaluators": [mcpjam.assertion({"type": "noToolErrors"})]}},
    )
    first = await api.new("EvalTest", {"id": "a", "name": "first", "execute": api.execute(lambda _r: None)})
    suite.add(first)
    suite.add(await api.new("EvalTest", {"id": "b", "name": "second", "execute": api.execute(lambda _r: None)}))
    assert suite.size() == 2
    assert [test.name for test in suite.get_all()] == ["first", "second"]
    found = suite.get("first")
    assert found is not None and found.name == "first"
    assert suite.get("missing") is None
    result = await api.call(suite.run, host, {"iterations": 1, "concurrency": 2})
    assert result["aggregate"]["successes"] == 2
    assert await api.call(suite.accuracy) == 1
    assert await api.call(suite.get_name) == f"evals-{api.mode}"
    assert (await api.call(suite.get_results))["aggregate"]["iterations"] == 2
    await api.call(manager.disconnect_all_servers)


async def test_a_suites_default_evaluator_decides_cases_with_none_of_their_own(
    api: Api, fixtures: dict[str, str]
) -> None:
    manager, host = await runner(api, fixtures)

    def refuse(_context: dict[str, Any]) -> dict[str, Any]:
        return {"kind": "scored", "score": 0, "explanation": "the default says no"}

    suite = await api.new(
        "EvalSuite",
        {"name": f"defaults-{api.mode}", "defaults": {"evaluators": [mcpjam.evaluator(DEFINITION, refuse)]}},
    )
    for case in ("a", "b"):
        await api.call(
            suite.add, await api.new("EvalTest", {"id": case, "name": case, "execute": api.execute(lambda _r: None)})
        )
    result = await api.call(suite.run, host, {"iterations": 1, "concurrency": 2})
    assert result["aggregate"]["successes"] == 0
    assert result["aggregate"]["iterations"] == 2
    await api.call(manager.disconnect_all_servers)


def test_a_tests_name_is_fixed_when_it_is_made() -> None:
    config: dict[str, Any] = {"id": "a", "name": "first", "execute": lambda _executor, _context: None}
    test = mcpjam.EvalTest(config)
    config["name"] = "renamed"
    assert test.name == "first"


async def test_the_engine_validates_evaluator_descriptors(api: Api) -> None:
    test = await api.new(
        "EvalTest",
        {
            "id": "bad",
            "name": "bad",
            "execute": api.execute(lambda _r: None),
            "evaluators": {"mode": "replace", "list": [mcpjam.assertion({"type": "notARealAssertion"})]},
        },
    )
    with pytest.raises(mcpjam.EngineError):
        await api.call(test.get_name)


async def test_add_is_synchronous_and_refuses_duplicates(api: Api) -> None:
    suite = await api.new("EvalSuite", {"name": "duplicates"})
    suite.add(await api.new("EvalTest", {"id": "c_one", "name": "one", "execute": api.execute(lambda _r: None)}))
    with pytest.raises(ValueError, match='name "one" already exists'):
        suite.add(await api.new("EvalTest", {"id": "c_two", "name": "one", "execute": api.execute(lambda _r: None)}))
    with pytest.raises(ValueError, match='id "c_one" already exists'):
        suite.add(await api.new("EvalTest", {"id": "c_one", "name": "two", "execute": api.execute(lambda _r: None)}))
    assert [test.id for test in suite.get_all()] == ["c_one"]
    assert await api.call(suite.get_name) == "duplicates"
