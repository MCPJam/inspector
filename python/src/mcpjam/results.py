"""Checks for ``MCPClientManager.execute_tool`` results.

Ports of ``isCallToolResult`` and ``assertCallToolResult`` from
``sdk/src/mcp-client-manager/result-guards.ts``. A tool call can return a task
envelope instead of a ``CallToolResult``; these tell the two apart. The shared
golden fixture ``call-tool-result`` checks them against the engine.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeGuard, cast


def _is_record(value: object) -> bool:
    # A JavaScript object check: arrays count, null doesn't.
    return isinstance(value, (Mapping, list))


def _optional_str(value: Mapping[str, Any], key: str) -> bool:
    return key not in value or isinstance(value[key], str)


def _is_embedded_resource(value: object) -> bool:
    if not isinstance(value, Mapping):
        return False
    resource = cast(Mapping[str, Any], value)
    return isinstance(resource.get("uri"), str) and any(key in resource for key in ("text", "blob", "_meta"))


def _is_resource_link(value: Mapping[str, Any]) -> bool:
    return (
        isinstance(value.get("uri"), str)
        and all(_optional_str(value, key) for key in ("name", "description", "mimeType"))
        and ("_meta" not in value or _is_record(value["_meta"]))
    )


def _is_content_block(value: object) -> bool:
    if not isinstance(value, Mapping):
        return False
    block = cast(Mapping[str, Any], value)
    kind = block.get("type")
    if kind == "text":
        return isinstance(block.get("text"), str)
    if kind in ("image", "audio"):
        return isinstance(block.get("data"), str) and isinstance(block.get("mimeType"), str)
    if kind == "resource":
        return _is_embedded_resource(block.get("resource"))
    if kind == "resource_link":
        return _is_resource_link(block)
    return False


def is_call_tool_result(value: object) -> TypeGuard[Mapping[str, Any]]:
    """True when ``value`` is a ``CallToolResult``: a ``content`` list of valid blocks."""
    if not isinstance(value, Mapping):
        return False
    content = cast(Mapping[str, Any], value).get("content")
    return isinstance(content, list) and all(_is_content_block(block) for block in cast(list[Any], content))


def assert_call_tool_result(value: object, context: str = "MCP tool call result") -> Mapping[str, Any]:
    """Returns ``value``, unchanged and typed as a read-only mapping, if it's a
    ``CallToolResult``; raises ``TypeError`` otherwise."""
    if not is_call_tool_result(value):
        raise TypeError(f"{context} was not a valid CallToolResult.")
    return value
