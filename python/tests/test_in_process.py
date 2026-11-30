"""In-process servers: monkeypatch, loop placement, and the guard."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest

import mcpjam
import server_under_test
from conftest import runner_config
from mcpjam import in_process, sync_api
from mcpjam._runtime import remote
from mcpjam.in_process import (
    TOKEN_HEADER,
    InProcessServer,
    InProcessServerError,
    serve_in_process,
    serve_in_process_sync,
)

#: Leaving a block waits at most uvicorn's graceful shutdown (3 s) plus slack.
LEAVE_LIMIT = 20


def _text(result: dict[str, Any]) -> str:
    return result["content"][0]["text"]


async def test_monkeypatch_inside_the_server_changes_what_the_driver_sees(monkeypatch: pytest.MonkeyPatch) -> None:
    async with serve_in_process(server_under_test.mcp) as server:
        manager = mcpjam.MCPClientManager()
        try:
            await manager.connect_to_server("local", server.config)
            assert _text(await manager.execute_tool("local", "forecast", {"city": "Lima"})) == "sunny in Lima"
            monkeypatch.setattr(server_under_test, "weather", lambda city: f"rain in {city}")
            assert _text(await manager.execute_tool("local", "forecast", {"city": "Lima"})) == "rain in Lima"
        finally:
            await manager.disconnect_all_servers()


def test_monkeypatch_works_from_a_sync_test(monkeypatch: pytest.MonkeyPatch) -> None:
    with serve_in_process_sync(server_under_test.mcp) as server:
        manager = sync_api.MCPClientManager()
        try:
            manager.connect_to_server("local", server.config)
            monkeypatch.setattr(server_under_test, "weather", lambda city: f"snow in {city}")
            assert _text(manager.execute_tool("local", "forecast", {"city": "Quito"})) == "snow in Quito"
        finally:
            manager.disconnect_all_servers()


@pytest.fixture
async def loop_bound(fixtures: dict[str, str]) -> AsyncIterator[dict[str, Any]]:
    """Objects bound to this test's loop, as a real fixture would create them."""
    future: asyncio.Future[str] = asyncio.get_running_loop().create_future()
    future.set_result("from-fixture")
    async with httpx.AsyncClient() as client:
        url = f"{fixtures['mcpjam']}/__calls"
        await client.get(url)  # pools a connection on this loop
        server_under_test.shared.update(lock=asyncio.Lock(), future=future, client=client, url=url)
        yield server_under_test.shared
        server_under_test.shared.clear()


async def test_fixture_objects_work_in_the_server_and_in_async_callbacks(
    fixtures: dict[str, str], loop_bound: dict[str, Any]
) -> None:
    test_loop = asyncio.get_running_loop()
    async with serve_in_process(server_under_test.mcp) as server:
        manager = mcpjam.MCPClientManager()
        try:
            await manager.connect_to_server("local", server.config)
            runner = mcpjam.HostRunner(runner_config(fixtures, await manager.get_tools(), manager))
            seen: list[str] = []

            async def execute(executor: mcpjam.HostExecutor, _context: mcpjam.EvalExecutionContext) -> None:
                assert asyncio.get_running_loop() is test_loop
                seen.append(await loop_bound["future"])  # bound to this loop: fails anywhere else
                result = await executor.run("please count")
                assert result.has_tool_call("guarded_count")
                seen.append(result.text)

            result = await mcpjam.EvalTest({"id": "count", "name": "count", "execute": execute}).run(
                runner, {"iterations": 2, "concurrency": 2}
            )
            assert result["successes"] == 2, result
            assert seen.count("from-fixture") == 2 and seen.count("counted") == 2
        finally:
            await manager.disconnect_all_servers()


async def test_the_guard_needs_the_token_and_the_bound_host() -> None:
    seen_headers: list[dict[str, str]] = []

    async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] == "lifespan":
            while (await receive())["type"] != "lifespan.shutdown":
                await send({"type": "lifespan.startup.complete"})
            await send({"type": "lifespan.shutdown.complete"})
            return
        seen_headers.append({k.decode(): v.decode() for k, v in scope["headers"]})
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    async with serve_in_process(app) as server, httpx.AsyncClient() as client:
        assert (await client.get(server.url)).status_code == 403
        wrong_host = {TOKEN_HEADER: server.token, "Host": "evil.example"}
        assert (await client.get(server.url, headers=wrong_host)).status_code == 403
        ok = await client.get(server.url, headers={TOKEN_HEADER: server.token})
        assert ok.status_code == 200
    assert len(seen_headers) == 1
    assert TOKEN_HEADER.lower() not in seen_headers[0]


