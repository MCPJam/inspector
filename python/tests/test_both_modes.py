"""The same cases against the async API and the generated sync API.

``api.call`` awaits an async method, or runs a sync one on a worker thread
(which has no event loop, as in a plain sync test).
"""

from __future__ import annotations

import asyncio
import inspect
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

import mcpjam
from conftest import accept_all, runner_config
from mcpjam import sync_api
from mcpjam._runtime.remote import Remote
from mcpjam._sync import SyncObject


class Api:
    def __init__(self, mode: str) -> None:
        self.mode = mode
        self.ns: Any = mcpjam if mode == "async" else sync_api

    async def call(self, method: Callable[..., Any], *args: Any) -> Any:
        if self.mode == "async":
            return await method(*args)
        return await asyncio.to_thread(method, *args)

    async def new(self, cls_name: str, *args: Any) -> Any:
        """Sync constructors start the driver, so they run off the loop too."""
        return await asyncio.to_thread(getattr(self.ns, cls_name), *args)

    def execute(self, body: Callable[[Any], Any]) -> Callable[..., Any]:
        """An ``execute`` in this mode's style that runs ``body(result)`` on one prompt."""
        if self.mode == "async":

            async def run_async(executor: Any, _context: Any) -> None:
                body(await executor.run("please confirm"))

            return run_async

        def run_sync(executor: Any, _context: Any) -> None:
            body(executor.run("please confirm"))

        return run_sync


#: The FastMCP test server as a stdio subprocess the driver starts.
STDIO = {"command": sys.executable, "args": [str(Path(__file__).with_name("server_under_test.py"))]}


async def eventually(check: Callable[[], bool], seconds: float = 5) -> None:
    """Loggers are fire-and-forget, so their events can trail the call."""
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline, "the event never arrived"
        await asyncio.sleep(0.02)


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


async def connected(api: Api, fixtures: dict[str, str]) -> Any:
    manager = await api.new("MCPClientManager")
    await api.call(manager.set_mrtr_input_collector, "fixture", accept_all)
    config = {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}
    await api.call(manager.connect_to_server, "fixture", config)
    return manager


