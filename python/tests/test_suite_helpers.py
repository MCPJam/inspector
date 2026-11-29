"""Helpers that need no suite file: ids, checks, replay data and snapshots."""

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
    await api.call(runner.run, "please confirm")
    snapshot = await api.call(runner.get_host_snapshot)
    assert snapshot is None or isinstance(snapshot, dict)
    await api.call(manager.disconnect_all_servers)
