"""Serve a Python MCP server inside the test process.

The driver reaches the server over a private ``127.0.0.1`` port, so fakes,
``monkeypatch`` and breakpoints inside the server keep working. Requests
must carry a per-server token in ``X-MCPJam-Test-Token`` and name the bound
address as ``Host``; the guard strips the token before the server sees it.

In async code the server runs on the loop that starts it, so it can use
objects a fixture created on that loop. ``serve_in_process_sync`` runs it on
a thread with its own loop.
"""

from __future__ import annotations

import asyncio
import contextlib
import secrets
import socket
import threading
from collections.abc import AsyncGenerator, Generator
from dataclasses import dataclass, field
from typing import Any, cast

import uvicorn

from ._runtime import driver as _driver
from ._runtime.errors import MCPJamError

TOKEN_HEADER = "X-MCPJam-Test-Token"
_TOKEN_KEY = TOKEN_HEADER.lower().encode()
#: Seconds uvicorn waits for open connections before closing them. A
#: connected driver holds an SSE stream open, so without a limit leaving the
#: block would wait for the client forever.
_GRACEFUL_SHUTDOWN = 3
#: Seconds the sync variant waits for its server thread to stop.
_THREAD_STOP = 15

ASGIApp = Any


class InProcessServerError(MCPJamError):
    """An in-process server can't answer: its event loop isn't running."""


@dataclass
class InProcessServer:
    """A running in-process server. Pass ``config`` to ``connect_to_server``."""

    url: str
    token: str
    loop: asyncio.AbstractEventLoop | None = field(repr=False)
    config: dict[str, Any] = field(init=False)

    def __post_init__(self) -> None:
        self.config = {"url": self.url, "request_init": {"headers": {TOKEN_HEADER: self.token}}}


class _Guard:
    """Checks the token and Host header, then strips the token."""

    def __init__(self, app: ASGIApp, token: str) -> None:
        self.app = app
        self.token = token.encode()
        self.host = b""

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] in ("http", "websocket"):
            headers = cast(list[tuple[bytes, bytes]], scope["headers"])
            token = next((value for key, value in headers if key == _TOKEN_KEY), None)
            host = next((value for key, value in headers if key == b"host"), None)
            if token is None or not secrets.compare_digest(token, self.token) or host != self.host:
                await _reject(send, scope)
                return
            scope = {**scope, "headers": [(key, value) for key, value in headers if key != _TOKEN_KEY]}
        await self.app(scope, receive, send)


async def _reject(send: Any, scope: dict[str, Any]) -> None:
    if scope["type"] == "websocket":
        await send({"type": "websocket.close", "code": 1008})
        return
    body = b"This server only answers the mcpjam driver that started it."
    await send({"type": "http.response.start", "status": 403, "headers": [(b"content-type", b"text/plain")]})
    await send({"type": "http.response.body", "body": body})


class _Server(uvicorn.Server):
    @contextlib.contextmanager
    def capture_signals(self) -> Generator[None, None, None]:
        # A test process owns its signals; the server must not take Ctrl-C.
        yield


def _asgi_app(app: Any, path: str) -> ASGIApp:
    """An ASGI app for a FastMCP server, an official-SDK ``MCPServer``, or any ASGI app."""
    if hasattr(app, "http_app"):
        return app.http_app(path=path)
    if hasattr(app, "streamable_http_app"):
        return app.streamable_http_app(streamable_http_path=path)
    if callable(app):
        return app
    raise TypeError(f"{type(app).__name__} isn't an MCP server or an ASGI app.")


def _prepare(app: Any, path: str) -> tuple[_Server, socket.socket, InProcessServer, _Guard]:
    token = secrets.token_urlsafe(24)
    guard = _Guard(_asgi_app(app, path), token)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    guard.host = f"127.0.0.1:{port}".encode()
    config = uvicorn.Config(
        guard,
        lifespan="on",
        log_level="warning",
        access_log=False,
        timeout_graceful_shutdown=_GRACEFUL_SHUTDOWN,
    )
    server = _Server(config)
    info = InProcessServer(url=f"http://127.0.0.1:{port}{path}", token=token, loop=None)
    return server, sock, info, guard


