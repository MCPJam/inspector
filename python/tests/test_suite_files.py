"""Suite files and saved clients, end to end against the driver fixtures.

The scripted LLM is reached through the built-in ``openai`` provider (BYOK)
or an MCPJam lease (saved clients); the fake backend starts runs, takes
payments, mints leases, serves the saved client and receives uploads.
"""

from __future__ import annotations

import os
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import pytest

import mcpjam
from modes import Api, connected, eventually, fixture_calls

#: One case the scripted model passes, one whose assertion it never meets.
PASSING_SUITE = """schemaVersion: "2"
mode: agentWorkflow
reportingMode: standard
suite:
  id: s_driver_fixture
  name: driver fixture suite
target:
  servers:
    - name: fixture
defaults:
  judge:
    enabled: false
  model: openai/gpt-5-mini
  iterations: 1
  passThreshold: 1
  validity: {}
cases:
  - id: c_echoes
    title: echoes through the fixture server
    steps:
      - id: s1
        kind: prompt
        prompt: Please echo hello
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: echo
"""
SUITE = (
    PASSING_SUITE
    + """\
  - id: c_never_echoes
    title: expects an echo the model never makes
    steps:
      - id: s1
        kind: prompt
        prompt: Just say hi
      - id: a1
        kind: assert
        assertion:
          type: toolCalledAtLeastOnce
          toolName: echo
"""
)

PROJECT = "proj_fixture"


