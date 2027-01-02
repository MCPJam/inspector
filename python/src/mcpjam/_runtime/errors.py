"""Exceptions raised by the mcpjam SDK.

Driver errors carry the stable numeric codes the driver puts on JSON-RPC
errors (``sdk/src/driver/errors.ts``), so each code maps to one class.
"""

from __future__ import annotations

from typing import Any, cast


class MCPJamError(Exception):
    """Base class for every error this SDK raises."""


class DriverError(MCPJamError):
    """The driver answered a call with an error."""

    code: int = -32000

    def __init__(self, message: str, *, code: int | None = None, data: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        if code is not None:
            self.code = code
        self.data: dict[str, Any] = data or {}


class EngineError(DriverError):
    """An ``@mcpjam/sdk`` method threw. ``data["name"]`` is the JS error name."""

    code = -32000

    @property
    def engine_code(self) -> str | int | None:
        """The engine error's own ``code`` (``code`` is the driver protocol's)."""
        return self.data.get("code")

    def _field(self, name: str) -> Any:
        fields = self.data.get("fields")
        return cast(dict[str, Any], fields).get(name) if isinstance(fields, dict) else None


class EvalReportingError(EngineError):
    """Saving results to MCPJam failed. Mirrors ``EvalReportingError``."""

    @property
    def status_code(self) -> int | None:
        return self._field("statusCode")

    @property
    def endpoint(self) -> str | None:
        return self._field("endpoint")

    @property
    def attempt_count(self) -> int | None:
        return self._field("attemptCount")

    @property
    def is_billing_limit_reached(self) -> bool:
        return self._field("isBillingLimitReached") is True

    @property
    def is_reporting_backend_incompatible(self) -> bool:
        return self._field("isReportingBackendIncompatible") is True


class SuiteFileRunError(EngineError):
    """A suite file couldn't run. Mirrors ``SuiteFileRunError``: ``engine_code``
    is its stable code, ``phase`` and ``category`` say where and why."""

    @property
    def phase(self) -> str | None:
        return self._field("phase")

    @property
    def category(self) -> str | None:
        return self._field("category")

    @property
    def details(self) -> dict[str, Any] | None:
        return self._field("details")

    @property
    def partial_result(self) -> dict[str, Any] | None:
        """The evidence gathered before the run stopped, when there is any."""
        return self._field("partialResult")


class MCPEventsWireError(EngineError):
    """An events request went to a server that doesn't declare MCP Events.
    Mirrors ``MCPEventsWireError``. ``handshake_observed`` is false when the
    connection's handshake wasn't seen, so the capability is unknown."""

    @property
    def method(self) -> str | None:
        return self._field("method")

    @property
    def server_id(self) -> str | None:
        return self._field("serverId")

    @property
    def handshake_observed(self) -> bool | None:
        return self._field("handshakeObserved")


#: Engine errors that get their own class, by their JavaScript name.
_ENGINE_ERRORS: dict[str, type[EngineError]] = {
    "EvalReportingError": EvalReportingError,
    "MCPEventsWireError": MCPEventsWireError,
    "SuiteFileRunError": SuiteFileRunError,
}


class ProtocolMismatchError(DriverError):
    """The driver speaks another protocol version than this package."""

    code = -32010


class HandleNotFoundError(DriverError):
    """An object was used after it was released, or with the wrong type."""

    code = -32011


class CallbackFailedError(DriverError):
    """A Python callback raised, or the driver couldn't reach it."""

    code = -32012


class DriverTimeoutError(DriverError, TimeoutError):
    """A call outlived its timeout."""

    code = -32013


class ConnectionClosedError(DriverError):
    """The connection closed with the call still pending."""

    code = -32014


class NotInitializedError(DriverError):
    """A call reached the driver before the handshake."""

    code = -32015


class InvalidParamsError(DriverError):
    """The driver rejected a call's arguments."""

    code = -32602


class MethodNotFoundError(DriverError):
    """The driver doesn't serve this method."""

    code = -32601


_BY_CODE: dict[int, type[DriverError]] = {
    cls.code: cls
    for cls in (
        EngineError,
        ProtocolMismatchError,
        HandleNotFoundError,
        CallbackFailedError,
        DriverTimeoutError,
        ConnectionClosedError,
        NotInitializedError,
        InvalidParamsError,
        MethodNotFoundError,
    )
}


def error_from_rpc(error: dict[str, Any]) -> DriverError:
    """Builds the exception for a JSON-RPC error object."""
    code = int(error.get("code", -32000))
    raw = error.get("data")
    data = cast(dict[str, Any], raw) if isinstance(raw, dict) else None
    cls = _BY_CODE.get(code, DriverError)
    if cls is EngineError and data is not None:
        cls = _ENGINE_ERRORS.get(str(data.get("name")), EngineError)
    return cls(str(error.get("message", "The driver returned an error.")), code=code, data=data)


class DriverExitedError(MCPJamError):
    """The driver process exited. ``stderr_tail`` holds its last output, redacted."""

    def __init__(self, exit_code: int | None, stderr_tail: str, problem: str | None = None) -> None:
        detail = f" Last output:\n{stderr_tail}" if stderr_tail else ""
        what = f"broke the protocol ({problem}), so it was stopped" if problem else f"exited with code {exit_code}"
        super().__init__(f"The mcpjam driver {what}.{detail}")
        self.exit_code = exit_code
        self.stderr_tail = stderr_tail
        self.problem = problem


class DriverProtocolError(DriverExitedError):
    """The driver wrote something that isn't JSON-RPC, so it was stopped."""


class DriverNotFoundError(MCPJamError):
    """No driver bundle or Node runtime could be found."""


class NodeStartError(DriverNotFoundError):
    """The bundled Node couldn't start because this system is older than the
    oldest one it runs on (glibc 2.28, macOS 13.5)."""


class NodeVersionError(MCPJamError):
    """The Node named by ``MCPJAM_NODE_PATH`` is older than the driver needs."""


class CallbackPlacementError(MCPJamError):
    """An ``async def`` callback had no running event loop to run on."""


class SyncCallInLoopError(MCPJamError, RuntimeError):
    """A ``mcpjam.sync_api`` call came from a thread whose event loop is
    running. Blocking would stall that loop, and with it any in-process
    server or async callback that lives on it, so the call is refused, as
    ``asyncio.run`` refuses to start inside a running loop."""
