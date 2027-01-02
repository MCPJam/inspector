"""Muse readiness and the eval execution helpers through the driver, from
both APIs: gathering evidence from a supplied listing and by dialling the Apps
fixture, grading it, the classification sheet, and ``finalize_passed_for_eval``
and ``trace_indicates_tool_execution_failure``.
"""

from __future__ import annotations

from typing import Any

import pytest

from modes import Api

TOOLS = [
    {"name": "search_products", "description": "Search the catalog.", "annotations": {"readOnlyHint": True}},
    {"name": "place_order", "description": "Place an order and charge the card."},
]
PROFILE = {
    "overview": {"intended_users": "Shoppers", "supported_tasks": ["search", "order"]},
    "tool_classifications": {"search_products": "read", "place_order": "sensitive-write"},
    "test_account": {"sign_in_instructions": "Use the sandbox account in the shared vault."},
}
FAILED_TOOL = {"role": "tool", "content": [{"type": "tool-result", "toolName": "place_order", "isError": True}]}


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


async def test_supplied_evidence_grades_with_the_declared_classes(api: Api) -> None:
    evidence = await api.call(
        api.ns.gather_muse_readiness_evidence,
        {"entered_url": "https://shop.example.com/mcp", "tools": TOOLS, "submission_profile": PROFILE},
    )
    assert evidence["submissionProfile"]["toolClassifications"]["place_order"] == "sensitive-write"
    assert evidence["submissionProfile"]["testAccount"] == {
        "signInInstructions": "Use the sandbox account in the shared vault."
    }

    result = await api.call(api.ns.grade_muse_readiness, evidence)

    assert result["readinessKind"] == "muse-directory-readiness"
    assert result["status"] in {"ready", "not-ready", "incomplete"}
    assert result["technicalStatus"] in {"ready", "not-ready", "incomplete"}
    rows = {row["tool"]: row for row in result["classificationSheet"]}
    assert rows["search_products"]["basis"] == "annotation"
    assert rows["place_order"]["declared"] == "sensitive-write"
    assert await api.call(api.ns.is_muse_readiness_result, result) is True
    assert await api.call(api.ns.is_muse_readiness_result, {"readinessKind": "claude"}) is False


async def test_a_malformed_profile_becomes_findings_not_an_error(api: Api) -> None:
    evidence = await api.call(
        api.ns.gather_muse_readiness_evidence,
        {"entered_url": "https://shop.example.com/mcp", "tools": TOOLS, "submission_profile": {"overview": 5}},
    )
    assert evidence["submissionProfile"] == {"overview": 5}

    result = await api.call(api.ns.grade_muse_readiness, evidence)

    lane = next(lane for lane in result["lanes"] if lane["lane"] == "submission-artifacts")
    assert lane["status"] != "ready"
    assert "overview" in repr(result["findings"])


async def test_without_dial_or_tools_nothing_is_dialled(api: Api, fixtures: dict[str, str]) -> None:
    evidence = await api.call(api.ns.gather_muse_readiness_evidence, {"entered_url": fixtures["apps"]})
    assert "tools" not in evidence
    assert evidence["endpoint"] == {"enteredUrl": fixtures["apps"]}


async def test_dialling_reads_the_listing_and_plain_http_is_not_ready(api: Api, fixtures: dict[str, str]) -> None:
    evidence = await api.call(
        api.ns.gather_muse_readiness_evidence, {"entered_url": fixtures["apps"], "dial": True, "timeout_ms": 5000}
    )
    assert evidence["tools"], "the dial read no tools"
    assert evidence["endpoint"]["redirectChain"][0]["url"] == fixtures["apps"]

    result = await api.call(api.ns.grade_muse_readiness, evidence)

    assert result["technicalStatus"] == "not-ready"
    runtime = next(lane for lane in result["lanes"] if lane["lane"] == "runtime-compatibility")
    assert runtime["status"] == "not-ready"
    assert {row["tool"] for row in result["classificationSheet"]} == {tool["name"] for tool in evidence["tools"]}


async def test_the_sheet_is_built_and_rendered_as_markdown(api: Api) -> None:
    rows = await api.call(api.ns.build_muse_classification_sheet, TOOLS, {"place_order": "sensitive-write"})
    assert [row["tool"] for row in rows] == ["search_products", "place_order"]

    markdown = await api.call(api.ns.format_muse_classification_sheet, rows)

    assert markdown.splitlines()[0] == "| Tool | Classification | Basis |"
    assert "`place_order`" in markdown


async def test_finalize_passed_for_eval_applies_the_execution_gate(api: Api) -> None:
    finalize = api.ns.finalize_passed_for_eval
    assert await api.call(finalize, {"match_passed": True}) is True
    assert await api.call(finalize, {"match_passed": True, "iteration_error": "boom"}) is False
    assert await api.call(finalize, {"match_passed": True, "iteration_error": None}) is True
    assert await api.call(finalize, {"match_passed": True, "trace": {"messages": [FAILED_TOOL]}}) is False
    off = {"match_passed": True, "fail_on_tool_error": False, "iteration_error": "boom"}
    assert await api.call(finalize, off) is True

    def predicate(role: str) -> dict[str, Any]:
        return {"match_passed": True, "predicate_results": [{"passed": False, "predicate": {"role": role}}]}

    assert await api.call(finalize, predicate("advisory")) is True
    assert await api.call(finalize, predicate("required")) is False


async def test_a_trace_shows_a_failed_tool_execution(api: Api) -> None:
    check = api.ns.trace_indicates_tool_execution_failure
    assert await api.call(check, {"messages": [FAILED_TOOL]}) is True
    assert await api.call(check, [FAILED_TOOL]) is True
    assert await api.call(check, {"messages": [{"role": "user", "content": "hi"}]}) is False
    assert await api.call(check) is False
