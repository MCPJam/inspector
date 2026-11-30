"""One driver process, served from a private event-loop thread.

The connection to the driver lives on its own loop, so pytest's per-test
loops never touch it. Async calls from any loop hop onto it with
``run_coroutine_threadsafe``; the loop each call came from is recorded so
the driver's callbacks can be placed back on it (see ``callbacks``).
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import json
import os
import sys
import threading
from collections.abc import Awaitable, Callable, Coroutine, Mapping, Sequence
from concurrent.futures import Future
from importlib import metadata
from typing import Any, TypeVar, cast

from .callbacks import CallbackRegistry, Origin
from .errors import ConnectionClosedError, DriverExitedError, DriverTimeoutError, NodeStartError, error_from_rpc
from .locate import driver_path, node_floor, node_path, required_node_major, uses_bundled_node
from .redaction import redact

_T = TypeVar("_T")

PROTOCOL_VERSION = "1"

#: Checks run on the caller's thread before every call; each raises to stop
#: a call that can't succeed (see ``mcpjam.in_process``).
preflight_checks: list[Callable[[], None]] = []
STDERR_TAIL_BYTES = 2048
DEFAULT_CALL_TIMEOUT = 300.0
_START_TIMEOUT = 60.0
# One JSON message per line; results such as a suite run can be large.
_LINE_LIMIT = 256 * 1024 * 1024


def _new_loop() -> asyncio.AbstractEventLoop:
    # Subprocess pipes need the Proactor loop on Windows; build it explicitly
    # so a selector policy set by the user's code can't break the driver.
    if sys.platform == "win32":
        return asyncio.ProactorEventLoop()
    return asyncio.new_event_loop()


def _package_version() -> str:
    try:
        return metadata.version("mcpjam")
    except metadata.PackageNotFoundError:
        return "0.0.0"


def _start_failure(error: Exception, detail: str) -> Exception:
    """The error for a Node that couldn't start: on a system below the bundled
    Node's floor, one that names the floor; otherwise ``error`` itself."""
    floor = node_floor() if uses_bundled_node() else None
    if floor is None:
        return error
    output = f" Node said:\n{detail}" if detail else ""
    return NodeStartError(
        f"{floor} Upgrade the system, or install Node {required_node_major()} or newer and set "
        f"MCPJAM_NODE_PATH to it.{output}"
    )


