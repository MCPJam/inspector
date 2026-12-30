"""Saving results to MCPJam, against the fake backend, from both APIs."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

import mcpjam
from conftest import runner_config
from modes import Api, connected, fail_next, fixture_calls

RESULTS = [{"case_title": "passes", "passed": True}, {"case_title": "fails", "passed": False, "error": "nope"}]
JUNIT = (
    '<testsuite name="s"><testcase name="ok" time="0.1"></testcase>'
    '<testcase name="broken"><failure message="bad"/></testcase></testsuite>'
)


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def reports_since(fixtures: dict[str, str], before: int) -> list[dict[str, Any]]:
    return fixture_calls(fixtures)["reports"][before:]


async def test_report_eval_results_uploads_snake_case_results(api: Api, fixtures: dict[str, str]) -> None:
    before = len(fixture_calls(fixtures)["reports"])
    output = await api.call(api.ns.report_eval_results, {"suite_name": f"py-{api.mode}", "results": RESULTS})
    assert output["runId"].startswith("run_") and output["result"] == "failed"
    [report] = reports_since(fixtures, before)
    assert report["path"] == "report"
    assert [result["caseTitle"] for result in report["body"]["results"]] == ["passes", "fails"]


@pytest.mark.parametrize("method", ["report_eval_results", "report_eval_results_safely"])
async def test_disabled_one_shot_reporting_never_uploads(api: Api, fixtures: dict[str, str], method: str) -> None:
    before = len(fixture_calls(fixtures)["reports"])
    output = await api.call(
        getattr(api.ns, method), {"suite_name": "disabled", "results": RESULTS, "enabled": False, "strict": True}
    )
    assert reports_since(fixtures, before) == []
    assert output is None


async def test_safe_reporting_returns_none_and_strict_raises(api: Api, fixtures: dict[str, str]) -> None:
    fail_next(fixtures, 400)
    assert await api.call(api.ns.report_eval_results_safely, {"suite_name": "py", "results": RESULTS}) is None
    fail_next(fixtures, 400)
    with pytest.raises(mcpjam.EvalReportingError) as raised:
        await api.call(api.ns.report_eval_results, {"suite_name": "py", "results": RESULTS, "strict": True})
    assert raised.value.status_code == 400


async def test_a_reporter_buffers_flushes_and_finalizes(api: Api, fixtures: dict[str, str]) -> None:
    before = len(fixture_calls(fixtures)["reports"])
    # Off the loop: a sync reporter starts the driver, which the loop thread refuses.
    reporter = await asyncio.to_thread(
        api.ns.create_eval_run_reporter, {"suite_name": f"stream-{api.mode}", "strict": True}
    )
    await api.call(reporter.add, RESULTS[0])
    assert await api.call(reporter.get_buffered_count) == 1
    await api.call(reporter.flush)
    await api.call(reporter.record, RESULTS[1])
    output = await api.call(reporter.finalize)
    assert output["runId"].startswith("run_")
    assert await api.call(reporter.get_added_count) == 2
    paths = [report["path"] for report in reports_since(fixtures, before)]
    assert paths[0] == "runs/start" and paths[-1] == "runs/finalize"


async def test_a_reporter_converts_prompts_and_runs(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    prompt = await api.call(runner.run, "please confirm")
    test = await api.new("EvalTest", {"id": "c", "name": "confirms", "execute": api.execute(lambda _r: None)})
    await api.call(test.run, runner, {"iterations": 2})
    # Off the loop: a sync reporter starts the driver, which the loop thread refuses.
    reporter = await asyncio.to_thread(
        api.ns.create_eval_run_reporter, {"suite_name": f"convert-{api.mode}", "strict": True}
    )
    await api.call(reporter.add_from_prompt, prompt, {"case_title": "from prompt"})
    await api.call(reporter.add_from_run, test, {"case_prefix": "run"})
    assert await api.call(reporter.get_added_count) == 3
    assert (await api.call(reporter.finalize))["summary"]["total"] == 3
    await api.call(manager.disconnect_all_servers)


async def test_upload_eval_artifact_parses_junit_and_custom(api: Api) -> None:
    junit = await api.call(
        api.ns.upload_eval_artifact, {"suite_name": "junit", "artifact": JUNIT, "format": "junit-xml"}
    )
    assert junit["summary"]["total"] == 2 and junit["summary"]["failed"] == 1

    def parse(artifact: Any) -> list[dict[str, Any]]:
        return [{"case_title": line, "passed": not line.startswith("x")} for line in str(artifact).split()]

    custom = await api.call(
        api.ns.upload_eval_artifact,
        {"suite_name": "custom", "artifact": "a b xc", "format": "custom", "custom_parser": parse},
    )
    assert custom["summary"]["total"] == 3 and custom["summary"]["passed"] == 2


async def test_upload_eval_artifact_forwards_every_reporting_option(api: Api, fixtures: dict[str, str]) -> None:
    before = len(fixture_calls(fixtures)["reports"])
    await api.call(
        api.ns.upload_eval_artifact,
        {"suite_name": "forwarded", "artifact": JUNIT, "format": "junit-xml", "project": "proj_forwarded"},
    )
    assert {report["project"] for report in reports_since(fixtures, before)} == {"proj_forwarded"}


async def test_junit_artifact_keeps_a_self_closing_testcase_apart(api: Api) -> None:
    junit = '<testsuite><testcase name="ok"/><testcase name="broken"><failure message="bad"/></testcase></testsuite>'
    output = await api.call(
        api.ns.upload_eval_artifact, {"suite_name": "self-closing", "artifact": junit, "format": "junit-xml"}
    )
    assert output["summary"]["total"] == 2 and output["summary"]["failed"] == 1


async def test_upload_eval_artifact_wires_a_custom_parser_given_as_a_model(api: Api) -> None:
    def parse(artifact: Any) -> list[dict[str, Any]]:
        return [{"case_title": line, "passed": True} for line in str(artifact).split()]

    from mcpjam._generated.protocol import UploadEvalArtifactInput

    given = UploadEvalArtifactInput(suite_name="model", artifact="a b", format="custom", custom_parser=parse)
    output = await api.call(api.ns.upload_eval_artifact, given)
    assert output["summary"]["total"] == 2


async def test_upload_eval_artifact_awaits_a_parser_object_with_an_async_call(api: Api) -> None:
    class Parser:
        async def __call__(self, artifact: Any) -> list[dict[str, Any]]:
            return [{"case_title": line, "passed": True} for line in str(artifact).split()]

    output = await api.call(
        api.ns.upload_eval_artifact,
        {"suite_name": "async-call", "artifact": "a b c", "format": "custom", "custom_parser": Parser()},
    )
    assert output["summary"]["total"] == 3


async def test_an_eval_run_reports_with_mcpjam_config(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    before = len(fixture_calls(fixtures)["reports"])
    test = await api.new("EvalTest", {"id": "r", "name": "reported", "execute": api.execute(lambda _r: None)})
    await api.call(test.run, runner, {"iterations": 1, "mcpjam": {"suite_name": f"auto-{api.mode}", "strict": True}})
    assert any(report["path"] in ("report", "runs/finalize") for report in reports_since(fixtures, before))
    await api.call(manager.disconnect_all_servers)
