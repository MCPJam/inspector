"""Python functions the driver calls while one of its methods runs.

Placement rules (engineering spec, "Sync API and event loops"):

* A ``def`` callback runs on a thread of its own, never on the driver's loop
  thread. A pool sized to the concurrency would deadlock: at concurrency 5,
  five ``execute`` callbacks can each wait on a call whose own callback (a
  form-schema selector) then needs a sixth thread.
* An ``async def`` callback runs on the event loop of the Python call that
  caused it, else on the loop that registered it, so it can use objects bound
  to that loop (an ``httpx.AsyncClient`` from a fixture, say).
"""

from __future__ import annotations

import asyncio
import inspect
import itertools
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

from .errors import CallbackPlacementError

# Idle threads are reused; the bound only guards against runaway recursion.
_MAX_CALLBACK_THREADS = 4096


@dataclass(frozen=True)
class Origin:
    """Where a Python call to the driver came from."""

    loop: asyncio.AbstractEventLoop | None


@dataclass
class _Entry:
    fn: Callable[..., Any]
    registered_on: asyncio.AbstractEventLoop | None


def _running_loop() -> asyncio.AbstractEventLoop | None:
    try:
        return asyncio.get_running_loop()
    except RuntimeError:
        return None


def is_async(fn: Callable[..., Any]) -> bool:
    call: object = getattr(fn, "__call__", None)  # noqa: B004 - an instance with an async __call__ counts
    return inspect.iscoroutinefunction(fn) or inspect.iscoroutinefunction(call)


class CallbackRegistry:
    """Callbacks the driver may call, each kept until its owner (a handle) goes."""

    def __init__(self) -> None:
        self._ids = itertools.count(1)
        self._entries: dict[str, _Entry] = {}
        self._owned: dict[object, set[str]] = {}
        self._lock = threading.Lock()
        self._threads = ThreadPoolExecutor(_MAX_CALLBACK_THREADS, thread_name_prefix="mcpjam-callback")

    def register(self, fn: Callable[..., Any], owner: object = None) -> dict[str, str]:
        """Returns the wire reference for ``fn``, kept until ``owner`` is released."""
        with self._lock:
            callback_id = f"py{next(self._ids)}"
            self._entries[callback_id] = _Entry(fn, _running_loop())
            if owner is not None:
                self._owned.setdefault(owner, set()).add(callback_id)
        return {"$callback": callback_id}

    def rebind(self, owner: object, new_owner: object) -> None:
        with self._lock:
            moved = self._owned.pop(owner, set())
            if moved:
                self._owned.setdefault(new_owner, set()).update(moved)

    def release_owner(self, owner: object) -> None:
        with self._lock:
            for callback_id in self._owned.pop(owner, set()):
                self._entries.pop(callback_id, None)

    def release(self, ref: dict[str, str]) -> None:
        with self._lock:
            self._entries.pop(ref["$callback"], None)

    async def invoke(self, callback_id: str, args: list[Any], cause: Origin | None) -> Any:
        """Runs a callback for the driver. Called on the driver's loop."""
        entry = self._entries.get(callback_id)
        if entry is None:
            raise KeyError(f"Unknown callback {callback_id}; it was released.")
        if is_async(entry.fn):
            target = next(
                (
                    loop
                    for loop in (cause.loop if cause else None, entry.registered_on)
                    if loop is not None and loop.is_running() and not loop.is_closed()
                ),
                None,
            )
            if target is None:
                name = getattr(entry.fn, "__qualname__", repr(entry.fn))
                raise CallbackPlacementError(
                    f"The async callback {name} has no running event loop to run on: neither the loop of "
                    "the call that caused it nor the one it was registered on is running. Pass a plain "
                    "function, or keep that loop running while the driver may call back."
                )
            future = asyncio.run_coroutine_threadsafe(entry.fn(*args), target)
            return await asyncio.wrap_future(future)
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._threads, lambda: entry.fn(*args))

    def close(self) -> None:
        self._threads.shutdown(wait=False, cancel_futures=True)