class Driver:
    """A running driver. Use ``await Driver.start()``, then ``call``."""

    def __init__(self, *, call_timeout: float | None = DEFAULT_CALL_TIMEOUT) -> None:
        self.call_timeout = call_timeout
        self.callbacks = CallbackRegistry()
        self.hello: dict[str, Any] = {}
        self._loop = _new_loop()
        self._thread = threading.Thread(target=self._loop.run_forever, name="mcpjam-driver", daemon=True)
        self._ids = itertools.count(1)
        self._pending: dict[int, asyncio.Future[Any]] = {}
        self._origins: dict[int, Origin] = {}
        self._process: asyncio.subprocess.Process | None = None
        self._tail = bytearray()
        self._exit: DriverExitedError | None = None
        self._readers: list[asyncio.Task[None]] = []

    # ------------------------------------------------------------------ setup

    @classmethod
    async def start(cls, **kwargs: Any) -> Driver:
        driver = cls(**kwargs)
        await asyncio.wrap_future(driver._begin())
        return driver

    @classmethod
    def start_sync(cls, **kwargs: Any) -> Driver:
        driver = cls(**kwargs)
        driver._begin().result(_START_TIMEOUT)
        return driver

    def _begin(self) -> Any:
        self._thread.start()
        return asyncio.run_coroutine_threadsafe(self._spawn(), self._loop)

    async def _spawn(self) -> None:
        node, bundle = node_path(), driver_path()
        try:
            self._process = await asyncio.create_subprocess_exec(
                str(node),
                str(bundle),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=os.environ.copy(),
                limit=_LINE_LIMIT,
            )
        except OSError as error:
            raise _start_failure(error, str(error)) from error
        self._readers = [
            self._loop.create_task(self._read_stdout()),
            self._loop.create_task(self._drain_stderr()),
        ]
        try:
            self.hello = await asyncio.wait_for(
                self._request(
                    "driver.hello",
                    {"protocolVersion": PROTOCOL_VERSION, "client": {"name": "python", "version": _package_version()}},
                    Origin(None),
                    self.call_timeout,
                ),
                _START_TIMEOUT,
            )
        except DriverExitedError as error:
            raise _start_failure(error, error.stderr_tail) from error

    # ------------------------------------------------------------------ calls

    def run_coroutine(self, coroutine: Coroutine[Any, Any, _T]) -> Future[_T]:
        """Runs ``coroutine`` on the driver's loop; the sync API blocks on the result."""
        return asyncio.run_coroutine_threadsafe(coroutine, self._loop)

    async def call(self, method: str, params: dict[str, Any], *, timeout: float | None | object = ...) -> Any:
        """Calls a driver method from any event loop."""
        for check in preflight_checks:
            check()
        origin = Origin(asyncio.get_running_loop())
        future = asyncio.run_coroutine_threadsafe(
            self._request(method, params, origin, self._timeout(timeout)), self._loop
        )
        return await asyncio.wrap_future(future)

    def call_sync(self, method: str, params: dict[str, Any], *, timeout: float | None | object = ...) -> Any:
        """Calls a driver method from a thread with no running event loop."""
        for check in preflight_checks:
            check()
        future = asyncio.run_coroutine_threadsafe(
            self._request(method, params, Origin(None), self._timeout(timeout)), self._loop
        )
        return future.result()

    def _timeout(self, timeout: float | None | object) -> float | None:
        if timeout is ...:
            return self.call_timeout
        return timeout if isinstance(timeout, (int, float)) or timeout is None else self.call_timeout

    async def _request(self, method: str, params: dict[str, Any], origin: Origin, timeout: float | None) -> Any:
        if self._exit is not None:
            raise self._exit
        request_id = next(self._ids)
        future: asyncio.Future[Any] = self._loop.create_future()
        self._pending[request_id] = future
        self._origins[request_id] = origin
        try:
            self._send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
            return await asyncio.wait_for(future, timeout)
        except TimeoutError:
            raise DriverTimeoutError(f'"{method}" got no answer within {timeout} s.') from None
        finally:
            self._pending.pop(request_id, None)
            self._origins.pop(request_id, None)

    def _send(self, message: dict[str, Any]) -> None:
        if self._process is None or self._process.stdin is None:
            raise ConnectionClosedError("The driver isn't running.")
        self._process.stdin.write((json.dumps(message, separators=(",", ":")) + "\n").encode())

    # ---------------------------------------------------------------- readers

    async def _read_stdout(self) -> None:
        assert self._process is not None and self._process.stdout is not None
        stream = self._process.stdout
        while line := await stream.readline():
            message = json.loads(line)
            if "method" in message:
                self._loop.create_task(self._answer(message))
                continue
            future = self._pending.get(message.get("id"))
            if future is None or future.done():
                continue
            if "error" in message:
                future.set_exception(error_from_rpc(message["error"]))
            else:
                future.set_result(message.get("result"))
        code = await self._process.wait()
        self._exit = DriverExitedError(code, self.stderr_tail())
        for future in self._pending.values():
            if not future.done():
                future.set_exception(self._exit)

    async def _drain_stderr(self) -> None:
        # Drained continuously, so a chatty MCP server sharing the driver's
        # stderr can't fill the pipe and block the driver.
        assert self._process is not None and self._process.stderr is not None
        while chunk := await self._process.stderr.read(4096):
            self._tail.extend(chunk)
            del self._tail[:-STDERR_TAIL_BYTES]
            with contextlib.suppress(OSError, ValueError):
                sys.stderr.write(chunk.decode(errors="replace"))

    async def _answer(self, message: dict[str, Any]) -> None:
        request_id = message.get("id")
        params: dict[str, Any] = message.get("params") or {}
        try:
            if message.get("method") != "callback.invoke":
                raise KeyError(f"Unknown method {message.get('method')}")
            caused_by = params.get("causedBy")
            cause = self._origins.get(caused_by) if isinstance(caused_by, int) else None
            args: list[Any] = params.get("args") or []
            result = await self.callbacks.invoke(str(params["callbackId"]), args, cause)
            reply: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "result": await self._refs(result)}
        except Exception as error:  # noqa: BLE001 - every failure goes back to the driver as an RPC error
            name = type(error).__name__
            reply = {
                "jsonrpc": "2.0",
                "id": request_id,
                "error": {"code": -32012, "message": str(error) or name, "data": {"name": name}},
            }
        with contextlib.suppress(ConnectionClosedError, OSError, RuntimeError):
            self._send(reply)

    async def _refs(self, value: Any) -> Any:
        """A callback's answer, with any function in it registered as a
        callback (as ``resolve_mcpjam`` answers with ``get_auth``) and any
        engine object turned into its handle (as an events coordinator's
        ``inbox`` answers with a ``MemoryEventInbox``)."""
        value = getattr(value, "_mcpjam_async", value)
        wire_ref: Callable[[Driver], Awaitable[dict[str, str]]] | None = getattr(value, "wire_ref", None)
        if wire_ref is not None:
            return await wire_ref(self)
        if isinstance(value, Mapping):
            return {str(key): await self._refs(item) for key, item in cast(Mapping[Any, Any], value).items()}
        if isinstance(value, (list, tuple)):
            return [await self._refs(item) for item in cast(Sequence[Any], value)]
        if callable(value):
            return self.callbacks.register(value)
        return value

    # ---------------------------------------------------------------- closing

    def stderr_tail(self) -> str:
        return redact(self._tail.decode(errors="replace"))

    @property
    def exited(self) -> DriverExitedError | None:
        return self._exit

    def close(self) -> None:
        """Closes stdin (the driver exits on EOF) and stops the loop thread."""
        if not self._thread.is_alive():
            return
        future = asyncio.run_coroutine_threadsafe(self._shutdown(), self._loop)
        with contextlib.suppress(Exception):
            future.result(10)
        self._loop.call_soon_threadsafe(self._loop.stop)
        self._thread.join(10)
        if not self._thread.is_alive():
            self._loop.close()
        self.callbacks.close()

    async def _shutdown(self) -> None:
        if self._process is None:
            return
        if self._process.stdin is not None:
            self._process.stdin.close()
        try:
            await asyncio.wait_for(self._process.wait(), 5)
        except TimeoutError:
            self._process.kill()
            await self._process.wait()
        for task in self._readers:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await asyncio.wait_for(task, 1)
