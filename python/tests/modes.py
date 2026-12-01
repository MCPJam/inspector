"""Helpers for running one test body against the async and the sync API.

``api.call`` awaits an async method, or runs a sync one on a worker thread
(which has no event loop, as in a plain sync test).
"""

from __future__ import annotations

import asyncio
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import mcpjam
from conftest import accept_all
from mcpjam import sync_api


class Api:
    def __init__(self, mode: str) -> None:
        self.mode = mode
        self.ns: Any = mcpjam if mode == "async" else sync_api

    async def call(self, method: Callable[..., Any], *args: Any) -> Any:
        if self.mode == "async":
            return await method(*args)
        return await asyncio.to_thread(method, *args)

    async def new(self, cls_name: str, *args: Any) -> Any:
        """Sync constructors start the driver, so they run off the loop too."""
        return await asyncio.to_thread(getattr(self.ns, cls_name), *args)

    def execute(self, body: Callable[[Any], Any]) -> Callable[..., Any]:
        """An ``execute`` in this mode's style that runs ``body(result)`` on one prompt."""
        if self.mode == "async":

            async def run_async(executor: Any, _context: Any) -> None:
                body(await executor.run("please confirm"))

            return run_async

        def run_sync(executor: Any, _context: Any) -> None:
            body(executor.run("please confirm"))

        return run_sync


#: The FastMCP test server as a stdio subprocess the driver starts.
STDIO = {"command": sys.executable, "args": [str(Path(__file__).with_name("server_under_test.py"))]}


async def eventually(check: Callable[[], bool], seconds: float = 5) -> None:
    """Loggers are fire-and-forget, so their events can trail the call."""
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline, "the event never arrived"
        await asyncio.sleep(0.02)


async def connected(api: Api, fixtures: dict[str, str]) -> Any:
    manager = await api.new("MCPClientManager")
    await api.call(manager.set_mrtr_input_collector, "fixture", accept_all)
    config = {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}
    await api.call(manager.connect_to_server, "fixture", config)
    return manager
