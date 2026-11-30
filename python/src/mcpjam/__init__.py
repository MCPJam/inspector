"""Test and evaluate MCP servers from Python, with the ``@mcpjam/sdk`` engine.

The engine runs as a driver process bundled in the wheel; these classes
mirror its TypeScript API with snake_case names.
"""

from importlib import metadata as _metadata

from ._api import (
    EvalExecutionContext,
    EvalSuite,
    EvalTest,
    HostExecutor,
    HostRunner,
    MCPClientManager,
    PromptResult,
    ToolList,
)
from ._generated.protocol import (
    CustomProvider,
    EvalSuiteConfig,
    EvalSuiteRunOptions,
    EvalTestConfig,
    EvalTestRunOptions,
    HostRunnerConfig,
    HttpServerConfig,
    PromptOptions,
    StdioServerConfig,
)
from ._runtime.driver import Driver
from ._runtime.errors import (
    CallbackFailedError,
    CallbackPlacementError,
    DriverError,
    DriverExitedError,
    DriverNotFoundError,
    DriverTimeoutError,
    EngineError,
    HandleNotFoundError,
    InvalidParamsError,
    MCPJamError,
    NodeVersionError,
    ProtocolMismatchError,
    SyncCallInLoopError,
)
from ._runtime.remote import close_default_driver as close
from .in_process import InProcessServer, InProcessServerError, serve_in_process, serve_in_process_sync

try:
    __version__ = _metadata.version("mcpjam")
except _metadata.PackageNotFoundError:
    __version__ = "0.0.0"

__all__ = [
    "CallbackFailedError",
    "CallbackPlacementError",
    "CustomProvider",
    "Driver",
    "DriverError",
    "DriverExitedError",
    "DriverNotFoundError",
    "DriverTimeoutError",
    "EngineError",
    "EvalExecutionContext",
    "EvalSuite",
    "EvalSuiteConfig",
    "EvalSuiteRunOptions",
    "EvalTest",
    "EvalTestConfig",
    "EvalTestRunOptions",
    "HandleNotFoundError",
    "HostExecutor",
    "HostRunner",
    "HostRunnerConfig",
    "HttpServerConfig",
    "InProcessServer",
    "InProcessServerError",
    "InvalidParamsError",
    "MCPClientManager",
    "MCPJamError",
    "NodeVersionError",
    "PromptOptions",
    "PromptResult",
    "ProtocolMismatchError",
    "StdioServerConfig",
    "SyncCallInLoopError",
    "ToolList",
    "__version__",
    "close",
    "serve_in_process",
    "serve_in_process_sync",
]