_STARTUP_FAILED = "The in-process server stopped while starting: its lifespan startup failed (see the log above)."


async def _serve(server: _Server, sock: socket.socket) -> None:
    try:
        await server.serve(sockets=[sock])
    except SystemExit:
        # uvicorn exits the process when lifespan startup fails; in a test
        # process that must be an error, and asyncio would re-raise a
        # SystemExit through the test's event loop.
        raise InProcessServerError(_STARTUP_FAILED) from None


async def _wait_started(server: _Server, task: asyncio.Future[Any]) -> None:
    for _ in range(1000):
        if server.started:
            return
        if task.done():
            task.result()
            raise InProcessServerError(_STARTUP_FAILED)
        await asyncio.sleep(0.01)
    raise InProcessServerError("The in-process server didn't start within 10 s.")


@contextlib.asynccontextmanager
async def serve_in_process(app: Any, *, path: str = "/mcp") -> AsyncGenerator[InProcessServer, None]:
    """Serves ``app`` on this event loop until the block exits."""
    server, sock, info, _guard = _prepare(app, path)
    loop = asyncio.get_running_loop()
    info.loop = loop

    def check_loop() -> None:
        # Every mcpjam call is checked while the server is open, not only
        # calls naming its URL: EvalSuite.run, HostRunner.run and the like
        # reach it through whatever manager they were given.
        current = asyncio.get_running_loop() if _in_loop() else None
        if current is not loop and not loop.is_running():
            raise InProcessServerError(
                f"The in-process server at {info.url} runs on an event loop that isn't running now, "
                "so it can't answer, and while it's open every mcpjam call is refused, since a run can "
                "reach it through any manager. It was probably started in a fixture with a wider "
                "loop_scope than this test: start it in the test, or give the test the same loop_scope "
                '(pytest.mark.asyncio(loop_scope="session")).'
            )

    task = asyncio.ensure_future(_serve(server, sock))
    _driver.preflight_checks.append(check_loop)
    try:
        await _wait_started(server, task)
        yield info
    finally:
        _driver.preflight_checks.remove(check_loop)
        server.should_exit = True
        # A failed start was already raised by `_wait_started`.
        with contextlib.suppress(asyncio.CancelledError, InProcessServerError):
            await task


@contextlib.contextmanager
def serve_in_process_sync(app: Any, *, path: str = "/mcp") -> Generator[InProcessServer, None, None]:
    """Serves ``app`` on a dedicated thread, for sync tests."""
    server, sock, info, _guard = _prepare(app, path)
    loop = asyncio.new_event_loop()
    info.loop = loop
    started = threading.Event()
    failure: list[BaseException] = []

    async def run() -> None:
        task = asyncio.ensure_future(_serve(server, sock))
        try:
            await _wait_started(server, task)
        except BaseException as error:  # noqa: BLE001 - reported to the starting thread
            failure.append(error)
            server.should_exit = True
            # The starting thread raises it; awaiting here only lets the task finish.
            with contextlib.suppress(Exception, asyncio.CancelledError):
                await task
            return
        finally:
            started.set()
        await task

    thread = threading.Thread(target=lambda: loop.run_until_complete(run()), name="mcpjam-in-process", daemon=True)
    thread.start()
    if not started.wait(15):
        server.should_exit = True
        raise InProcessServerError("The in-process server didn't start within 15 s.")
    if failure:
        thread.join(15)
        raise failure[0]
    try:
        yield info
    finally:
        server.should_exit = True
        thread.join(_THREAD_STOP)
        if thread.is_alive():
            # Closing a running loop raises; leave it to its daemon thread.
            raise InProcessServerError(f"The in-process server at {info.url} didn't stop within {_THREAD_STOP} s.")
        loop.close()


def _in_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True
