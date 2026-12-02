"""The synchronous API: the same classes as ``mcpjam``, with blocking methods.

Each call runs on the driver's private loop while the calling thread waits.
Callbacks you pass (``execute``, an MRTR collector) are plain functions; each
runs on a thread of its own, so one may call back into this API while other
calls wait, at any concurrency.

The classes are generated from the async API (``scripts/generate_sync.py``),
so every async method has a blocking twin with the same signature.
"""

from typing import Any

from ._api import has_tool_call, step_count_is
from ._generated.protocol import EvalRunReporterInput
from ._generated.sync_api import (
    EvalExecutionContext,
    EvalRunReporter,
    EvalSuite,
    EvalTest,
    HostExecutor,
    HostRunner,
    MCPClientManager,
    PromptResult,
    ToolList,
    create_custom_provider,
    evaluate_tool_calls,
    parse_llm_string,
    reasoning_effort_provider_options,
    release_mcpjam_model_leases,
    report_eval_results,
    report_eval_results_safely,
    resolve_match_options,
    supported_reasoning_efforts,
    upload_eval_artifact,
)


def create_eval_run_reporter(input: EvalRunReporterInput | dict[str, Any]) -> EvalRunReporter:
    """A reporter for one run; the engine creates it on first use."""
    return EvalRunReporter(input)


__all__ = [
    "EvalExecutionContext",
    "EvalRunReporter",
    "EvalSuite",
    "EvalTest",
    "HostExecutor",
    "HostRunner",
    "MCPClientManager",
    "PromptResult",
    "ToolList",
    "create_custom_provider",
    "create_eval_run_reporter",
    "evaluate_tool_calls",
    "has_tool_call",
    "parse_llm_string",
    "reasoning_effort_provider_options",
    "release_mcpjam_model_leases",
    "report_eval_results",
    "report_eval_results_safely",
    "resolve_match_options",
    "step_count_is",
    "supported_reasoning_efforts",
    "upload_eval_artifact",
]
