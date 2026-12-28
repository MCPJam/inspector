"""The pytest plugin, run in child pytest sessions against the driver fixtures.

Each case writes a test module that declares a suite with ``mcpjam.pytest``
and checks the child session's outcomes, as a user's CI would see them.
"""

from __future__ import annotations

import json
import textwrap
from typing import Any

import pytest

from modes import fixture_calls

pytest_plugins = ["pytester"]

CONFTEST = """
import asyncio
import json
import os

import pytest
import pytest_asyncio

import mcpjam
from mcpjam import sync_api

URLS = json.loads(os.environ["MCPJAM_TEST_FIXTURES"])
SERVER = {"url": URLS["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}


def config(tools, manager):
    return {
        "model": "scripted/scripted",
        "api_key": "test-key",
        "custom_providers": {
            "scripted": {
                "name": "scripted",
                "protocol": "openai-compatible",
                "base_url": URLS["llm"],
                "model_ids": ["scripted"],
                "api_key": "test-key",
                "use_chat_completions": True,
            }
        },
        "tools": tools,
        "mcp_client_manager": manager,
    }


@pytest.fixture
def runner():
    manager = sync_api.MCPClientManager()
    manager.connect_to_server("fixture", SERVER)
    yield sync_api.HostRunner(config(manager.get_tools(), manager))
    manager.disconnect_all_servers()


@pytest.fixture
def broken_runner():
    raise RuntimeError("the MCP server isn't reachable")


#: Set by the async fixtures, read by async callbacks in the test modules.
LOOP_BOUND = {}


@pytest_asyncio.fixture
async def async_runner():
    LOOP_BOUND["loop"] = asyncio.get_running_loop()
    LOOP_BOUND["future"] = asyncio.get_running_loop().create_future()
    manager = mcpjam.MCPClientManager()
    await manager.connect_to_server("fixture", SERVER)
    yield mcpjam.HostRunner(config(await manager.get_tools(), manager))
    await manager.disconnect_all_servers()
"""

CASES = """
from mcpjam import sync_api
from mcpjam.pytest import eval_suite, eval_test


def echo(executor, _context):
    executor.run("Please echo hello")


def chat(executor, _context):
    executor.run("Just say hi")


def case(case_id, name, execute):
    return sync_api.EvalTest(
        {"id": case_id, "name": name, "execute": execute, "expected_tool_calls": [{"tool_name": "echo"}]}
    )
"""


@pytest.fixture
def child(pytester: pytest.Pytester, fixtures: dict[str, str], monkeypatch: pytest.MonkeyPatch) -> pytest.Pytester:
    monkeypatch.setenv("MCPJAM_TEST_FIXTURES", json.dumps(fixtures))
    pytester.makeconftest(CONFTEST)
    pytester.makeini("[pytest]\nasyncio_default_fixture_loop_scope = function\n")
    return pytester


def module(body: str) -> str:
    return CASES + textwrap.dedent(body)


def run(child: pytest.Pytester, *args: str) -> pytest.RunResult:
    return child.runpytest_subprocess("-p", "no:cacheprovider", "-rA", *args)


def test_one_item_per_case_and_a_gate_item(child: pytest.Pytester) -> None:
    child.makepyfile(
        test_suite=module(
            """
            suite = sync_api.EvalSuite({"name": "plugin checks"})
            suite.add(case("c_echo", "echoes", echo))
            suite.add(case("c_never", "never echoes", chat))
            test_checks = eval_suite(suite, executor="runner", run={"iterations": 1}, gate={"minimum_pass_rate": 1})
            """
        )
    )
    result = run(child, "--junitxml=report.xml")
    result.assert_outcomes(passed=1, failed=2)
    result.stdout.fnmatch_lines(
        [
            "PASSED test_suite.py::test_checks[[]echoes [[]c_echo[]][]]",
            "FAILED test_suite.py::test_checks[[]never echoes [[]c_never[]][]]*",
            "FAILED test_suite.py::test_checks[[]eval gate[]]*",
        ]
    )
    output = result.stdout.str()
    assert "never echoes: 1 of 1 iteration failed." in output
    assert "=== Failed Iteration 1/1 ===" in output
    assert "FAIL minimumPassRate: 1/2 iterations passed" in output


