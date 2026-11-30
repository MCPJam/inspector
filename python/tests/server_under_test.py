"""A FastMCP server that tests run in process."""

from __future__ import annotations

import asyncio
from typing import Any

from fastmcp import FastMCP


def weather(city: str) -> str:
    return f"sunny in {city}"


#: Objects a test fixture created on its own event loop.
shared: dict[str, Any] = {}

mcp = FastMCP("server-under-test")


@mcp.tool
def forecast(city: str) -> str:
    """Reads `weather` at call time, so monkeypatch takes effect."""
    return weather(city)


@mcp.tool
async def guarded_count() -> str:
    """Uses a future and an HTTP client created on the test's loop."""
    lock: asyncio.Lock = shared["lock"]
    async with lock:
        value = await shared["future"]
        response = await shared["client"].get(shared["url"])
    return f"{value}:{response.status_code}"
