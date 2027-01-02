"""Host compatibility: does this MCP server work on host X? Mirrors
``@mcpjam/sdk/host-compat``. Each function runs in the engine; inputs and
results are dicts in the engine's camelCase shape.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from enum import StrEnum
from typing import Any

from ._generated.protocol import (
    EvaluateAllHostsOptions,
    HostCompatProfile,
    HostCompatToolsInput,
)
from ._generated.protocol import detect_host_compat_bridge_from_meta as _detect
from ._generated.protocol import evaluate_all_hosts as _evaluate_all_hosts


class HostCompatBridge(StrEnum):
    """The widget bridge a tool declares in its ``_meta``."""

    #: MCP Apps only (``_meta.ui.resourceUri``).
    MCP_APPS = "mcp-apps"
    #: OpenAI Apps only (``openai/outputTemplate``).
    OPENAI_SDK = "openai-sdk"
    #: Both bridges.
    OPENAI_SDK_AND_MCP_APPS = "openai-sdk-and-mcp-apps"


async def detect_host_compat_bridge_from_meta(tool_meta: Mapping[str, Any] | None = None) -> HostCompatBridge | None:
    """The bridge a tool's ``_meta`` declares, or ``None`` for a tool without a widget."""
    bridge = await _detect(dict(tool_meta) if tool_meta is not None else None)
    return None if bridge is None else HostCompatBridge(bridge)


async def evaluate_all_hosts(
    tools_data: HostCompatToolsInput | Mapping[str, Any] | None,
    profiles: Sequence[HostCompatProfile | Mapping[str, Any]],
    options: EvaluateAllHostsOptions | Mapping[str, Any] | None = None,
) -> Any:
    """Requirements and one report per profile, in the order of ``profiles``."""
    return await _evaluate_all_hosts(profiles, tools_data, options)