def test_a_gate_breach_fails_the_gate_item_when_every_case_passed(child: pytest.Pytester) -> None:
    child.makepyfile(
        test_suite=module(
            """
            suite = sync_api.EvalSuite({"name": "token budget"})
            suite.add(case("c_echo", "echoes", echo))
            test_budget = eval_suite(suite, executor="runner", run={"iterations": 1}, gate={"maximum_total_tokens": 1})
            """
        )
    )
    result = run(child)
    result.assert_outcomes(passed=1, failed=1)
    result.stdout.fnmatch_lines(["FAILED test_suite.py::test_budget[[]eval gate[]]*"])
    assert "maximumTotalTokens" in result.stdout.str()


def test_an_undecidable_gate_is_inconclusive_and_never_green(child: pytest.Pytester) -> None:
    child.makepyfile(
        test_suite=module(
            """
            test_cost = eval_test(
                case("c_echo", "echoes", echo), executor="runner", run={"iterations": 1}, gate={"maximum_cost_usd": 1}
            )
            """
        )
    )
    result = run(child, "--junitxml=report.xml")
    result.assert_outcomes(passed=1, failed=1)
    result.stdout.fnmatch_lines(["PASSED test_suite.py::test_cost[[]passes[]]", "FAILED *[[]eval gate[]]*"])
    assert "Inconclusive: Gate: INCOMPLETE" in result.stdout.str()
    report = (child.path / "report.xml").read_text()
    assert 'name="mcpjam_outcome" value="inconclusive"' in report


def test_an_executor_that_raises_is_a_setup_error_on_every_item(child: pytest.Pytester) -> None:
    child.makepyfile(
        test_suite=module(
            """
            suite = sync_api.EvalSuite({"name": "broken"})
            suite.add(case("c_echo", "echoes", echo))
            suite.add(case("c_never", "never echoes", chat))
            test_broken = eval_suite(
                suite, executor="broken_runner", run={"iterations": 1}, gate={"minimum_pass_rate": 1}
            )
            """
        )
    )
    result = run(child)
    result.assert_outcomes(errors=3)
    assert "the MCP server isn't reachable" in result.stdout.str()


def test_async_fixture_objects_work_in_async_callbacks(child: pytest.Pytester) -> None:
    child.makepyfile(
        test_async=textwrap.dedent(
            """
            import asyncio

            import mcpjam
            from mcpjam.pytest import eval_suite

            from conftest import LOOP_BOUND


            async def echo(executor, _context):
                # The fixture's loop runs this callback, so its future can be awaited here.
                assert asyncio.get_running_loop() is LOOP_BOUND["loop"]
                future = LOOP_BOUND["future"]
                if not future.done():
                    future.set_result("ready")
                assert await future == "ready"
                await executor.run("Please echo hello")


            def case(case_id, name):
                calls = [{"tool_name": "echo"}]
                return mcpjam.EvalTest({"id": case_id, "name": name, "execute": echo, "expected_tool_calls": calls})


            suite = mcpjam.EvalSuite({"name": "async checks"})
            suite.add(case("c_a", "first"))
            suite.add(case("c_b", "second"))
            test_async = eval_suite(suite, executor="async_runner", run={"iterations": 2, "concurrency": 2})
            """
        )
    )
    result = run(child)
    result.assert_outcomes(passed=2)


FIRST_SUITE = """
first = sync_api.EvalSuite({"name": "first"})
first.add(case("c_one", "one", echo))
first.add(case("c_two", "two", echo))
test_first = eval_suite(first, executor="runner", run={"iterations": 1})
"""

SECOND_SUITE = """
second = sync_api.EvalSuite({"name": "second"})
second.add(case("c_three", "three", echo))
second.add(case("c_four", "four", echo))
test_second = eval_suite(second, executor="runner", run={"iterations": 1})
"""


