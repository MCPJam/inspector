"""The driver connection's failure paths, handle releases and call timeouts."""

from __future__ import annotations

import asyncio
import gc
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

import mcpjam
from mcpjam._runtime import driver as driver_module
from mcpjam._runtime import remote

# Answers the handshake, then misbehaves as FAKE_DRIVER_MODE says.
FAKE_DRIVER = """
import { createInterface } from "node:readline";
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "driver.hello") {
    reply(message.id, { protocolVersion: "1", sdkVersion: "0.0.0", nodeVersion: process.versions.node });
  } else if (process.env.FAKE_DRIVER_MODE === "bad-line") {
    process.stdout.write("this is not JSON-RPC\\n");
    reply(message.id, null);
  } else if (process.env.FAKE_DRIVER_MODE === "secret-array") {
    process.stdout.write(JSON.stringify(["Authorization: Bearer sk_line_secret"]) + "\\n");
  } else if (process.env.FAKE_DRIVER_MODE === "split-stderr") {
    // A token split across two writes, so across two reads.
    process.stderr.write("fixture stderr: Authorization: Bea");
    setTimeout(() => process.stderr.write("rer split456secret\\n"), 100);
  } else {
    // Never answers; leaves output on stderr, as a driver about to die might.
    process.stderr.write("fixture stderr: Authorization: Bearer abc123secret\\n");
  }
});
"""


@pytest.fixture
def fake_driver(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[str], None]:
    script = tmp_path / "fake-driver.mjs"
    script.write_text(FAKE_DRIVER)

    def use(mode: str) -> None:
        monkeypatch.setenv("MCPJAM_DRIVER_PATH", str(script))
        monkeypatch.setenv("FAKE_DRIVER_MODE", mode)

    return use


async def until(check: Callable[[], bool], seconds: float = 5.0) -> None:
    deadline = time.monotonic() + seconds
    while not check():
        if time.monotonic() > deadline:
            raise AssertionError("timed out waiting for the condition")
        await asyncio.sleep(0.02)


async def test_a_line_that_isnt_json_rpc_fails_calls_at_once(fake_driver: Callable[[str], None]) -> None:
    fake_driver("bad-line")
    driver = await mcpjam.Driver.start()
    try:
        started = time.monotonic()
        with pytest.raises(mcpjam.DriverProtocolError, match="broke the protocol") as raised:
            await driver.call("Fake.method", {}, timeout=30)
        assert time.monotonic() - started < 10
        assert driver.exited is raised.value
        assert driver._process is not None and driver._process.returncode is not None  # noqa: SLF001
        with pytest.raises(mcpjam.DriverProtocolError):
            await driver.call("Fake.method", {})
    finally:
        driver.close()


async def test_a_killed_driver_fails_the_pending_call_with_its_tail(fake_driver: Callable[[str], None]) -> None:
    fake_driver("silent")
    driver = await mcpjam.Driver.start()
    try:
        pending = asyncio.create_task(driver.call("Fake.method", {}, timeout=None))
        await until(lambda: "fixture stderr" in driver.stderr_tail())
        assert driver._process is not None  # noqa: SLF001
        driver._process.kill()  # noqa: SLF001
        with pytest.raises(mcpjam.DriverExitedError) as raised:
            await pending
        assert "fixture stderr" in raised.value.stderr_tail
        assert "abc123secret" not in raised.value.stderr_tail
    finally:
        driver.close()


async def test_a_protocol_error_leaves_the_lines_text_out(fake_driver: Callable[[str], None]) -> None:
    fake_driver("secret-array")
    driver = await mcpjam.Driver.start()
    try:
        with pytest.raises(mcpjam.DriverProtocolError) as raised:
            await driver.call("Fake.method", {}, timeout=30)
        assert "a JSON list" in str(raised.value)
        assert "sk_line_secret" not in str(raised.value)
    finally:
        driver.close()


async def test_forwarded_stderr_is_redacted_across_reads(
    fake_driver: Callable[[str], None], capsys: pytest.CaptureFixture[str]
) -> None:
    fake_driver("split-stderr")
    driver = await mcpjam.Driver.start()
    try:
        pending = asyncio.create_task(driver.call("Fake.method", {}, timeout=None))
        await until(lambda: "split456secret" in driver._tail.decode())  # noqa: SLF001
        await until(lambda: not driver._forward)  # noqa: SLF001
        assert driver._process is not None  # noqa: SLF001
        driver._process.kill()  # noqa: SLF001
        with pytest.raises(mcpjam.DriverExitedError):
            await pending
    finally:
        driver.close()
    forwarded = capsys.readouterr().err
    assert "fixture stderr: Authorization: [REDACTED]" in forwarded
    assert "split456secret" not in forwarded


async def test_a_cancelled_async_callback_still_answers_the_driver(monkeypatch: pytest.MonkeyPatch) -> None:
    driver = mcpjam.Driver()
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(driver, "_send", sent.append)

    async def cancelled() -> None:
        raise asyncio.CancelledError

    ref = driver.callbacks.register(cancelled)
    driver._thread.start()  # noqa: SLF001
    try:
        message = {"jsonrpc": "2.0", "id": 7, "method": "callback.invoke", "params": {"callbackId": ref["$callback"]}}
        answered = asyncio.run_coroutine_threadsafe(driver._answer(message), driver._loop)  # noqa: SLF001
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wrap_future(answered)
        assert sent == [
            {
                "jsonrpc": "2.0",
                "id": 7,
                "error": {"code": -32012, "message": "The callback was cancelled.", "data": {"name": "CancelledError"}},
            }
        ]
    finally:
        driver._loop.call_soon_threadsafe(driver._loop.stop)  # noqa: SLF001
        driver._thread.join(5)  # noqa: SLF001
        driver._loop.close()  # noqa: SLF001
        driver.callbacks.close()


