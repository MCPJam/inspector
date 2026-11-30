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
    has_tool_call,
    step_count_is,
)
from ._generated.protocol import (
    CustomProvider,
    EvalSuiteConfig,
    EvalSuiteRunOptions,
    EvalTestConfig,
    EvalTestRunOptions,
    HostRunnerConfig,
    HostRunnerOptions,
    HttpServerConfig,
    LatencyBreakdown,
    MCPClientManagerOptions,
    PromptOptions,
    PromptResultData,
    RequestOptions,
    RetryPolicy,
    StdioServerConfig,
    StopCondition,
    TokenUsage,
    ToolCall,
    create_custom_provider,
    parse_llm_string,
    reasoning_effort_provider_options,
    release_mcpjam_model_leases,
    supported_reasoning_efforts,
)
from ._runtime.driver import Driver
from ._runtime.errors import (
    CallbackFailedError,
    CallbackPlacementError,
    ConnectionClosedError,
    DriverError,
    DriverExitedError,
    DriverNotFoundError,
    DriverProtocolError,
    DriverTimeoutError,
    EngineError,
    HandleNotFoundError,
    InvalidParamsError,
    MCPJamError,
    MethodNotFoundError,
    NodeVersionError,
    NotInitializedError,
    ProtocolMismatchError,
    SyncCallInLoopError,
)
from ._runtime.remote import call_timeout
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
    "ConnectionClosedError",
    "CustomProvider",
    "Driver",
    "DriverError",
    "DriverExitedError",
    "DriverNotFoundError",
    "DriverProtocolError",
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
    "HostRunnerOptions",
    "HttpServerConfig",
    "InProcessServer",
    "InProcessServerError",
    "InvalidParamsError",
    "LatencyBreakdown",
    "MCPClientManager",
    "MCPClientManagerOptions",
    "MCPJamError",
    "MethodNotFoundError",
    "NodeVersionError",
    "NotInitializedError",
    "OAuthClientProvider",
    "PromptOptions",
    "PromptResult",
    "PromptResultData",
    "ProtocolMismatchError",
    "RequestOptions",
    "RetryPolicy",
    "StdioServerConfig",
    "StopCondition",
    "SyncCallInLoopError",
    "TokenUsage",
    "ToolCall",
    "ToolList",
    "__version__",
    "assert_call_tool_result",
    "call_timeout",
    "close",
    "create_custom_provider",
    "has_tool_call",
    "is_call_tool_result",
    "parse_llm_string",
    "reasoning_effort_provider_options",
    "release_mcpjam_model_leases",
    "select_elicitation_form_schema",
    "serve_in_process",
    "serve_in_process_sync",
    "step_count_is",
    "supported_reasoning_efforts",
]
