"""Helpers that need no suite file: ids, checks, replay data and the gate."""

from __future__ import annotations

import re

import pytest

import mcpjam
from conftest import runner_config
from modes import Api, connected


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def test_minted_case_ids_are_opaque_and_fresh() -> None:
    ids = {mcpjam.mint_case_id() for _ in range(200)}
    assert len(ids) == 200
    assert all(re.fullmatch(r"c_[A-Za-z0-9_-]{21}", case_id) for case_id in ids)


def test_standard_checks_are_the_engine_catalog() -> None:
    assert {check["id"] for check in mcpjam.STANDARD_CHECKS} >= {"connection.success"}
    assert all({"id", "name", "kind"} <= check.keys() for check in mcpjam.STANDARD_CHECKS)


def test_tool_error_helpers() -> None:
    assert mcpjam.is_call_tool_result_error({"isError": True, "content": []})
    assert not mcpjam.is_call_tool_result_error({"isError": "yes"})


async def test_trace_part_and_replay_data(api: Api, fixtures: dict[str, str]) -> None:
    part = {"type": "tool-result", "toolName": "confirm", "error": "boom"}
    assert await api.call(api.ns.trace_message_part_indicates_tool_failure, part) is True
    assert await api.call(api.ns.trace_message_part_indicates_tool_failure, {"type": "text"}) is False
    manager = await connected(api, fixtures)
    replay = await api.call(manager.get_server_replay_configs)
    assert [config["serverId"] for config in replay] == ["fixture"]
    runner = await api.new("HostRunner", runner_config(fixtures, await api.call(manager.get_tools), manager))
    assert (await api.call(runner.get_server_replay_configs))[0]["url"] == fixtures["mrtr"]
    await api.call(manager.disconnect_all_servers)


#: One required assertion and the snapshot hashes the engine computes for it
#: (`definitionHash` and `evaluationConfigHash`).
DEFINITION = {
    "scorerId": "tool-called",
    "idSource": "explicit",
    "scorerVersion": "1",
    "implementationHash": "impl-1",
    "deterministic": True,
    "passThreshold": 1,
    "role": "required",
    "onError": "fail",
    "onSkipped": "fail",
}
DEFINITION_HASH = "9597a5c7306db8f53bee072683538e22be32c74e91abf769bd43558f0eb0ff9e"
CONFIG = {"hash": "addc35314b1047971bc5c2d5a9ae0d6c9efe1dc20859b514dc650293ff217846", "definitions": [DEFINITION]}


async def test_gating_evaluators_take_either_row_shape(api: Api) -> None:
    evaluator_row = {
        "schemaVersion": 1,
        "evaluatorId": "tool-called",
        "evaluatorVersion": "1",
        "definitionHash": DEFINITION_HASH,
        "kind": "assertion",
        "status": "scored",
        "score": 1,
        "passThreshold": 1,
        "passed": True,
        "deterministic": True,
    }
    score_row = {
        "scorerId": "tool-called",
        "scorerVersion": "1",
        "definitionHash": DEFINITION_HASH,
        "status": "scored",
        "value": 0,
        "passThreshold": 1,
        "passed": False,
        "deterministic": True,
    }
    passed = await api.call(api.ns.all_gating_evaluators_passed, [evaluator_row], CONFIG)
    assert passed == {"passed": True, "disagreeingScorerIds": [], "unresolvedScorerIds": []}
    failed = await api.call(api.ns.all_gating_evaluators_passed, [score_row], CONFIG)
    assert failed == {"passed": False, "disagreeingScorerIds": ["tool-called"], "unresolvedScorerIds": []}
    with pytest.raises(mcpjam.EngineError):
        await api.call(api.ns.all_gating_evaluators_passed, [{"status": "scored"}], CONFIG)