def test_a_cut_tail_drops_its_partial_first_line() -> None:
    driver = mcpjam.Driver()
    try:
        driver._tail = bytearray(b"abc123secret\nnext: Authorization: Bearer xyz789\n")  # noqa: SLF001
        driver._tail_cut = True  # noqa: SLF001
        tail = driver.stderr_tail()
        assert "abc123secret" not in tail
        assert tail.startswith("next: Authorization: [REDACTED]")
    finally:
        driver._loop.close()  # noqa: SLF001


async def test_an_exited_default_driver_is_closed_before_it_is_replaced() -> None:
    first = await remote.default_driver()
    assert first._process is not None  # noqa: SLF001
    first._process.kill()  # noqa: SLF001
    await until(lambda: first.exited is not None)
    second = await remote.default_driver()
    assert second is not first
    assert not first._thread.is_alive()  # noqa: SLF001


async def released(driver: mcpjam.Driver, handle: str) -> None:
    """Waits until the driver no longer knows ``handle``."""
    deadline = time.monotonic() + 5
    while True:
        try:
            await driver.call("MCPClientManager.listServers", {"self": {"$handle": handle}})
        except mcpjam.HandleNotFoundError:
            return
        if time.monotonic() > deadline:
            raise AssertionError(f"{handle} was never released")
        await asyncio.sleep(0.05)


async def test_a_collected_object_releases_its_handle_and_callbacks() -> None:
    driver = await mcpjam.Driver.start()
    try:
        manager = mcpjam.MCPClientManager(driver=driver)
        await manager.set_mrtr_input_collector("fixture", lambda _request: {})
        handle = await manager._ensure()  # noqa: SLF001
        assert len(driver.callbacks._entries) == 1
        del manager
        gc.collect()
        await until(lambda: len(driver.callbacks._entries) == 0)
        await released(driver, handle)
    finally:
        driver.close()


async def test_a_constructor_callback_goes_with_its_object() -> None:
    driver = await mcpjam.Driver.start()
    try:

        async def execute(_executor: mcpjam.HostExecutor, _context: mcpjam.EvalExecutionContext) -> None:
            return None

        test = mcpjam.EvalTest({"id": "t", "name": "t", "execute": execute}, driver=driver)
        await test._ensure()  # noqa: SLF001
        assert len(driver.callbacks._entries) == 1
        del test
        gc.collect()
        await until(lambda: len(driver.callbacks._entries) == 0)
    finally:
        driver.close()


async def test_a_handle_two_objects_share_stays_until_both_go() -> None:
    driver = await mcpjam.Driver.start()
    try:
        manager = mcpjam.MCPClientManager(driver=driver)
        handle = await manager._ensure()  # noqa: SLF001
        alias = mcpjam.MCPClientManager(driver=driver)
        alias._handle = handle  # noqa: SLF001
        alias._attach()  # noqa: SLF001
        del alias
        gc.collect()
        await asyncio.sleep(0.2)
        assert await manager.list_servers() == []
        del manager
        gc.collect()
        await released(driver, handle)
    finally:
        driver.close()


async def test_eval_runs_wait_without_a_cap_unless_given_one(
    fixtures: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from conftest import runner_config

    seen: dict[str, list[object]] = {}
    original = driver_module.Driver.call

    async def spy(self: mcpjam.Driver, method: str, params: dict[str, Any], *, timeout: object = ...) -> Any:
        seen.setdefault(method, []).append(timeout)
        return await original(self, method, params, timeout=timeout)

    monkeypatch.setattr(driver_module.Driver, "call", spy)
    manager = mcpjam.MCPClientManager()
    await manager.connect_to_server("fixture", {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28"})
    runner = mcpjam.HostRunner(runner_config(fixtures, await manager.get_tools(), manager))

    async def execute(executor: mcpjam.HostExecutor, _context: mcpjam.EvalExecutionContext) -> None:
        await executor.run("hello")
        with mcpjam.call_timeout(42):
            await executor.run("hello")

    test = mcpjam.EvalTest({"id": "t", "name": "t", "execute": execute, "billable_steps": 2})
    await test.run(runner, {"iterations": 1})
    with mcpjam.call_timeout(600):
        await test.run(runner, {"iterations": 1})
    assert seen["EvalTest.run"] == [None, 600]
    # A prompt run keeps the driver's default unless the call says otherwise.
    assert seen["HostExecutor.run"] == [..., 42, ..., 42]
    await manager.disconnect_all_servers()


async def test_engine_functions_honor_call_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[object] = []
    original = driver_module.Driver.call

    async def spy(self: mcpjam.Driver, method: str, params: dict[str, Any], *, timeout: object = ...) -> Any:
        seen.append(timeout)
        return await original(self, method, params, timeout=timeout)

    monkeypatch.setattr(driver_module.Driver, "call", spy)
    with mcpjam.call_timeout(42):
        await remote.call_function("parseLLMString", {"llmString": "openai/gpt-5-mini"})
    assert seen == [42]