def test_a_server_whose_loop_is_not_running_is_reported() -> None:
    loop = asyncio.new_event_loop()
    serving = serve_in_process(server_under_test.mcp)
    server = loop.run_until_complete(serving.__aenter__())
    try:
        manager = sync_api.MCPClientManager()
        with pytest.raises(InProcessServerError, match="loop_scope"):
            manager.connect_to_server("local", server.config)
    finally:
        loop.run_until_complete(serving.__aexit__(None, None, None))
        loop.close()


def official_sdk_server() -> Any:
    """The official MCP SDK's server class (``MCPServer``, FastMCP's successor)."""
    from mcp.server.mcpserver import MCPServer

    server = MCPServer("official-sdk")

    @server.tool()
    def shout(text: str) -> str:
        return text.upper()

    return server


async def test_an_official_sdk_server_and_its_bare_asgi_app_serve_in_process() -> None:
    for app in (official_sdk_server(), official_sdk_server().streamable_http_app()):
        async with serve_in_process(app) as server:
            manager = mcpjam.MCPClientManager()
            try:
                await manager.connect_to_server("official", server.config)
                assert _text(await manager.execute_tool("official", "shout", {"text": "hi"})) == "HI"
            finally:
                await manager.disconnect_all_servers()


def test_an_official_sdk_server_serves_from_a_sync_test() -> None:
    with serve_in_process_sync(official_sdk_server()) as server:
        assert server.loop is not None and not server.loop.is_closed()
        manager = sync_api.MCPClientManager()
        try:
            manager.connect_to_server("official", server.config)
            assert _text(manager.execute_tool("official", "shout", {"text": "hey"})) == "HEY"
        finally:
            manager.disconnect_all_servers()


def lifespan_app(events: list[str], *, fail: bool = False) -> Any:
    """A bare ASGI app that records its lifespan, or fails to start."""

    async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "lifespan":
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return
        while True:
            message = await receive()
            if message["type"] == "lifespan.startup":
                if fail:
                    await send({"type": "lifespan.startup.failed", "message": "no database"})
                    return
                events.append("startup")
                await send({"type": "lifespan.startup.complete"})
            else:
                events.append("shutdown")
                await send({"type": "lifespan.shutdown.complete"})
                return

    return app


async def test_lifespan_starts_with_the_server_and_shuts_down_with_it() -> None:
    events: list[str] = []
    async with serve_in_process(lifespan_app(events)):
        assert events == ["startup"]
    assert events == ["startup", "shutdown"]


def test_lifespan_runs_on_the_server_thread_in_sync_code() -> None:
    events: list[str] = []
    with serve_in_process_sync(lifespan_app(events)):
        assert events == ["startup"]
    assert events == ["startup", "shutdown"]


async def test_a_failed_lifespan_startup_raises() -> None:
    with pytest.raises(InProcessServerError, match="lifespan startup failed"):
        async with serve_in_process(lifespan_app([], fail=True)):
            pass


def test_a_failed_lifespan_startup_raises_in_sync_code() -> None:
    with pytest.raises(InProcessServerError, match="lifespan startup failed"):
        with serve_in_process_sync(lifespan_app([], fail=True)):
            pass


class LegacyFastMCP:
    """The official 1.x SDK's FastMCP: ``streamable_http_app()`` takes no
    arguments and serves ``settings.streamable_http_path``."""

    class settings:  # noqa: N801 - mirrors the SDK's attribute
        streamable_http_path = "/legacy"

    def streamable_http_app(self) -> Any:
        return server_under_test.mcp.http_app(path=self.settings.streamable_http_path)


async def test_a_1x_sdk_server_serves_on_its_own_path() -> None:
    async with serve_in_process(LegacyFastMCP()) as server:
        assert server.url.endswith("/legacy")
        manager = mcpjam.MCPClientManager()
        try:
            await manager.connect_to_server("legacy", server.config)
            assert _text(await manager.execute_tool("legacy", "forecast", {"city": "Lima"})) == "sunny in Lima"
        finally:
            await manager.disconnect_all_servers()


async def test_an_app_without_lifespan_support_still_serves() -> None:
    async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            raise RuntimeError("this app doesn't speak lifespan")
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async with serve_in_process(app) as server, httpx.AsyncClient() as client:
        assert (await client.get(server.url, headers={TOKEN_HEADER: server.token})).status_code == 204


