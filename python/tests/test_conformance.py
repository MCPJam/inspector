"""Protocol and OAuth conformance through the driver, from both APIs.

The MRTR fixture is a real MCP server on the 2026-07-28 revision. It needs
no authorization, so an OAuth flow against it is not applicable.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

import mcpjam
from modes import Api, eventually


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def protocol(fixtures: dict[str, str], **extra: Any) -> dict[str, Any]:
    return {"server_url": fixtures["mrtr"], "protocol_version": "2026-07-28", "check_ids": ["tools-list"], **extra}


def oauth(fixtures: dict[str, str], **extra: Any) -> dict[str, Any]:
    return {
        "server_url": fixtures["mrtr"],
        "protocol_version": "2025-11-25",
        "registration_strategy": "dcr",
        "auth": {"mode": "headless"},
        "allow_private_network": True,
        **extra,
    }


async def test_a_protocol_run_and_its_report(api: Api, fixtures: dict[str, str]) -> None:
    test = await api.new("MCPConformanceTest", protocol(fixtures))
    result = await api.call(test.run)
    assert isinstance(result, api.ns.ConformanceResult)
    assert result["passed"] is True and result["outcome"] == "passed"
    assert [(check["id"], check["status"]) for check in result["checks"]] == [("tools-list", "passed")]
    assert "checks" in list(result) and len(result) == len(result.data)
    report = await api.call(api.ns.to_conformance_report, result)
    assert isinstance(report, api.ns.ConformanceReport)
    assert (report["kind"], report["passed"], report["schemaVersion"]) == ("protocol-conformance", True, 1)
    rendered = await api.call(api.ns.render_conformance_report_json, report)
    assert rendered["kind"] == "protocol-conformance" and rendered["groups"]
    junit = await api.call(api.ns.render_conformance_report_junit_xml, report)
    assert junit.startswith('<?xml version="1.0"') and "<testsuites " in junit and 'failures="0"' in junit


async def test_a_protocol_suite_labels_its_runs(api: Api, fixtures: dict[str, str]) -> None:
    config = {
        "name": f"suite-{api.mode}",
        "server_url": fixtures["mrtr"],
        "defaults": {"protocol_version": "2026-07-28"},
        "runs": [{"label": "tools", "check_ids": ["tools-list"]}, {"check_ids": ["prompts-list"]}],
    }
    suite = await api.new("MCPConformanceSuite", config)
    result = await api.call(suite.run)
    assert result["name"] == f"suite-{api.mode}"
    assert [run["label"] for run in result["results"]] == ["tools", "Run 2: prompts-list"]
    report = await api.call(result.to_report)
    assert report["kind"] == "protocol-conformance"


async def test_an_oauth_flow_against_a_server_without_auth_is_not_applicable(
    api: Api, fixtures: dict[str, str]
) -> None:
    test = await api.new("OAuthConformanceTest", oauth(fixtures, on_progress=lambda _message: None))
    result = await api.call(test.run)
    assert result["outcome"] == "not-applicable" and result["passed"] is False
    [step] = result["steps"]
    assert (step["step"], step["status"], step["skipReason"]) == ("request_without_token", "skipped", "not-applicable")
    report = await api.call(api.ns.to_conformance_report, result, {"oauth_unscored_check_ids": []})
    assert report["kind"] == "oauth-conformance"


async def test_an_oauth_suite_runs_each_flow_with_the_defaults(api: Api, fixtures: dict[str, str]) -> None:
    defaults = {key: value for key, value in oauth(fixtures).items() if key != "server_url"}
    config = {
        "server_url": fixtures["mrtr"],
        "defaults": defaults,
        "flows": [{"label": "dcr"}, {"label": "cimd", "registration_strategy": "cimd"}],
    }
    suite = await api.new("OAuthConformanceSuite", config)
    result = await api.call(suite.run)
    assert [flow["label"] for flow in result["results"]] == ["dcr", "cimd"]
    assert all(flow["outcome"] == "not-applicable" for flow in result["results"])


async def test_run_conformance_pools_reports_and_reports_progress(api: Api, fixtures: dict[str, str]) -> None:
    events: list[dict[str, Any]] = []
    config = {
        "server": {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28"},
        "suites": ["protocol"],
        "protocol": {"check_ids": ["tools-list"]},
        "on_progress": events.append,
    }
    run = await api.call(api.ns.run_conformance, config)
    assert run["outcome"] == "passed" and run["requestedSuites"] == ["protocol"]
    report = run["reports"]["protocol"]
    assert isinstance(report, api.ns.ConformanceReport) and report["kind"] == "protocol-conformance"
    assert "<testsuites " in await api.call(api.ns.render_conformance_report_junit_xml, report)
    await eventually(lambda: [event["status"] for event in events] == ["running", "completed"])


async def test_configs_are_checked_before_anything_runs(api: Api, fixtures: dict[str, str]) -> None:
    with pytest.raises(mcpjam.EngineError, match="at least one run"):
        suite = await api.new("MCPConformanceSuite", {"server_url": fixtures["mrtr"], "runs": []})
        await api.call(suite.run)
    with pytest.raises(ValidationError):
        test = await api.new("OAuthConformanceTest", oauth(fixtures, protocol_version="2024-01-01"))
        await api.call(test.run)
    with pytest.raises(mcpjam.InvalidParamsError, match="checkIds"):
        test = await api.new("MCPConformanceTest", protocol(fixtures, check_ids=["not-a-check"]))
        await api.call(test.run)
