"""MCP Events: subscribe by poll, push or webhook, and check a server's events
conformance. Mirrors ``@mcpjam/sdk/events`` and the events conformance runner.

The engine runs the subscriptions. An ``EventsCoordinator``'s ``rpc`` is a
function that, given a subscription record, returns ``list``, ``poll``,
``subscribe`` and ``unsubscribe`` functions, usually bound to a manager. With
the sync API:

    coordinator = sync_api.EventsCoordinator({
        "rpc": lambda record: {
            "list": lambda params: manager.list_server_events(record["serverId"], params),
            "poll": lambda params: manager.poll_server_events(record["serverId"], params),
            "subscribe": lambda params: manager.subscribe_server_events(record["serverId"], params),
            "unsubscribe": lambda params: manager.unsubscribe_server_events(record["serverId"], params),
        },
        "inbox": inbox,
    })

With ``mcpjam`` (async), the four functions are ``async def``. Records,
outcomes and events cross as dicts in the engine's camelCase shape.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, cast

from ._api import PromptResult
from ._generated.protocol import (
    EventsConformanceReceiverMethods,
    EventsConformanceReceiverOptions,
    EventsCoordinatorMethods,
    EventsCoordinatorOptions,
    EventsPushRuntimeMethods,
    EventsPushRuntimeOptions,
    EventsPushStreamMethods,
    EventStepInput,
    MemoryEventInboxMethods,
    MemoryInboxOptions,
    PushStreamCallbacks,
    SubscriptionRecord,
)
from ._generated.protocol import create_manager_push_port as _create_manager_push_port
from ._generated.protocol import run_event_step as _run_event_step
from ._generated.protocol import start_events_conformance_receiver as _start_receiver
from ._runtime.driver import Driver
from ._runtime.remote import Remote, coerce


class MemoryEventInbox(MemoryEventInboxMethods):
    """An in-memory inbox the coordinator and push runtime append events to."""

    def __init__(self, options: MemoryInboxOptions | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._options = options

    def _new_params(self) -> dict[str, Any]:
        return {"options": coerce(self._options, (MemoryInboxOptions,))}


class EventsCoordinator(EventsCoordinatorMethods):
    """Performs one subscription lifecycle transition per ``step``."""

    def __init__(self, options: EventsCoordinatorOptions | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._options = options

    def _new_params(self) -> dict[str, Any]:
        return {"options": coerce(self._options, (EventsCoordinatorOptions,))}


class EventsPushPort(Remote):
    """An ``events/stream`` connection over a manager, from ``create_manager_push_port``."""

    _kind = "EventsPushPort"


class EventsPushStream(EventsPushStreamMethods):
    """One held ``events/stream`` request. ``stop()`` ends it."""


class EventsPushRuntime(EventsPushRuntimeMethods):
    """Holds ``events/stream`` requests open, demuxes them and reconnects."""

    def __init__(self, options: EventsPushRuntimeOptions | Mapping[str, Any], *, driver: Driver | None = None) -> None:
        super().__init__(driver=driver)
        self._options = options

    def _new_params(self) -> dict[str, Any]:
        return {"options": coerce(self._options, (EventsPushRuntimeOptions,))}

    async def start(
        self,
        record: SubscriptionRecord | Mapping[str, Any],
        callbacks: PushStreamCallbacks | Mapping[str, Any] | None = None,
    ) -> EventsPushStream:
        """Opens a stream for ``record``; ``callbacks`` may have ``on_cursor``, ``on_state`` and ``on_open``."""
        started = cast(dict[str, Any], await super().start(record, callbacks))
        return EventsPushStream(driver=self._driver, handle=str(started["handle"]))


class EventsConformanceReceiver(EventsConformanceReceiverMethods):
    """The webhook receiver an events conformance run delivers to. ``close()`` it after."""

    origin: str
    insecure: bool

    def __init__(self, data: Mapping[str, Any], *, driver: Driver | None, handle: str) -> None:
        super().__init__(driver=driver, handle=handle)
        self.origin = str(data["origin"])
        self.insecure = bool(data["insecure"])


async def create_manager_push_port(manager: Remote, server_id: str) -> EventsPushPort:
    """The push port over ``manager``'s connection to ``server_id``."""
    created = cast(dict[str, Any], await _create_manager_push_port(manager, server_id))
    return EventsPushPort(handle=str(created["handle"]))


async def run_event_step(executor: Remote, step: EventStepInput | Mapping[str, Any]) -> PromptResult:
    """Runs an event through ``executor``, with the event in an untrusted data block."""
    result = cast(dict[str, Any], await _run_event_step(executor, step))
    return PromptResult(result["data"], handle=str(result["handle"]))


async def start_events_conformance_receiver(
    options: EventsConformanceReceiverOptions | Mapping[str, Any] | None = None,
) -> EventsConformanceReceiver:
    """Starts the receiver; pass ``tls`` or ``public_origin`` for https, which a passing run needs."""
    started = cast(dict[str, Any], await _start_receiver(options))
    return EventsConformanceReceiver(started["data"], driver=None, handle=str(started["handle"]))