def stalling_app(stage: str) -> Any:
    """A bare ASGI app whose lifespan ``stage`` (startup or shutdown) never completes."""

    async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "lifespan":
            await send({"type": "http.response.start", "status": 204, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return
        while True:
            message = await receive()
            if message["type"] == f"lifespan.{stage}":
                await asyncio.Event().wait()
            await send({"type": f"{message['type']}.complete"})
            if message["type"] == "lifespan.shutdown":
                return

    return app


@pytest.fixture
def quick_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(in_process, "_START_TIMEOUT", 0.5)
    monkeypatch.setattr(in_process, "_THREAD_STOP", 1)


@pytest.mark.usefixtures("quick_limits")
async def test_a_stalled_startup_is_cancelled_and_raises() -> None:
    started = time.monotonic()
    with pytest.raises(InProcessServerError, match="didn't start"):
        async with serve_in_process(stalling_app("startup")):
            pass
    assert time.monotonic() - started < 5


@pytest.mark.usefixtures("quick_limits")
def test_a_stalled_startup_is_cancelled_and_raises_in_sync_code() -> None:
    started = time.monotonic()
    with pytest.raises(InProcessServerError, match="didn't start"):
        with serve_in_process_sync(stalling_app("startup")):
            pass
    assert time.monotonic() - started < 10


@pytest.mark.usefixtures("quick_limits")
async def test_a_stalled_shutdown_is_cancelled_and_raises() -> None:
    started = time.monotonic()
    with pytest.raises(InProcessServerError, match="didn't stop"):
        async with serve_in_process(stalling_app("shutdown")):
            pass
    assert time.monotonic() - started < 10


@pytest.mark.usefixtures("quick_limits")
def test_a_stalled_shutdown_is_cancelled_and_raises_in_sync_code() -> None:
    started = time.monotonic()
    with pytest.raises(InProcessServerError, match="didn't stop"):
        with serve_in_process_sync(stalling_app("shutdown")):
            pass
    assert time.monotonic() - started < 15


def _initialize(server: InProcessServer) -> tuple[dict[str, Any], dict[str, str]]:
    """An initialize request, and headers for an MCP session on ``server``."""
    request = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "0"}},
    }
    return request, {TOKEN_HEADER: server.token, "Accept": "application/json, text/event-stream"}


def _stream_headers(headers: dict[str, str], session_id: str | None) -> dict[str, str]:
    session = {"mcp-session-id": session_id} if session_id else {}
    return {**headers, **session, "mcp-protocol-version": "2025-06-18", "Accept": "text/event-stream"}


async def test_leaving_the_block_while_a_client_holds_an_sse_stream_returns() -> None:
    async with httpx.AsyncClient(timeout=None) as client, contextlib.AsyncExitStack() as streams:

        async def serve_and_leave() -> None:
            async with serve_in_process(server_under_test.mcp) as server:
                request, headers = _initialize(server)
                initialized = await client.post(server.url, json=request, headers=headers)
                stream_headers = _stream_headers(headers, initialized.headers.get("mcp-session-id"))
                notify = {"jsonrpc": "2.0", "method": "notifications/initialized"}
                await client.post(server.url, json=notify, headers={**stream_headers, "Accept": headers["Accept"]})
                stream = await streams.enter_async_context(client.stream("GET", server.url, headers=stream_headers))
                assert stream.status_code == 200
                # Leave with the stream still open.

        started = time.monotonic()
        await asyncio.wait_for(serve_and_leave(), LEAVE_LIMIT * 2)
        assert time.monotonic() - started < LEAVE_LIMIT


def test_leaving_the_sync_block_while_a_client_holds_an_sse_stream_returns() -> None:
    with httpx.Client(timeout=None) as client, contextlib.ExitStack() as streams:
        started = time.monotonic()
        with serve_in_process_sync(server_under_test.mcp) as server:
            request, headers = _initialize(server)
            initialized = client.post(server.url, json=request, headers=headers)
            stream_headers = _stream_headers(headers, initialized.headers.get("mcp-session-id"))
            notify = {"jsonrpc": "2.0", "method": "notifications/initialized"}
            client.post(server.url, json=notify, headers={**stream_headers, "Accept": headers["Accept"]})
            stream = streams.enter_context(client.stream("GET", server.url, headers=stream_headers))
            assert stream.status_code == 200
        assert time.monotonic() - started < LEAVE_LIMIT


async def test_the_sync_api_refuses_a_thread_whose_loop_is_running() -> None:
    # Blocking here would stall this loop, and a server on it could never answer.
    mcpjam.close()
    with pytest.raises(mcpjam.SyncCallInLoopError, match="await the call"):
        sync_api.MCPClientManager()
    assert remote._default is None  # noqa: SLF001 - refused before a driver started
    manager = await asyncio.to_thread(sync_api.MCPClientManager)
    with pytest.raises(mcpjam.SyncCallInLoopError, match="await the call"):
        manager.get_tools()
