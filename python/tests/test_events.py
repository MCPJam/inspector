"""MCP Events through the driver, from both APIs, against the official-server
events fixture (which takes plain-http callbacks, its labelled development
mode). Each test uses its own document id, since the fixture's event log is
shared by the session.
"""

from __future__ import annotations

import json
import urllib.request
from collections.abc import Callable
from typing import Any

import pytest

import mcpjam
from modes import Api, connected, eventually

SERVER = "events"


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def emit(fixtures: dict[str, str], name: str, data: dict[str, Any]) -> dict[str, Any]:
    body = json.dumps({"name": name, "data": data}).encode()
    request = urllib.request.Request(f"{fixtures['eventsControl']}/emit", data=body, method="POST")  # noqa: S310
    request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request) as response:  # noqa: S310 - local fixture
        return json.load(response)


def comment(document_id: str, text: str = "nice") -> dict[str, Any]:
    return {"document_id": document_id, "comment_id": f"{document_id}-1", "text": text}


async def events_manager(api: Api, fixtures: dict[str, str]) -> Any:
    manager = await api.new("MCPClientManager")
    await api.call(manager.connect_to_server, SERVER, {"url": fixtures["events"], "timeout": 10_000})
    return manager


def record(document_id: str, mode: str, **extra: Any) -> dict[str, Any]:
    return {
        "id": f"esub_{document_id}",
        "projectId": "proj_1",
        "environmentId": None,
        "bindingKey": "binding_1",
        "serverId": SERVER,
        "profile": mcpjam.DRAFT_PROFILE_ID,
        "eventName": "comment.created",
        "arguments": {"document_id": document_id},
        "mode": mode,
        "desiredState": "active",
        "observedState": "pending",
        "generation": 1,
        "nextActionAt": 0,
        "consecutiveFailures": 0,
        **extra,
    }


def rpc_for(api: Api, manager: Any) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """The coordinator's ``rpc``: the manager's four events calls, in this mode's style."""
    calls = {
        "list": "list_server_events",
        "poll": "poll_server_events",
        "subscribe": "subscribe_server_events",
        "unsubscribe": "unsubscribe_server_events",
    }

    def bound(call: str, server_id: str) -> Callable[[dict[str, Any]], Any]:
        method = getattr(manager, call)
        if api.mode == "sync":
            return lambda params: method(server_id, params)

        async def forward(params: dict[str, Any]) -> Any:
            return await method(server_id, params)

        return forward

    return lambda rec: {name: bound(call, rec["serverId"]) for name, call in calls.items()}


def event_ids(read: dict[str, Any], logical_id: str) -> list[str]:
    return [
        entry["eventId"]
        for entry in read["entries"]
        if entry["kind"] == "event" and entry["logicalSubscriptionId"] == logical_id
    ]


async def test_list_poll_and_unsubscribe_through_a_manager(api: Api, fixtures: dict[str, str]) -> None:
    manager = await events_manager(api, fixtures)
    support = await api.call(manager.ensure_events_support, SERVER)
    assert support["declared"] is True and support["handshakeObserved"] is True
    listed = await api.call(manager.list_server_events, SERVER)
    assert "comment.created" in [event["name"] for event in listed["events"]]

    document = f"doc-poll-{api.mode}"
    params = {"name": "comment.created", "arguments": {"document_id": document}, "cursor": None}
    first = await api.call(manager.poll_server_events, SERVER, params)
    assert first["events"] == [] and first["cursor"]
    emit(fixtures, "comment.created", comment(document))
    second = await api.call(manager.poll_server_events, SERVER, {**params, "cursor": first["cursor"]})
    assert [event["data"]["document_id"] for event in second["events"]] == [document]

    gone = {
        "name": "comment.created",
        "arguments": {"document_id": document},
        "delivery": {"url": "http://127.0.0.1:9/x"},
    }
    assert await api.call(manager.unsubscribe_server_events, SERVER, gone) == "already-gone"
    await api.call(manager.disconnect_all_servers)


