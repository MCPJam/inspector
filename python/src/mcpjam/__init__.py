"""Test and evaluate MCP servers from Python, with the ``@mcpjam/sdk`` engine.

The engine runs as a driver process bundled in the wheel; these classes
mirror its TypeScript API with snake_case names.
"""

from importlib import metadata as _metadata

from . import validators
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
)
from ._generated.protocol import (
    CustomProvider,
    EvalMatchOptions,
    EvalSuiteConfig,
    EvalSuiteRunOptions,
    EvalTestConfig,
    EvalTestRunOptions,
    EvalToolCall,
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
    evaluate_tool_calls,
    parse_llm_string,
    reasoning_effort_provider_options,
    release_mcpjam_model_leases,
    resolve_match_options,
    supported_reasoning_efforts,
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
from .validators import (
    match_any_tool_call,
    match_no_tool_calls,
    match_tool_argument,
    match_tool_argument_with,
    match_tool_call_count,
    match_tool_call_with_args,
    match_tool_call_with_partial_args,
    match_tool_calls,
    match_tool_calls_subset,
)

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
    "EvalMatchOptions",
    "EvalSuite",
    "EvalSuiteConfig",
    "EvalSuiteRunOptions",
    "EvalTest",
    "EvalTestConfig",
    "EvalTestRunOptions",
    "EvalToolCall",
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
    "NodeVersionError",
    "OAuthClientProvider",
    "PromptOptions",
    "PromptResult",
    "PromptResultData",
    "ProtocolMismatchError",
    "RequestOptions",
    "RetryPolicy",
    "StdioServerConfig",
    "StopCondition",
    "TokenUsage",
    "ToolCall",
    "ToolList",
    "__version__",
    "assert_call_tool_result",
    "close",
    "create_custom_provider",
    "evaluate_tool_calls",
    "has_tool_call",
    "is_call_tool_result",
    "match_any_tool_call",
    "match_no_tool_calls",
    "match_tool_argument",
    "match_tool_argument_with",
    "match_tool_call_count",
    "match_tool_call_with_args",
    "match_tool_call_with_partial_args",
    "match_tool_calls",
    "match_tool_calls_subset",
    "parse_llm_string",
    "reasoning_effort_provider_options",
    "release_mcpjam_model_leases",
    "resolve_match_options",
    "select_elicitation_form_schema",
    "serve_in_process",
    "serve_in_process_sync",
    "supported_reasoning_efforts",
    "validators",
]
