"""The tracer's async cases: real driver, real MCP server, scripted LLM."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import urllib.request
from typing import Any

import pytest

import mcpjam
from conftest import accept_all, runner_config


def calls(fixtures: dict[str, str]) -> dict[str, Any]:
    with urllib.request.urlopen(f"{fixtures['mcpjam']}/__calls") as response:  # noqa: S310 - local fixture
        return json.load(response)


async def connected_manager(fixtures: dict[str, str], collect: Any = None) -> mcpjam.MCPClientManager:
    manager = mcpjam.MCPClientManager()
    selected: list[Any] = []

    async def select_form_schema(params: dict[str, Any]) -> Any:
        selected.append(params)
        return params["requestedSchema"]

    async def collect_async(request: dict[str, Any]) -> dict[str, Any]:
        return accept_all(request)

    # Registered before connect, so the modern request envelope advertises
    # elicitation.
    await manager.set_mrtr_input_collector("fixture", collect or collect_async, select_form_schema)
    await manager.connect_to_server(
        "fixture", {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}
    )
    manager.selected = selected  # type: ignore[attr-defined]
    return manager


async def test_handshake_reports_versions() -> None:
    driver = await mcpjam.Driver.start()
    try:
        assert driver.hello["protocolVersion"] == "1"
        assert int(driver.hello["nodeVersion"].split(".")[0]) >= 24
    finally:
        driver.close()


async def test_tool_input_round_runs_through_python_callbacks(fixtures: dict[str, str]) -> None:
    manager = await connected_manager(fixtures)
    result = await manager.execute_tool("fixture", "confirm", {"topic": "tea"})
    assert result["content"][0]["text"] == "answer:yes"
    assert len(manager.selected) == 1  # type: ignore[attr-defined]
    await manager.disconnect_all_servers()


async def test_async_eval_test_execute_calls_the_runner(fixtures: dict[str, str]) -> None:
    manager = await connected_manager(fixtures)
    runner = mcpjam.HostRunner(runner_config(fixtures, await manager.get_tools(), manager))
    texts: list[str] = []

    async def execute(executor: mcpjam.HostExecutor, context: mcpjam.EvalExecutionContext) -> None:
        result = await executor.run("please confirm")
        texts.append(result.text)
        assert result.has_tool_call("confirm")

    test = mcpjam.EvalTest({"id": "confirms", "name": "confirms", "execute": execute})
    result = await test.run(runner, {"iterations": 1})
    assert texts == ["confirmed"]
    assert result["successes"] == 1
    await manager.disconnect_all_servers()


async def test_suite_at_concurrency_5_with_callbacks_arriving_mid_run(fixtures: dict[str, str]) -> None:
    before = calls(fixtures)
    manager = await connected_manager(fixtures)
    runner = mcpjam.HostRunner(runner_config(fixtures, await manager.get_tools(), manager))
    loop = asyncio.get_running_loop()
    in_flight = peak = 0

    async def execute(executor: mcpjam.HostExecutor, _context: mcpjam.EvalExecutionContext) -> None:
        nonlocal in_flight, peak
        assert asyncio.get_running_loop() is loop  # async callbacks run on the caller's loop
        in_flight += 1
        peak = max(peak, in_flight)
        try:
            assert (await executor.run("please confirm")).text == "confirmed"
        finally:
            in_flight -= 1

    suite = mcpjam.EvalSuite({"name": "tracer"})
    await suite.add(mcpjam.EvalTest({"id": "confirms", "name": "confirms", "execute": execute}))
    result = await suite.run(runner, {"iterations": 5, "concurrency": 5})
    assert result["aggregate"]["iterations"] == 5
    assert result["aggregate"]["successes"] == 5
    assert peak > 1
    assert len(manager.selected) == 5  # type: ignore[attr-defined]
    after = calls(fixtures)
    assert after["startRuns"] - before["startRuns"] == 1  # one hosted run per suite
    assert after["payments"] - before["payments"] == 5
    await manager.disconnect_all_servers()


async def test_execute_that_raises_fails_the_iteration_not_the_run(fixtures: dict[str, str]) -> None:
    manager = await connected_manager(fixtures)
    runner = mcpjam.HostRunner(runner_config(fixtures, await manager.get_tools(), manager))

    async def execute(_executor: mcpjam.HostExecutor, _context: mcpjam.EvalExecutionContext) -> None:
        raise RuntimeError("setup broke")

    result = await mcpjam.EvalTest({"id": "breaks", "name": "breaks", "execute": execute}).run(
        runner, {"iterations": 1}
    )
    assert result["successes"] == 0
    assert "setup broke" in json.dumps(result)
    await manager.disconnect_all_servers()


async def test_a_wedged_callback_hits_the_call_timeout(fixtures: dict[str, str]) -> None:
    never = asyncio.Event()

    async def wedged(_request: dict[str, Any]) -> dict[str, Any]:
        await never.wait()
        return {}

    manager = await connected_manager(fixtures, collect=wedged)
    driver = await manager._driver_for_call()  # noqa: SLF001 - reaching the shared driver
    handle = await manager._ensure()  # noqa: SLF001
    with pytest.raises(mcpjam.DriverTimeoutError):
        await driver.call(
            "MCPClientManager.executeTool",
            {"self": {"$handle": handle}, "serverId": "fixture", "toolName": "confirm", "args": {"topic": "tea"}},
            timeout=0.5,
        )


async def test_driver_exit_fails_pending_calls_with_the_tail(fixtures: dict[str, str]) -> None:
    driver = await mcpjam.Driver.start()
    waiting = asyncio.Event()
    never = asyncio.Event()

    async def wedged(_request: dict[str, Any]) -> dict[str, Any]:
        waiting.set()
        await never.wait()
        return {}

    try:
        manager = mcpjam.MCPClientManager(driver=driver)
        await manager.set_mrtr_input_collector("fixture", wedged)
        await manager.connect_to_server(
            "fixture", {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}
        )
        handle = await manager._ensure()  # noqa: SLF001
        pending = asyncio.create_task(
            driver.call(
                "MCPClientManager.executeTool",
                {"self": {"$handle": handle}, "serverId": "fixture", "toolName": "confirm", "args": {"topic": "t"}},
                timeout=None,
            )
        )
        await asyncio.wait_for(waiting.wait(), 10)  # the call is mid-flight, held by the callback
        assert driver._process is not None  # noqa: SLF001
        driver._process.kill()  # noqa: SLF001
        with pytest.raises(mcpjam.DriverExitedError) as raised:
            await asyncio.wait_for(pending, 10)
        assert raised.value is driver.exited
        assert raised.value.stderr_tail == driver.stderr_tail()
        with pytest.raises(mcpjam.DriverExitedError):
            await driver.call("MCPClientManager.new", {})
    finally:
        never.set()
        driver.close()


async def test_protocol_mismatch_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    import mcpjam._runtime.driver as driver_module

    created: list[mcpjam.Driver] = []
    original = driver_module.Driver.__init__

    def recording(self: mcpjam.Driver, **kwargs: Any) -> None:
        original(self, **kwargs)
        created.append(self)

    monkeypatch.setattr(driver_module.Driver, "__init__", recording)
    monkeypatch.setattr(driver_module, "PROTOCOL_VERSION", "999")
    with pytest.raises(mcpjam.ProtocolMismatchError):
        await mcpjam.Driver.start()
    # The failed start cleans up: no Node process or loop thread is left.
    [driver] = created
    assert driver._process is not None and driver._process.returncode is not None  # noqa: SLF001
    assert not driver._thread.is_alive()  # noqa: SLF001


@pytest.mark.skipif(sys.platform == "win32", reason="uses a POSIX shell script as a fake node")
def test_a_too_old_node_is_refused(tmp_path: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    fake = tmp_path / "node"
    fake.write_text("#!/bin/sh\necho v18.19.0\n")
    fake.chmod(0o755)
    monkeypatch.setenv("MCPJAM_NODE_PATH", str(fake))
    with pytest.raises(mcpjam.NodeVersionError, match="needs Node 24"):
        mcpjam.Driver.start_sync()
    assert os.environ["MCPJAM_NODE_PATH"] == str(fake)