@pytest.mark.parametrize(("target", "args"), [("fixture", ["--server-name", "fixture"]), ("server", [])])
def test_suite_file_example_binds_target(
    tmp_path: Path, fixtures: dict[str, str], target: str, args: list[str]
) -> None:
    suite = tmp_path / "suite.yaml"
    suite.write_text(PASSING_SUITE.replace("    - name: fixture", f"    - name: {target}"), encoding="utf-8")
    example = Path(__file__).resolve().parents[1] / "examples" / "run_suite_file.py"
    result = subprocess.run(
        [sys.executable, str(example), str(suite), fixtures["mrtr"], *args],
        cwd=tmp_path,
        env={
            **os.environ,
            "OPENAI_API_KEY": "sk-openai-fixture",
            "OPENAI_BASE_URL": fixtures["llm"],
            "PYTHONIOENCODING": "utf-8",
        },
        capture_output=True,
        encoding="utf-8",
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stderr + result.stdout
    assert "Local run — PASSED" in result.stdout
    junit = ET.parse(tmp_path / "mcpjam-junit.xml").getroot()
    assert junit.attrib["tests"] == "1"
    assert junit.attrib["failures"] == "0"


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def byok(fixtures: dict[str, str], **extra: Any) -> dict[str, Any]:
    """BYOK through the built-in ``openai`` provider, pointed at the scripted LLM."""
    return {
        "servers": {
            "fixture": {
                "config": {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28"},
                "source": "driver-fixture",
            }
        },
        "inference": {
            "mode": "byok",
            "provider_keys": {"openai": "sk-openai-fixture"},
            "base_urls": {"openai": fixtures["llm"]},
        },
        **extra,
    }


async def test_a_passing_case_starts_a_run_and_pays_for_it(api: Api, fixtures: dict[str, str]) -> None:
    before = fixture_calls(fixtures)
    progress: list[Any] = []
    result = await api.call(
        api.ns.run_suite_file, SUITE, byok(fixtures, case_ids=["c_echoes"], on_progress=progress.append)
    )
    assert result["verdict"] == "passed" and result["passed"] is True
    assert result["termination"] == "completed"
    [case] = result["cases"]
    assert case["caseId"] == "c_echoes" and case["rail"] == "byok"
    [iteration] = case["iterations"]
    assert iteration["taskVerdict"] == "passed"
    assert [(call["toolName"], call["arguments"]) for call in iteration["toolCalls"]] == [("echo", {"text": "hello"})]
    after = fixture_calls(fixtures)
    assert after["startRuns"] - before["startRuns"] == 1
    assert after["payments"] - before["payments"] == 1
    assert after["runStarts"][-1]["project"] == "default"
    assert len(after["reports"]) == len(before["reports"])
    await eventually(lambda: len(progress) > 0)


async def test_a_failing_case_gives_a_report_every_renderer_takes(api: Api, fixtures: dict[str, str]) -> None:
    result = await api.call(api.ns.run_suite_file, SUITE, byok(fixtures, case_ids=["c_never_echoes"]))
    assert result["verdict"] == "failed"
    assert result["decision"]["reasons"] == ["casePassRateBelowThreshold"]
    report = result["report"]
    assert isinstance(report, api.ns.StructuredRunReport)
    assert report.data["kind"] == "eval-local-run" and report.data["verdict"] == "failed"
    rendered = await api.call(api.ns.render_structured_run_json, report)
    assert rendered["kind"] == "eval-local-run" and rendered["verdict"] == "failed"
    junit = await api.call(api.ns.render_structured_run_junit_xml, report)
    assert '<testsuites name="eval-local-run"' in junit and 'failures="1"' in junit
    html = await api.call(api.ns.render_structured_run_html, report)
    assert html.lstrip().lower().startswith("<!doctype html")
    summary = await api.call(api.ns.format_local_eval_run_summary, report)
    assert "Local run — FAILED" in summary
    assert 'tool "echo" was never called' in summary


def resolver(api: Api, fixtures: dict[str, str], seen: list[str]) -> Any:
    """``resolve_mcpjam`` in this mode's style; ``get_auth`` notes each call."""
    connection = {"base_url": fixtures["mcpjam"], "project_id": PROJECT}
    if api.mode == "async":

        async def get_auth_async() -> str:
            seen.append("get_auth")
            return "sk_test_fixture"

        async def resolve_async() -> dict[str, Any]:
            seen.append("resolve")
            return {**connection, "get_auth": get_auth_async}

        return resolve_async

    def get_auth() -> str:
        seen.append("get_auth")
        return "sk_test_fixture"

    def resolve() -> dict[str, Any]:
        seen.append("resolve")
        return {**connection, "get_auth": get_auth}

    return resolve


async def test_hosted_inference_runs_on_a_lease_from_resolve_mcpjam(api: Api, fixtures: dict[str, str]) -> None:
    before = fixture_calls(fixtures)
    seen: list[str] = []
    options = byok(fixtures, case_ids=["c_echoes"])
    options["inference"] = {"mode": "mcpjam", "resolve_mcpjam": resolver(api, fixtures, seen)}
    result = await api.call(api.ns.run_suite_file, SUITE, options)
    assert result["verdict"] == "passed"
    [case] = result["cases"]
    assert case["rail"] == "mcpjam" and case["effectiveModel"] == "mcpjam/openai/gpt-5-mini"
    after = fixture_calls(fixtures)
    [lease] = after["leases"][len(before["leases"]) :]
    assert lease["project"] == PROJECT and lease["model"] == "openai/gpt-5-mini"
    assert len(after["revokes"]) - len(before["revokes"]) == 1
    assert after["runStarts"][-1]["project"] == PROJECT
    assert seen[0] == "resolve" and "get_auth" in seen


async def test_a_bad_resolve_mcpjam_answer_refuses_the_run(api: Api, fixtures: dict[str, str]) -> None:
    def resolve() -> dict[str, Any]:
        return {"base_url": fixtures["mcpjam"], "project_id": PROJECT, "get_auth": "not a function"}

    options = byok(fixtures, case_ids=["c_echoes"])
    options["inference"] = {"mode": "mcpjam", "resolve_mcpjam": resolve}
    with pytest.raises(mcpjam.SuiteFileRunError) as caught:
        await api.call(api.ns.run_suite_file, SUITE, options)
    assert caught.value.engine_code == "CREDENTIALS_MISSING"
    assert "get_auth must be a function" in str(caught.value)


async def test_an_invalid_file_raises_suite_file_run_error_before_anything_is_sent(
    api: Api, fixtures: dict[str, str]
) -> None:
    before = fixture_calls(fixtures)["startRuns"]
    with pytest.raises(mcpjam.SuiteFileRunError) as caught:
        await api.call(api.ns.run_suite_file, 'schemaVersion: "2"\ncases: nope\n', byok(fixtures))
    error = caught.value
    assert error.engine_code == "SUITE_FILE_INVALID"
    assert (error.phase, error.category) == ("validation", "usage")
    assert error.details is not None
    assert any(problem.get("pointer") == "cases" for problem in error.details["problems"])
    assert fixture_calls(fixtures)["startRuns"] == before


async def echo_async(executor: Any, _context: Any) -> None:
    await executor.run("Please echo hello")


def echo_sync(executor: Any, _context: Any) -> None:
    executor.run("Please echo hello")


def echo_test(api: Api) -> dict[str, Any]:
    """An EvalTest that asks for an echo and expects the echo tool."""
    return {
        "id": "c_echo",
        "name": "echoes",
        "execute": echo_async if api.mode == "async" else echo_sync,
        "expected_tool_calls": [{"tool_name": "echo"}],
    }


async def test_run_with_client_runs_on_the_saved_client_and_uploads(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    suite = await api.new("EvalSuite", {"name": f"saved client checks {api.mode}"})
    suite.add(await api.new("EvalTest", echo_test(api)))
    before = fixture_calls(fixtures)
    client = {
        "client": "My client",
        "project_id": PROJECT,
        "api_key": "sk_test_fixture",
        "manager": manager,
        "base_url": fixtures["mcpjam"],
    }
    try:
        result = await api.call(suite.run_with_client, client, {"iterations": 2})
    finally:
        await api.call(manager.disconnect_all_servers)
    assert result["aggregate"]["iterations"] == 2 and result["aggregate"]["successes"] == 2
    after = fixture_calls(fixtures)
    assert after["clientReads"][len(before["clientReads"]) :] == [{"project": PROJECT, "client": "My client"}]
    assert after["payments"] - before["payments"] == 2
    [lease] = after["leases"][len(before["leases"]) :]
    assert lease["project"] == PROJECT and lease["model"] == "openai/gpt-5-mini"
    [upload] = after["reports"][len(before["reports"]) :]
    body = upload["body"]
    assert body["suiteName"] == f"saved client checks {api.mode}"
    assert body["selectedClient"]["name"] == "My client"
    assert body["selectedClient"]["versionNumber"] == 3
    assert [(r["caseId"], r["passed"], r["provider"]) for r in body["results"]] == [("c_echo", True, "mcpjam")] * 2


async def test_an_unknown_saved_client_is_refused_before_anything_runs(api: Api, fixtures: dict[str, str]) -> None:
    manager = await api.new("MCPClientManager")
    suite = await api.new("EvalSuite", {"name": "saved client checks"})
    suite.add(await api.new("EvalTest", echo_test(api)))
    before = fixture_calls(fixtures)
    client = {
        "client": "Unknown client",
        "project_id": PROJECT,
        "api_key": "sk_test_fixture",
        "manager": manager,
        "base_url": fixtures["mcpjam"],
    }
    with pytest.raises(mcpjam.EngineError) as caught:
        await api.call(suite.run_with_client, client, {"iterations": 1})
    assert caught.value.engine_code == "NOT_FOUND"
    after = fixture_calls(fixtures)
    assert len(after["clientReads"]) - len(before["clientReads"]) == 1
    assert after["startRuns"] == before["startRuns"]
