"""One driver process, served from a private event-loop thread.

The connection to the driver lives on its own loop, so pytest's per-test
loops never touch it. Async calls from any loop hop onto it with
``run_coroutine_threadsafe``; the loop each call came from is recorded so
the driver's callbacks can be placed back on it (see ``callbacks``).
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import itertools
import json
import logging
import os
import sys
import threading
from collections.abc import Awaitable, Callable, Coroutine, Mapping, Sequence
from concurrent.futures import Future
from importlib import metadata
from typing import Any, TypeVar, cast

from .callbacks import CallbackRegistry, Origin
from .errors import (
    ConnectionClosedError,
    DriverError,
    DriverExitedError,
    DriverProtocolError,
    DriverTimeoutError,
    NodeStartError,
    SyncCallInLoopError,
    error_from_rpc,
)
from .locate import driver_path, node_floor, node_path, required_node_major, uses_bundled_node
from .redaction import redact

_T = TypeVar("_T")

PROTOCOL_VERSION = "1"

#: Checks run before every call; each raises to stop a call that can't succeed
#: (see ``mcpjam.in_process``). They run on the thread that awaits the call:
#: the caller's for the async API, the driver's loop thread for the sync API,
#: whose caller has no running loop (``Driver.block_on`` refuses one).
preflight_checks: list[Callable[[], None]] = []
STDERR_TAIL_BYTES = 2048
#: A line of driver stderr longer than this is forwarded unfinished.
_FORWARD_LIMIT = 64 * 1024
DEFAULT_CALL_TIMEOUT = 300.0
_START_TIMEOUT = 60.0
#: How long the exit error waits for the rest of stderr. Another process can hold
#: the pipe open, and this must stay under ``_shutdown``'s wait for the readers.
_STDERR_DRAIN_TIMEOUT = 0.5
# One JSON message per line; results such as a suite run can be large.
_LINE_LIMIT = 256 * 1024 * 1024

_log = logging.getLogger("mcpjam")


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


def refuse_running_loop() -> None:
    """Raises ``SyncCallInLoopError`` on a thread whose event loop is running."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    raise SyncCallInLoopError(
        "mcpjam.sync_api was called from a thread whose event loop is running. Waiting here would "
        "block that loop, and an in-process server or async callback on it could never answer. "
        "In async code use mcpjam (the async API) and await the call."
    )