async def test_manager_lists_and_calls_tools(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    assert "fixture" in str(await api.call(manager.list_servers))
    listed = await api.call(manager.list_tools, "fixture")
    tools = await api.call(manager.get_tools)
    assert isinstance(tools, api.ns.ToolList)
    assert "confirm" in tools.names() and len(tools) == len(list(tools)) == len(tools.tools)
    assert {tool["name"] for tool in listed["tools"]} == set(tools.names())
    result = await api.call(manager.execute_tool, "fixture", "confirm", {"topic": "tea"})
    assert result["content"][0]["text"] == "answer:yes"
    await api.call(manager.disconnect_server, "fixture")


async def test_runner_returns_a_prompt_result(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    result = await api.call(runner.run, "please confirm")
    assert isinstance(result, api.ns.PromptResult)
    assert (result.text, result.prompt, result.get_error()) == ("confirmed", "please confirm", None)
    assert result.tools_called() == ["confirm"] and result.has_tool_call("confirm")
    assert result.get_tool_calls()[0].tool_name == "confirm"
    assert result.data.text == "confirmed"
    assert "passed" in await api.call(result.to_eval_result)
    await api.call(manager.disconnect_all_servers)


async def test_eval_test_and_suite_run(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    texts: list[str] = []
    execute = api.execute(lambda result: texts.append(result.text))
    single = await api.new("EvalTest", {"id": "once", "name": "once", "execute": execute})
    assert (await api.call(single.run, runner, {"iterations": 1}))["successes"] == 1
    suite = await api.new("EvalSuite", {"name": f"both-modes-{api.mode}"})
    await api.call(suite.add, await api.new("EvalTest", {"id": "twice", "name": "twice", "execute": execute}))
    result = await api.call(suite.run, runner, {"iterations": 2, "concurrency": 2})
    assert result["aggregate"]["successes"] == 2
    assert texts == ["confirmed"] * 3
    await api.call(manager.disconnect_all_servers)


async def test_stdio_resources_prompts_ping_and_loggers(api: Api) -> None:
    outcomes: list[dict[str, Any]] = []
    rpc_events: list[Any] = []
    options = {
        "negotiation_outcome_logger": outcomes.append,
        "rpc_logger": rpc_events.append,
        "retry_policy": {"retries": 0, "retry_delay_ms": 0},
    }
    manager = await api.new("MCPClientManager", None, options)
    await api.call(manager.connect_to_server, "local", STDIO)
    await api.call(manager.ping_server, "local")
    resources = await api.call(manager.list_resources, "local")
    assert [resource["uri"] for resource in resources["resources"]] == ["memo://greeting"]
    read = await api.call(manager.read_resource, "local", {"uri": "memo://greeting"})
    assert read["contents"][0]["text"] == "hello from the server"
    prompts = await api.call(manager.list_prompts, "local")
    assert [prompt["name"] for prompt in prompts["prompts"]] == ["review"]
    prompt = await api.call(manager.get_prompt, "local", {"name": "review", "arguments": {"topic": "tea"}})
    assert prompt["messages"][0]["content"]["text"] == "Review tea."
    result = await api.call(manager.execute_tool, "local", "forecast", {"city": "Lima"}, {"timeout": 10_000})
    assert mcpjam.assert_call_tool_result(result)["content"][0]["text"] == "sunny in Lima"
    await api.call(manager.clear_mrtr_input_collector, "local")
    await eventually(lambda: bool(outcomes) and bool(rpc_events))
    assert (outcomes[0]["serverId"], outcomes[0]["transport"], outcomes[0]["outcome"]) == (
        "local",
        "stdio",
        "connected",
    )
    await api.call(manager.disconnect_all_servers)


async def test_a_lazy_manager_connects_on_first_use(api: Api) -> None:
    manager = await api.new("MCPClientManager", None, {"lazy_connect": True})
    await api.call(manager.connect_to_server, "local", STDIO)
    tools = await api.call(manager.list_tools, "local")
    assert "forecast" in {tool["name"] for tool in tools["tools"]}
    await api.call(manager.disconnect_all_servers)


async def test_runner_options_stop_conditions_and_context(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    assert await api.call(runner.get_reasoning_effort) is None
    clone = await api.call(runner.with_options, {"system_prompt": "Be brief."})
    assert isinstance(clone, api.ns.HostRunner)
    # The clone runs with this runner's manager callbacks, so it keeps this runner alive.
    inner = getattr(clone, "_mcpjam_async", clone)
    assert getattr(runner, "_mcpjam_async", runner) in inner._kept.values()  # noqa: SLF001
    options = {"stop_when": mcpjam.has_tool_call("confirm"), "timeout": {"total_ms": 30_000}}
    first = await api.call(clone.run, "please confirm", options)
    assert first.tools_called() == ["confirm"]
    assert first.get_tool_arguments("confirm") == {"topic": "tea"}
    assert first.get_tool_arguments("missing") is None
    assert isinstance(first.total_tokens(), int)
    assert first.get_latency().e2e_ms == first.e2e_latency_ms() >= 0
    assert first.get_user_messages()[0]["role"] == "user" and first.get_assistant_messages()
    second = await api.call(runner.run, "please confirm", {"context": first})
    assert second.text == "confirmed"
    # One step: the model calls the tool and the run stops before its answer.
    one_step = await api.call(runner.run, "please confirm", {"stop_when": mcpjam.step_count_is(1)})
    assert one_step.tools_called() == ["confirm"] and one_step.text != "confirmed"
    await api.call(manager.disconnect_all_servers)


async def test_a_stop_condition_without_its_field_is_refused(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    with pytest.raises(mcpjam.InvalidParamsError, match="stepCountIs needs stepCount"):
        await api.call(runner.run, "please confirm", {"stop_when": {"kind": "stepCountIs"}})
    await api.call(manager.disconnect_all_servers)


async def test_an_error_result_converts_to_an_eval_result(api: Api) -> None:
    result = api.ns.PromptResult.error("boom", 5, "hi")
    assert result.has_error() and result.get_error() == "boom"
    converted = await api.call(result.to_eval_result)
    assert converted["passed"] is False


async def test_engine_functions(api: Api) -> None:
    assert await api.call(api.ns.parse_llm_string, "anthropic/claude-x") == {
        "type": "builtin",
        "provider": "anthropic",
        "model": "claude-x",
    }
    provider = {"name": "lite", "protocol": "openai-compatible", "base_url": "http://x", "model_ids": "a, b"}
    assert (await api.call(api.ns.create_custom_provider, provider))["modelIds"] == ["a", "b"]
    efforts = await api.call(
        api.ns.supported_reasoning_efforts, {"route": "direct", "provider_key": "openai", "model_id": "gpt-5"}
    )
    assert "high" in efforts
    assert await api.call(api.ns.reasoning_effort_provider_options, "openai", "gpt-5", "high") == {
        "openai": {"reasoningEffort": "high"}
    }
    assert await api.call(api.ns.release_mcpjam_model_leases) is None


async def test_evaluate_tool_calls_explains_a_mismatch(api: Api) -> None:
    actual = [mcpjam.ToolCall.model_validate({"toolName": "createTask", "arguments": {"priority": "low"}})]
    result = await api.call(
        api.ns.evaluate_tool_calls,
        [{"tool_name": "createTask", "arguments": {"priority": "high"}}, {"tool_name": "notify"}],
        actual,
        {"argument_matching": "exact"},
    )
    assert result["passed"] is False
    assert [call["toolName"] for call in result["missing"]] == ["notify"]
    assert result["argumentMismatches"][0]["toolName"] == "createTask"
    resolved = await api.call(
        api.ns.resolve_match_options, {"allow_extra_tool_calls": False}, {"argument_matching": "exact"}
    )
    assert resolved["argumentMatching"] == "exact" and resolved["toolCallOrder"] == "ignore"


def public(cls: type) -> set[str]:
    """Public names, plus the iteration protocol when a class defines it."""
    dunders = {name for name in ("__iter__", "__len__") if getattr(cls, name, None) is not getattr(object, name, None)}
    annotated = {name for base in cls.__mro__ for name in vars(base).get("__annotations__", {})}
    return {name for name in set(dir(cls)) | annotated if not name.startswith("_")} | dunders


@pytest.mark.parametrize("name", [name for name in sync_api.__all__ if inspect.isclass(getattr(sync_api, name))])
def test_every_async_member_has_a_sync_twin(name: str) -> None:
    async_cls, sync_cls = getattr(mcpjam, name), getattr(sync_api, name)
    expected = public(async_cls) - public(Remote)
    assert public(sync_cls) - public(SyncObject) == expected
    for member in expected:
        assert not inspect.iscoroutinefunction(getattr(sync_cls, member)), f"sync_api.{name}.{member} is async"


def test_every_engine_function_has_a_sync_twin() -> None:
    from mcpjam._generated.protocol import FUNCTIONS

    for name in FUNCTIONS:
        assert inspect.iscoroutinefunction(getattr(mcpjam, name))
        assert not inspect.iscoroutinefunction(getattr(sync_api, name)), name


def test_a_sync_execute_must_be_a_plain_function() -> None:
    async def execute(_executor: Any, _context: Any) -> None:
        pass

    test = sync_api.EvalTest({"id": "async", "name": "async", "execute": execute})
    with pytest.raises(TypeError, match="plain function"):
        test.run(sync_api.HostRunner({"model": "scripted/scripted"}), {"iterations": 1})
