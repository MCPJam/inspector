"""``auth_provider`` and ``on_unauthorized`` against an in-process server that
accepts only the bearer tokens in ``accepted``."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Iterator
from typing import Any

import pytest

import mcpjam
import server_under_test
from conftest import runner_config
from mcpjam import sync_api
from mcpjam.in_process import serve_in_process_sync


class BearerProtected:
    """The FastMCP test server behind a bearer check that answers 401."""

    def __init__(self, accepted: set[str]) -> None:
        self.accepted = accepted
        self.seen: list[str] = []

    def http_app(self, path: str) -> Any:
        inner = server_under_test.mcp.http_app(path=path)

        async def guarded(scope: dict[str, Any], receive: Any, send: Any) -> None:
            if scope["type"] == "http":
                header = dict(scope["headers"]).get(b"authorization", b"").decode()
                token = header.removeprefix("Bearer ")
                self.seen.append(token)
                if token not in self.accepted:
                    await send({"type": "http.response.start", "status": 401, "headers": []})
                    await send({"type": "http.response.body", "body": b"unauthorized"})
                    return
            await inner(scope, receive, send)

        return guarded


@pytest.fixture
def protected() -> Iterator[tuple[BearerProtected, dict[str, Any]]]:
    app = BearerProtected({"good-token"})
    with serve_in_process_sync(app) as server:
        yield app, dict(server.config)


class Provider:
    """A sync OAuth provider whose token is already issued."""

    redirect_url = "http://localhost/callback"
    client_metadata = {"redirect_uris": ["http://localhost/callback"], "client_name": "tests"}

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.in_flight = 0
        self.waiting_when_asked: list[int] = []
        self.threads: set[int] = set()

    def tokens(self) -> dict[str, str]:
        with self.lock:
            self.waiting_when_asked.append(self.in_flight)
        self.threads.add(threading.get_ident())
        return {"access_token": "good-token", "token_type": "Bearer"}

    def save_tokens(self, tokens: dict[str, Any]) -> None:
        raise AssertionError(f"no new tokens expected: {tokens}")

    def client_information(self) -> None:
        return None

    def redirect_to_authorization(self, authorization_url: str) -> None:
        raise AssertionError(f"no authorization expected: {authorization_url}")

    def save_code_verifier(self, code_verifier: str) -> None:
        pass

    def code_verifier(self) -> str:
        return "verifier"


def test_a_sync_auth_provider_answers_while_five_sync_executes_wait(
    fixtures: dict[str, str], protected: tuple[BearerProtected, dict[str, Any]]
) -> None:
    app, config = protected
    provider = Provider()
    manager = sync_api.MCPClientManager()
    manager.connect_to_server("authed", {**config, "auth_provider": provider})
    runner = sync_api.HostRunner(runner_config(fixtures, manager.get_tools(), manager))
    asked_before_suite = len(provider.waiting_when_asked)

    def execute(executor: sync_api.HostExecutor, _context: sync_api.EvalExecutionContext) -> None:
        with provider.lock:
            provider.in_flight += 1
        try:
            assert executor.run("forecast please").has_tool_call("forecast")
        finally:
            with provider.lock:
                provider.in_flight -= 1

    suite = sync_api.EvalSuite({"name": "auth-provider"})
    suite.add(sync_api.EvalTest({"id": "forecast", "name": "forecast", "execute": execute}))
    result = suite.run(runner, {"iterations": 5, "concurrency": 5})
    assert result["aggregate"]["successes"] == 5
    during_suite = provider.waiting_when_asked[asked_before_suite:]
    assert during_suite and max(during_suite) >= 2  # asked while other executes waited
    assert threading.get_ident() not in provider.threads
    assert set(app.seen) == {"good-token"}
    manager.disconnect_all_servers()


def test_on_unauthorized_replaces_a_revoked_token(protected: tuple[BearerProtected, dict[str, Any]]) -> None:
    app, config = protected
    app.accepted.add("old-token")
    refreshes: list[dict[str, Any]] = []

    def on_unauthorized(args: dict[str, Any]) -> dict[str, str]:
        refreshes.append(args)
        return {"access_token": "good-token"}

    manager = sync_api.MCPClientManager()
    manager.connect_to_server("authed", {**config, "access_token": "old-token", "on_unauthorized": on_unauthorized})
    app.accepted.discard("old-token")
    result = manager.execute_tool("authed", "forecast", {"city": "Quito"})
    assert result["content"][0]["text"] == "sunny in Quito"
    assert [args["serverId"] for args in refreshes] == ["authed"]
    assert app.seen[-1] == "good-token"
    manager.disconnect_all_servers()


def test_a_typed_config_refreshes_with_a_snake_case_answer(protected: tuple[BearerProtected, dict[str, Any]]) -> None:
    app, config = protected
    app.accepted.add("old-token")

    def on_unauthorized(_args: dict[str, Any]) -> dict[str, str]:
        return {"access_token": "good-token"}

    typed = mcpjam.HttpServerConfig.model_validate(
        {**config, "access_token": "old-token", "on_unauthorized": on_unauthorized}
    )
    manager = sync_api.MCPClientManager()
    manager.connect_to_server("authed", typed)
    app.accepted.discard("old-token")
    try:
        result = manager.execute_tool("authed", "forecast", {"city": "Quito"})
        assert result["content"][0]["text"] == "sunny in Quito"
        assert app.seen[-1] == "good-token"
    finally:
        manager.disconnect_all_servers()


def test_an_auth_provider_missing_a_method_is_refused() -> None:
    class Partial:
        client_metadata = {"redirect_uris": []}

        def tokens(self) -> None:
            return None

    with pytest.raises(TypeError, match="save_tokens"):
        sync_api.MCPClientManager().connect_to_server(
            "x", {"url": "http://127.0.0.1:9/mcp", "auth_provider": Partial()}
        )


async def test_async_provider_methods_run_on_the_callers_loop(
    protected: tuple[BearerProtected, dict[str, Any]],
) -> None:
    _app, config = protected
    loop = asyncio.get_running_loop()
    loops: list[bool] = []

    class AsyncProvider(Provider):
        async def tokens(self) -> dict[str, str]:
            loops.append(asyncio.get_running_loop() is loop)
            return {"access_token": "good-token", "token_type": "Bearer"}

    manager = mcpjam.MCPClientManager()
    await manager.connect_to_server("authed", {**config, "auth_provider": AsyncProvider()})
    result = await manager.execute_tool("authed", "forecast", {"city": "Cusco"})
    assert result["content"][0]["text"] == "sunny in Cusco"
    assert loops and all(loops)
    await manager.disconnect_all_servers()