def two_suites(child: pytest.Pytester) -> None:
    child.makepyfile(test_first=module(FIRST_SUITE), test_second=module(SECOND_SUITE))


@pytest.mark.parametrize("mode", ["loadfile", "loadscope"])
def test_xdist_modes_that_keep_a_suite_together_make_one_hosted_run_per_suite(
    child: pytest.Pytester, fixtures: dict[str, str], mode: str
) -> None:
    two_suites(child)
    before: dict[str, Any] = fixture_calls(fixtures)
    result = run(child, "-n", "4", "--dist", mode)
    result.assert_outcomes(passed=4)
    assert fixture_calls(fixtures)["startRuns"] - before["startRuns"] == 2


def test_xdist_loadgroup_keeps_each_suite_on_one_worker(child: pytest.Pytester, fixtures: dict[str, str]) -> None:
    first = """
first = sync_api.EvalSuite({"name": "first"})
first.add(case("c_one", "one@fixture", echo))
first.add(case("c_two", "two", echo))
test_first = eval_suite(first, executor="runner", run={"iterations": 1}, gate={"minimum_pass_rate": 1})
"""
    child.makepyfile(test_grouped=module(first + SECOND_SUITE))
    before: dict[str, Any] = fixture_calls(fixtures)
    result = run(child, "-n", "4", "--dist", "loadgroup")
    assert result.ret == pytest.ExitCode.OK
    result.assert_outcomes(passed=5)
    result.stdout.fnmatch_lines(
        [
            "PASSED test_grouped.py::test_first[[]one@fixture [[]c_one[]][]]@mcpjam-*",
            "PASSED test_grouped.py::test_first[[]eval gate[]]@mcpjam-*",
        ]
    )
    assert fixture_calls(fixtures)["startRuns"] - before["startRuns"] == 2


def test_xdist_loadgroup_rejects_missing_group_even_with_at_in_case_ids(
    child: pytest.Pytester, fixtures: dict[str, str]
) -> None:
    child.makeconftest(
        CONFTEST
        + """
@pytest.hookimpl(tryfirst=True)
def pytest_collection_modifyitems(items):
    for item in items:
        item.own_markers[:] = [mark for mark in item.own_markers if mark.name != "xdist_group"]
"""
    )
    child.makepyfile(
        test_ungrouped=module(
            """
            suite = sync_api.EvalSuite({"name": "ungrouped"})
            suite.add(case("c_one", "one@fixture", echo))
            suite.add(case("c_two", "two@fixture", echo))
            test_ungrouped = eval_suite(suite, executor="runner", run={"iterations": 1})
            """
        )
    )
    before = fixture_calls(fixtures)["startRuns"]
    result = run(child, "-n", "2", "--dist", "loadgroup")
    assert result.ret == pytest.ExitCode.TESTS_FAILED
    result.assert_outcomes(errors=2)
    assert "--dist loadgroup didn't group" in result.stdout.str()
    assert fixture_calls(fixtures)["startRuns"] == before


@pytest.mark.parametrize("mode", ["load", "worksteal", "each"])
def test_xdist_modes_that_split_a_suite_stop_at_collection(
    child: pytest.Pytester, fixtures: dict[str, str], mode: str
) -> None:
    two_suites(child)
    before: dict[str, Any] = fixture_calls(fixtures)
    result = run(child, "-n", "2", "--dist", mode)
    # A collection error on a worker; pytest-xdist exits 1, not pytest's "interrupted".
    assert result.ret != pytest.ExitCode.OK
    outcomes = result.parseoutcomes()
    assert outcomes.get("errors", 0) >= 1 and "passed" not in outcomes
    result.stdout.fnmatch_lines(
        [f"*can't run under pytest-xdist's --dist {mode}*Use --dist loadfile or --dist loadscope*"]
    )
    assert fixture_calls(fixtures)["startRuns"] == before["startRuns"]
