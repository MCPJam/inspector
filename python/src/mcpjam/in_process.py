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
import inspect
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
#: How long a server may take to start, lifespan startup included.
_START_TIMEOUT = 10.0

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


def _asgi_app(app: Any, path: str) -> tuple[ASGIApp, str]:
    """An ASGI app for a FastMCP server, an official-SDK ``MCPServer``, or any
    ASGI app, and the path it serves MCP on."""
    if hasattr(app, "http_app"):
        return app.http_app(path=path), path
    if hasattr(app, "streamable_http_app"):
        if "streamable_http_path" in inspect.signature(app.streamable_http_app).parameters:
            return app.streamable_http_app(streamable_http_path=path), path
        # The 1.x SDK's FastMCP takes no arguments and serves its own configured path.
        return app.streamable_http_app(), str(app.settings.streamable_http_path)
    if callable(app):
        return app, path
    raise TypeError(f"{type(app).__name__} isn't an MCP server or an ASGI app.")


def _prepare(app: Any, path: str) -> tuple[_Server, socket.socket, InProcessServer, _Guard]:
    token = secrets.token_urlsafe(24)
    asgi, path = _asgi_app(app, path)
    guard = _Guard(asgi, token)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    guard.host = f"127.0.0.1:{port}".encode()
    config = uvicorn.Config(
        guard,
        # An app without lifespan support still serves.
        lifespan="auto",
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
    deadline = asyncio.get_running_loop().time() + _START_TIMEOUT
    while asyncio.get_running_loop().time() < deadline:
        if server.started:
            return
        if task.done():
            task.result()
            raise InProcessServerError(_STARTUP_FAILED)
        await asyncio.sleep(0.01)
    raise InProcessServerError(f"The in-process server didn't start within {_START_TIMEOUT:g} s.")


async def _stop(server: _Server, task: asyncio.Future[Any], url: str) -> None:
    """Stops the server, cancelling it when it doesn't stop in time: uvicorn
    checks ``should_exit`` only between lifespan steps, so a stalled startup
    or shutdown would otherwise never return."""
    server.should_exit = True
    if not server.started:
        task.cancel()
    done, _ = await asyncio.wait({task}, timeout=_THREAD_STOP)
    if not done:
        task.cancel()
    with contextlib.suppress(asyncio.CancelledError, InProcessServerError):
        await task
    if not done:
        raise InProcessServerError(f"The in-process server at {url} didn't stop within {_THREAD_STOP} s.")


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
        try:
            # A failed start was already raised by `_wait_started`.
            await _stop(server, task, info.url)
        finally:
            sock.close()


@contextlib.contextmanager
def serve_in_process_sync(app: Any, *, path: str = "/mcp") -> Generator[InProcessServer, None, None]:
    """Serves ``app`` on a dedicated thread, for sync tests."""
    server, sock, info, _guard = _prepare(app, path)
    loop = asyncio.new_event_loop()
    info.loop = loop
    started = threading.Event()
    failure: list[BaseException] = []
    stopped: list[BaseException] = []

    async def run() -> None:
        task = asyncio.ensure_future(_serve(server, sock))
        try:
            await _wait_started(server, task)
        except BaseException as error:  # noqa: BLE001 - reported to the starting thread
            failure.append(error)
            # The start's own error is what the starting thread raises.
            with contextlib.suppress(InProcessServerError):
                await _stop(server, task, info.url)
            return
        finally:
            started.set()
        await stopping.wait()
        try:
            await _stop(server, task, info.url)
        except InProcessServerError as error:
            stopped.append(error)

    stopping = asyncio.Event()
    thread = threading.Thread(target=lambda: loop.run_until_complete(run()), name="mcpjam-in-process", daemon=True)
    thread.start()

    def finish() -> None:
        loop.call_soon_threadsafe(stopping.set)
        thread.join(_THREAD_STOP + 5)
        if thread.is_alive():
            # Closing a running loop raises; leave it to its daemon thread.
            raise InProcessServerError(f"The in-process server at {info.url} didn't stop within {_THREAD_STOP} s.")
        loop.close()
        sock.close()

    if not started.wait(_START_TIMEOUT + 5):
        finish()
        raise InProcessServerError(f"The in-process server didn't start within {_START_TIMEOUT:g} s.")
    if failure:
        finish()
        raise failure[0]
    try:
        yield info
    finally:
        finish()
        if stopped:
            raise stopped[0]


def _in_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True