async def test_a_server_without_events_raises_the_wire_error(api: Api, fixtures: dict[str, str]) -> None:
    manager = await connected(api, fixtures)
    params = {"name": "comment.created", "arguments": {}, "cursor": None}
    with pytest.raises(mcpjam.MCPEventsWireError) as raised:
        await api.call(manager.poll_server_events, "fixture", params)
    assert raised.value.method == "events/poll"
    assert raised.value.server_id == "fixture"
    assert raised.value.handshake_observed is True
    await api.call(manager.disconnect_all_servers)


async def test_a_poll_coordinator_appends_to_the_inbox(api: Api, fixtures: dict[str, str]) -> None:
    manager = await events_manager(api, fixtures)
    inbox = await api.new("MemoryEventInbox", {"public_origin": "https://hooks.test"})
    # The inbox comes back from a callback, so it crosses as a handle in an answer.
    options = {"rpc": rpc_for(api, manager), "inbox": lambda _record: inbox}
    coordinator = await api.new("EventsCoordinator", options)
    document = f"doc-coordinator-{api.mode}"
    rec = record(document, "poll")

    started = await api.call(coordinator.step, rec)
    assert started["appended"] == 0 and started["patch"]["lastCursor"]
    rec = await api.call(api.ns.apply_subscription_patch, rec, started)
    assert rec["lastCursor"] == started["patch"]["lastCursor"]
    emit(fixtures, "comment.created", comment(document))
    polled = await api.call(coordinator.step, rec)
    assert polled["appended"] == 1
    read = await api.call(inbox.read)
    assert len(event_ids(read, rec["id"])) == 1
    await api.call(manager.disconnect_all_servers)


async def test_a_push_stream_delivers_into_the_inbox(api: Api, fixtures: dict[str, str]) -> None:
    manager = await events_manager(api, fixtures)
    inbox = await api.new("MemoryEventInbox", {"public_origin": "https://hooks.test"})
    port = await api.call(api.ns.create_manager_push_port, manager, SERVER)
    assert isinstance(port, api.ns.EventsPushPort)
    runtime = await api.new("EventsPushRuntime", {"port": port, "inbox": inbox, "max_backoff_ms": 200})
    opens: list[dict[str, Any]] = []
    cursors: list[str | None] = []
    document = f"doc-push-{api.mode}"
    rec = record(document, "push", lastCursor=None)

    stream = await api.call(runtime.start, rec, {"on_open": opens.append, "on_cursor": cursors.append})
    assert isinstance(stream, api.ns.EventsPushStream)
    await eventually(lambda: bool(opens))
    assert opens[0]["reason"] == "start"
    assert await api.call(runtime.open_stream_count) == 1
    stored = emit(fixtures, "comment.created", comment(document))

    # The fixture's cursors are its log positions.
    await eventually(lambda: f"c{stored['position']}" in cursors)
    assert event_ids(await api.call(inbox.read), rec["id"]) == [stored["eventId"]]
    assert await api.call(stream.cursor) == f"c{stored['position']}"
    await api.call(stream.stop)
    await api.call(runtime.close)
    assert await api.call(runtime.open_stream_count) == 0
    await api.call(manager.disconnect_all_servers)


async def test_an_event_step_runs_through_an_executor(api: Api, fixtures: dict[str, str]) -> None:
    from conftest import runner_config

    manager = await connected(api, fixtures)
    tools = await api.call(manager.get_tools)
    runner = await api.new("HostRunner", runner_config(fixtures, tools, manager))
    step = {
        "instructions": "Summarize the new comment.",
        "event": {"name": "comment.created", "data": comment("doc-step")},
        "source": {"server_name": "docs"},
    }
    result = await api.call(api.ns.run_event_step, runner, step)
    assert isinstance(result, api.ns.PromptResult)
    assert result.text == "hello"
    prompt = result.get_prompt()
    assert '<event-data untrusted="true">' in prompt and "doc-step" in prompt
    await api.call(manager.disconnect_all_servers)


