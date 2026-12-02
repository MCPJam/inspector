"""Apps and Tasks conformance through the driver, from both APIs.

The Apps fixture serves an MCP App (a `ui://` resource and the tool that
links it); the Tasks fixture runs its one tool as a 2026-07-28 task that
completes. Both are real MCP servers over HTTP.
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

import mcpjam
from modes import Api, eventually

TASK_TOOL = "task_tool"


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def tasks(fixtures: dict[str, str], **extra: Any) -> dict[str, Any]:
    return {
        "url": fixtures["tasks"],
        "mcp_protocol_version": "2026-07-28",
        "timeout": 10_000,
        "tool_name": TASK_TOOL,
        "poll_timeout_ms": 5_000,
        **extra,
    }


async def test_an_apps_run_against_an_app_server_and_its_report(api: Api, fixtures: dict[str, str]) -> None:
    test = await api.new("MCPAppsConformanceTest", {"url": fixtures["apps"], "timeout": 10_000})
    result = await api.call(test.run)
    assert isinstance(result, api.ns.ConformanceResult)
    assert result["checks"], result.data
    assert all(check["status"] in ("passed", "skipped") for check in result["checks"]), result["checks"]
    report = await api.call(result.to_report)
    assert report["kind"] == "apps-conformance"
    junit = await api.call(api.ns.render_conformance_report_junit_xml, report)
    assert "<testsuites " in junit


async def test_apps_check_ids_select_checks(api: Api, fixtures: dict[str, str]) -> None:
    config = {"url": fixtures["apps"], "timeout": 10_000, "check_ids": ["ui-tool-metadata-valid"]}
    result = await api.call((await api.new("MCPAppsConformanceTest", config)).run)
    assert [check["id"] for check in result["checks"]] == ["ui-tool-metadata-valid"]
    assert result["checks"][0]["status"] == "passed"


async def test_an_apps_suite_labels_its_runs(api: Api, fixtures: dict[str, str]) -> None:
    config = {
        "name": f"apps-{api.mode}",
        "target": {"url": fixtures["apps"], "timeout": 10_000},
        "runs": [{"label": "tools", "check_ids": ["ui-tool-metadata-valid"]}, {"check_ids": ["ui-resources-readable"]}],
    }
    result = await api.call((await api.new("MCPAppsConformanceSuite", config)).run)
    assert result["name"] == f"apps-{api.mode}"
    assert [run["label"] for run in result["results"]][0] == "tools"
    assert len(result["results"]) == 2


async def test_every_apps_check_is_skipped_on_a_server_without_apps(api: Api, fixtures: dict[str, str]) -> None:
    config = {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}
    result = await api.call((await api.new("MCPAppsConformanceTest", config)).run)
    # An inapplicable check doesn't fail a run, so the engine passes it.
    assert {check["status"] for check in result["checks"]} == {"skipped"}
    assert result["outcome"] == "passed"


async def test_a_tasks_run_provokes_a_task_and_polls_it(api: Api, fixtures: dict[str, str]) -> None:
    test = await api.new("MCPTasksConformanceTest", tasks(fixtures))
    result = await api.call(test.run)
    assert isinstance(result, api.ns.ConformanceResult)
    statuses = {check["id"]: check["status"] for check in result["checks"]}
    assert statuses, result.data
    assert "failed" not in statuses.values(), statuses
    report = await api.call(result.to_report)
    assert report["kind"] == "tasks-conformance"


async def test_tasks_options_cross_as_snake_case(api: Api, fixtures: dict[str, str]) -> None:
    config = tasks(
        fixtures, check_ids=["tasks-ttl-shape"], check_overrides={"tasks-ttl-shape": {"tool_name": TASK_TOOL}}
    )
    result = await api.call((await api.new("MCPTasksConformanceTest", config)).run)
    assert [check["id"] for check in result["checks"]] == ["tasks-ttl-shape"]


async def test_run_conformance_takes_apps_and_tasks_options(api: Api, fixtures: dict[str, str]) -> None:
    progress: list[Any] = []
    result = await api.call(
        api.ns.run_conformance,
        {
            "server": {"url": fixtures["tasks"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000},
            "suites": ["tasks", "apps"],
            "tasks": {"tool_name": TASK_TOOL, "poll_timeout_ms": 5_000, "check_ids": ["tasks-ttl-shape"]},
            "apps": {"check_ids": ["ui-tool-metadata-valid"]},
            "on_progress": progress.append,
        },
    )
    assert set(result["reports"]) >= {"tasks", "apps"}
    tasks_report = result["reports"]["tasks"]
    assert tasks_report["kind"] == "tasks-conformance"
    await eventually(lambda: len(progress) > 0)


async def test_bad_configs_are_refused_before_anything_runs(api: Api, fixtures: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        test = await api.new("MCPAppsConformanceTest", {"url": fixtures["apps"], "check_ids": ["not-a-check"]})
        await api.call(test.run)
    with pytest.raises(mcpjam.InvalidParamsError, match="pollTimeoutMs"):
        test = await api.new("MCPTasksConformanceTest", tasks(fixtures, poll_timeout_ms=-1))
        await api.call(test.run)
    with pytest.raises(mcpjam.InvalidParamsError, match="checkIds"):
        test = await api.new("MCPTasksConformanceTest", tasks(fixtures, check_ids=["not-a-check"]))
        await api.call(test.run)


def test_the_apps_readiness_ids_come_from_the_engine() -> None:
    assert list(mcpjam.MCP_APPS_READINESS_IDS) == [
        "apps-readiness-deprecated-resource-uri",
        "apps-readiness-listed-ui-mime-type",
    ]