#: Calls the engine stops when the Python call is cancelled.
_CONFORMANCE_RUNS = frozenset({"functions.runConformance", "functions.runEventsConformance"})
_CANCELLABLE = (
    frozenset(
        {"HostExecutor.run", "EvalTest.run", "EvalSuite.run", "EvalSuite.runWithClient", "functions.runSuiteFile"}
    )
    | _CONFORMANCE_RUNS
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
        self._tail_cut = False
        self._forward = bytearray()  # stderr not yet forwarded: the start of a line
        self._exit: DriverExitedError | None = None
        self._readers: list[asyncio.Task[None]] = []
        self._background: set[asyncio.Task[None]] = set()  # asyncio only holds tasks weakly
        self._refs_lock = threading.Lock()
        self._handle_refs: dict[str, int] = {}
        self._release_queue: list[str] = []
        self._release_scheduled = False

    @classmethod
    async def start(cls, **kwargs: Any) -> Driver:
        driver = cls(**kwargs)
        try:
            await asyncio.wrap_future(driver._begin())
        except BaseException:
            driver.close()  # leaves no Node process or loop thread behind
            raise
        return driver

    @classmethod
    def start_sync(cls, **kwargs: Any) -> Driver:
        driver = cls(**kwargs)
        try:
            driver._begin().result(_START_TIMEOUT)
        except BaseException:
            driver.close()
            raise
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
        stderr = self._loop.create_task(self._drain_stderr())
        self._readers = [self._loop.create_task(self._read_stdout(stderr)), stderr]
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

    def run_coroutine(self, coroutine: Coroutine[Any, Any, _T]) -> Future[_T]:
        """Runs ``coroutine`` on the driver's loop; the sync API blocks on the result."""
        return asyncio.run_coroutine_threadsafe(coroutine, self._loop)

    def block_on(self, coroutine: Coroutine[Any, Any, _T]) -> _T:
        """Runs ``coroutine`` on the driver's loop and waits for its result.

        Refused on a thread whose event loop is running: waiting would block
        that loop, so a server or callback living on it could never answer.
        """
        try:
            refuse_running_loop()
        except SyncCallInLoopError:
            coroutine.close()
            raise
        return self._run_in_caller_context(coroutine).result()

    def _run_in_caller_context(self, coroutine: Coroutine[Any, Any, _T]) -> Future[_T]:
        """``run_coroutine``, with the calling thread's context variables, so a
        ``call_timeout`` block reaches sync-API calls as it does async ones."""
        context = contextvars.copy_context()
        result: Future[_T] = Future()

        def settle(task: asyncio.Task[_T]) -> None:
            if task.cancelled():
                result.cancel()
            elif (error := task.exception()) is not None:
                result.set_exception(error)
            else:
                result.set_result(task.result())

        def start() -> None:
            task = self._loop.create_task(coroutine, context=context)
            task.add_done_callback(settle)

        self._loop.call_soon_threadsafe(start)
        return result

    async def call(self, method: str, params: dict[str, Any], *, timeout: float | None | object = ...) -> Any:
        """Calls a driver method from any event loop; ``timeout=None`` waits without a cap."""
        for check in preflight_checks:
            check()
        origin = Origin(asyncio.get_running_loop())
        future = asyncio.run_coroutine_threadsafe(
            self._request(method, params, origin, self._timeout(timeout)), self._loop
        )
        return await asyncio.wrap_future(future)

    def _timeout(self, timeout: float | None | object) -> float | None:
        return timeout if timeout is None or isinstance(timeout, (int, float)) else self.call_timeout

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
        except (asyncio.CancelledError, TimeoutError) as error:
            cancelled = isinstance(error, asyncio.CancelledError)
            if (method in _CONFORMANCE_RUNS or (cancelled and method in _CANCELLABLE)) and self._exit is None:
                # A closed pipe must not replace the caller's cancellation.
                with contextlib.suppress(ConnectionClosedError, OSError):
                    self._send({"jsonrpc": "2.0", "method": "driver.cancel", "params": {"requestId": request_id}})
            if cancelled:
                raise
            raise DriverTimeoutError(
                f'"{method}" got no answer within {timeout} s; the driver may still be running it.'
            ) from None
        finally:
            self._pending.pop(request_id, None)
            self._origins.pop(request_id, None)

    def _send(self, message: dict[str, Any]) -> None:
        if self._process is None or self._process.stdin is None:
            raise ConnectionClosedError("The driver isn't running.")
        self._process.stdin.write((json.dumps(message, separators=(",", ":")) + "\n").encode())

    def _keep(self, task: asyncio.Task[None]) -> None:
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    def retain(self, handle: str) -> None:
        with self._refs_lock:
            self._handle_refs[handle] = self._handle_refs.get(handle, 0) + 1

    def drop(self, handle: str) -> None:
        """A Python object for ``handle`` is gone; with none left, releases it (from any thread)."""
        with self._refs_lock:
            left = self._handle_refs.get(handle, 0) - 1
            if left > 0:
                self._handle_refs[handle] = left
                return
            self._handle_refs.pop(handle, None)
            self._release_queue.append(handle)
            if self._release_scheduled or self._loop.is_closed():
                return
            self._release_scheduled = True
        with contextlib.suppress(RuntimeError):  # closed since the check: its handles are gone
            self._loop.call_soon_threadsafe(self._flush_releases)

    def _flush_releases(self) -> None:
        with self._refs_lock:
            handles, self._release_queue = self._release_queue, []
            self._release_scheduled = False
        for handle in handles:
            self.callbacks.release_owner(handle)
        if handles and self._exit is None and self._process is not None:
            self._keep(self._loop.create_task(self._release(handles)))

    async def _release(self, handles: list[str]) -> None:
        try:
            await self._request("driver.release", {"handles": handles}, Origin(None), self.call_timeout)
        except (DriverExitedError, ConnectionClosedError):
            return  # The driver is gone, and its handles with it.
        except DriverError as error:
            _log.warning("Couldn't release %d driver handles: %s", len(handles), error)

    async def _read_stdout(self, stderr: asyncio.Task[None]) -> None:
        assert self._process is not None and self._process.stdout is not None
        stream = self._process.stdout
        problem: str | None = None
        try:
            while line := await stream.readline():
                self._dispatch(line)
        except ValueError as error:  # not JSON, or a line past _LINE_LIMIT
            problem = str(error) or type(error).__name__
        except Exception as error:  # noqa: BLE001 - any reader failure ends the connection; callers get the reason
            problem = f"{type(error).__name__}: {error}"
        finally:
            await self._finish(problem, stderr)

    def _dispatch(self, line: bytes) -> None:
        message: object = json.loads(line)
        if not isinstance(message, dict):
            # The line's text stays out: it may carry a credential.
            raise ValueError(f"expected a JSON-RPC object, got a JSON {type(message).__name__} of {len(line)} bytes")
        body = cast(dict[str, Any], message)
        if "method" in body:
            self._keep(self._loop.create_task(self._answer(body)))
            return
        request_id = body.get("id")
        future = self._pending.get(request_id) if isinstance(request_id, int) else None
        if future is None or future.done():
            return
        if "error" in body:
            future.set_exception(error_from_rpc(body["error"]))
        else:
            future.set_result(body.get("result"))

    async def _finish(self, problem: str | None, stderr: asyncio.Task[None]) -> None:
        assert self._process is not None
        if problem is not None and self._process.returncode is None:
            self._process.kill()
        code = await self._process.wait()
        # The exit can be seen before the last of stderr is read. Not ``wait_for``:
        # a drain that outlasts the wait must keep forwarding, not be cancelled.
        await asyncio.wait({stderr}, timeout=_STDERR_DRAIN_TIMEOUT)
        self._exit = (DriverProtocolError if problem else DriverExitedError)(code, self.stderr_tail(), problem)
        for future in list(self._pending.values()):
            if not future.done():
                future.set_exception(self._exit)

    async def _drain_stderr(self) -> None:
        # Drained continuously, so a chatty MCP server sharing the driver's
        # stderr can't fill the pipe and block the driver.
        assert self._process is not None and self._process.stderr is not None
        while chunk := await self._process.stderr.read(4096):
            self._tail.extend(chunk)
            if len(self._tail) > STDERR_TAIL_BYTES:
                del self._tail[:-STDERR_TAIL_BYTES]
                self._tail_cut = True
            self._forward_stderr(chunk)
        self._forward_stderr(b"", flush=True)

    def _forward_stderr(self, chunk: bytes, *, flush: bool = False) -> None:
        """Copies the driver's stderr to ours, redacted a whole line at a time,
        so a token split across reads is still caught."""
        self._forward.extend(chunk)
        end = len(self._forward) if flush or len(self._forward) > _FORWARD_LIMIT else self._forward.rfind(b"\n") + 1
        if end <= 0:
            return
        text = self._forward[:end].decode(errors="replace")
        del self._forward[:end]
        with contextlib.suppress(OSError, ValueError):
            sys.stderr.write(redact(text))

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
        except asyncio.CancelledError:
            # The driver still waits for an answer; without one its call never ends.
            cancelled = {"code": -32012, "message": "The callback was cancelled.", "data": {"name": "CancelledError"}}
            with contextlib.suppress(ConnectionClosedError, OSError, RuntimeError):
                self._send({"jsonrpc": "2.0", "id": request_id, "error": cancelled})
            raise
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

    def stderr_tail(self) -> str:
        """The last stderr output, redacted. A cut first line goes too: redaction
        can't see the ``Authorization:`` that began it."""
        text = self._tail.decode(errors="replace")
        if self._tail_cut:
            newline = text.find("\n")
            text = text[newline + 1 :] if newline >= 0 else ""
        return redact(text)

    @property
    def exited(self) -> DriverExitedError | None:
        return self._exit

    def close(self) -> None:
        """Closes stdin (the driver exits on EOF) and stops the loop thread."""
        if not self._thread.is_alive():
            return
        future = asyncio.run_coroutine_threadsafe(self._shutdown(), self._loop)
        try:
            future.result(10)
        except TimeoutError:
            _log.warning("The mcpjam driver didn't shut down within 10 s; its process may be left running.")
        except Exception:  # noqa: BLE001 - closing goes on; the failure is logged, not hidden
            _log.warning("Shutting down the mcpjam driver failed; its process may be left running.", exc_info=True)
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
        for task in self._readers:  # _read_stdout records its own failures
            with contextlib.suppress(asyncio.CancelledError, TimeoutError):
                await asyncio.wait_for(task, 1)
