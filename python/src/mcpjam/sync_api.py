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
from ._generated.protocol import EvalRunReporterInput, OAuthReportOptions, RunConformanceConfig, RunSuiteFileOptions
from ._generated.sync_api import (
    ConformanceReport,
    ConformanceResult,
    EvalExecutionContext,
    EvalRunReporter,
    EvalSuite,
    EvalTest,
    EventsConformanceReceiver,
    EventsCoordinator,
    EventsPushPort,
    EventsPushRuntime,
    EventsPushStream,
    HostExecutor,
    HostRunner,
    MCPAppsConformanceSuite,
    MCPAppsConformanceTest,
    MCPClientManager,
    MCPConformanceSuite,
    MCPConformanceTest,
    MCPTasksConformanceTest,
    MemoryEventInbox,
    OAuthConformanceSuite,
    OAuthConformanceTest,
    PromptResult,
    StructuredRunReport,
    ToolList,
    all_gating_evaluators_passed,
    apply_subscription_patch,
    build_muse_classification_sheet,
    compute_binding_key,
    create_custom_provider,
    create_manager_push_port,
    derive_oauth_emulation,
    derive_server_requirements,
    detect_host_compat_bridge_from_meta,
    evaluate_all_hosts,
    evaluate_host_compat,
    evaluate_tool_calls,
    finalize_passed_for_eval,
    format_muse_classification_sheet,
    gather_muse_readiness_evidence,
    grade_muse_readiness,
    is_invalid_redirect_uri_rejection,
    is_muse_readiness_result,
    parse_llm_string,
    plan_completion_safe_redirects,
    reasoning_effort_provider_options,
    release_mcpjam_model_leases,
    report_eval_results,
    report_eval_results_safely,
    resolve_match_options,
    run_emulated_oauth_preflight,
    run_event_step,
    run_events_conformance,
    scan_widget_meta,
    scan_widget_source,
    start_events_conformance_receiver,
    supported_reasoning_efforts,
    trace_indicates_tool_execution_failure,
    trace_message_part_indicates_tool_failure,
    upload_eval_artifact,
)
from ._generated.sync_api import run_conformance as _run_conformance
from ._generated.sync_api import run_suite_file as _run_suite_file
from ._runtime.remote import default_driver_sync
from .suite_files import is_call_tool_result_error, mint_case_id


def run_conformance(config: RunConformanceConfig | dict[str, Any]) -> dict[str, Any]:
    """Runs the requested suites; ``result["reports"]`` maps each to a sync ``ConformanceReport``."""
    result: dict[str, Any] = _run_conformance(config)
    driver = default_driver_sync()
    result["reports"] = {kind: ConformanceReport(report, driver) for kind, report in result["reports"].items()}
    return result


def to_conformance_report(
    result: ConformanceResult, options: OAuthReportOptions | dict[str, Any] | None = None
) -> ConformanceReport:
    return result.to_report(options)


def render_conformance_report_json(report: ConformanceReport) -> Any:
    return report.render_json()


def render_conformance_report_junit_xml(report: ConformanceReport) -> str:
    return str(report.render_junit_xml())


def run_suite_file(source_text: str, options: RunSuiteFileOptions | dict[str, Any]) -> dict[str, Any]:
    """Runs a suite file's cases locally; ``result["report"]`` is a sync ``StructuredRunReport``."""
    result: dict[str, Any] = _run_suite_file(source_text, options)
    result["report"] = StructuredRunReport(result["report"], default_driver_sync())
    return result


def render_structured_run_json(report: StructuredRunReport) -> Any:
    return report.render_json()


def render_structured_run_junit_xml(report: StructuredRunReport) -> str:
    return str(report.render_junit_xml())


def render_structured_run_html(report: StructuredRunReport) -> str:
    return str(report.render_html())


def format_local_eval_run_summary(report: StructuredRunReport) -> str:
    return str(report.format_local_summary())


def create_eval_run_reporter(input: EvalRunReporterInput | dict[str, Any]) -> EvalRunReporter:
    """A reporter for one run; the engine creates it on first use."""
    return EvalRunReporter(input)


__all__ = [
    "ConformanceReport",
    "ConformanceResult",
    "EvalExecutionContext",
    "EvalRunReporter",
    "EvalSuite",
    "EvalTest",
    "EventsConformanceReceiver",
    "EventsCoordinator",
    "EventsPushPort",
    "EventsPushRuntime",
    "EventsPushStream",
    "HostExecutor",
    "HostRunner",
    "MCPClientManager",
    "MCPAppsConformanceSuite",
    "MCPAppsConformanceTest",
    "MCPConformanceSuite",
    "MCPConformanceTest",
    "MCPTasksConformanceTest",
    "MemoryEventInbox",
    "OAuthConformanceSuite",
    "OAuthConformanceTest",
    "PromptResult",
    "StructuredRunReport",
    "ToolList",
    "all_gating_evaluators_passed",
    "apply_subscription_patch",
    "build_muse_classification_sheet",
    "compute_binding_key",
    "create_custom_provider",
    "create_eval_run_reporter",
    "create_manager_push_port",
    "derive_oauth_emulation",
    "derive_server_requirements",
    "detect_host_compat_bridge_from_meta",
    "evaluate_all_hosts",
    "evaluate_host_compat",
    "evaluate_tool_calls",
    "finalize_passed_for_eval",
    "format_local_eval_run_summary",
    "format_muse_classification_sheet",
    "gather_muse_readiness_evidence",
    "grade_muse_readiness",
    "has_tool_call",
    "is_call_tool_result_error",
    "is_invalid_redirect_uri_rejection",
    "is_muse_readiness_result",
    "mint_case_id",
    "parse_llm_string",
    "plan_completion_safe_redirects",
    "reasoning_effort_provider_options",
    "release_mcpjam_model_leases",
    "render_conformance_report_json",
    "render_conformance_report_junit_xml",
    "render_structured_run_html",
    "render_structured_run_json",
    "render_structured_run_junit_xml",
    "report_eval_results",
    "report_eval_results_safely",
    "resolve_match_options",
    "run_conformance",
    "run_emulated_oauth_preflight",
    "run_event_step",
    "run_events_conformance",
    "run_suite_file",
    "scan_widget_meta",
    "scan_widget_source",
    "start_events_conformance_receiver",
    "step_count_is",
    "supported_reasoning_efforts",
    "to_conformance_report",
    "trace_indicates_tool_execution_failure",
    "trace_message_part_indicates_tool_failure",
    "upload_eval_artifact",
]