async def test_events_conformance_with_a_plain_http_receiver(api: Api, fixtures: dict[str, str]) -> None:
    manager = await events_manager(api, fixtures)
    receiver = await api.call(api.ns.start_events_conformance_receiver)
    assert receiver.insecure is True and receiver.origin.startswith("http://")
    document = f"doc-conformance-{api.mode}"

    def trigger(name: str, args: dict[str, Any]) -> None:
        emit(fixtures, name, {**args, "comment_id": f"{document}-c", "text": "conformance"})

    config = {
        "manager": manager,
        "server_id": SERVER,
        "profile": mcpjam.DRAFT_PROFILE_ID,
        "receiver": receiver,
        "event_arguments": {"comment.created": {"document_id": document}},
        "trigger_event": trigger,
        "run_timeout_seconds": 10,
    }
    result = await api.call(api.ns.run_events_conformance, config)
    # A plain-http receiver is a labelled override that never passes.
    assert result["overrides"] == ["insecure-local-receiver"]
    assert result["passed"] is False
    statuses = {check["id"]: check["status"] for check in result["checks"]}
    assert statuses["events-capability-declared"] == "passed"
    assert statuses["events-poll-null-cursor"] == "passed", result["checks"]
    await api.call(receiver.close)
    await api.call(manager.disconnect_all_servers)


async def test_no_delivery_waits_for_the_run_deadline(api: Api, fixtures: dict[str, str]) -> None:
    manager = await events_manager(api, fixtures)
    config = {
        "manager": manager,
        "server_id": SERVER,
        "profile": mcpjam.DRAFT_PROFILE_ID,
        "run_timeout_seconds": 1,
        "wait_for_event_ms": 100,
        "check_ids": ["events-poll-delivery"],
        "targets": {
            "poll": {
                "event_name": "comment.created",
                "arguments": {"document_id": f"no-delivery-{api.mode}"},
                "wait_for_event_ms": 100,
                "trigger": {"kind": "wait"},
            }
        },
    }
    try:
        result = await api.call(api.ns.run_events_conformance, config)
        assert result["timedOut"] is True
        assert result["outcome"] == "incomplete"
        assert result["durationMs"] >= 950
    finally:
        await api.call(manager.disconnect_all_servers)


async def test_combined_run_accepts_event_options_and_one_deadline(api: Api, fixtures: dict[str, str]) -> None:
    result = await api.call(
        api.ns.run_conformance,
        {
            "server": {"url": fixtures["events"]},
            "suites": ["events", "protocol"],
            "events": {"check_ids": ["events-capability-declared"]},
            "protocol": {"check_ids": ["server-initialize"]},
            "run_timeout_seconds": 10,
        },
    )
    assert set(result["reports"]) == {"events", "protocol"}
    assert result["reports"]["events"]["outcome"] == "passed"


async def test_binding_keys_and_patches(api: Api) -> None:
    binding = {"server_id": "srv", "credential_owner_user_id": "user_1", "credential_fingerprint": None}
    key = await api.call(api.ns.compute_binding_key, binding)
    assert isinstance(key, str) and key
    assert await api.call(api.ns.compute_binding_key, binding) == key
    other = await api.call(api.ns.compute_binding_key, {**binding, "credential_fingerprint": "fp"})
    assert other != key

    rec = record("doc-patch", "poll", lastCursor="c9")
    # A null in a patch clears the field; it isn't dropped on the way.
    outcome = {"patch": {"lastCursor": None, "observedState": "active"}, "nextActionAt": 5}
    patched = await api.call(api.ns.apply_subscription_patch, rec, outcome)
    assert patched["lastCursor"] is None
    assert patched["observedState"] == "active"
    assert patched["nextActionAt"] == 5


def test_events_check_inputs_round_trip() -> None:
    from mcpjam._generated.protocol import EventsConformanceConfig

    inputs = {
        "events-poll-delivery": {
            "eventName": "build.failed",
            "waitForEventMs": 150000,
            "trigger": {"kind": "tool", "toolName": "publish", "delayMs": 50},
        }
    }
    config = EventsConformanceConfig.model_validate(
        {"manager": {}, "serverId": SERVER, "profile": "beta@c77b843", "checkInputs": inputs, "run_timeout_seconds": 10}
    )
    wire = config.model_dump(by_alias=True, exclude_none=True)
    assert wire["checkInputs"] == inputs
    assert wire["runTimeoutSeconds"] == 10
