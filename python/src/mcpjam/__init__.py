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
    MCPClientManagerOptions,
    PromptOptions,
    RequestOptions,
    RetryPolicy,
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
)
from ._runtime.remote import close_default_driver as close
from .auth import OAuthClientProvider
from .elicitation import select_elicitation_form_schema
from .in_process import InProcessServer, InProcessServerError, serve_in_process, serve_in_process_sync
from .results import assert_call_tool_result, is_call_tool_result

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
    "MCPClientManagerOptions",
    "MCPJamError",
    "NodeVersionError",
    "OAuthClientProvider",
    "PromptOptions",
    "PromptResult",
    "ProtocolMismatchError",
    "RequestOptions",
    "RetryPolicy",
    "StdioServerConfig",
    "ToolList",
    "__version__",
    "assert_call_tool_result",
    "close",
    "is_call_tool_result",
    "select_elicitation_form_schema",
    "serve_in_process",
    "serve_in_process_sync",
]
