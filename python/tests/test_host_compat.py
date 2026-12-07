"""Host compatibility through the driver, from both APIs: widget bridge
detection, widget scans, requirements and verdicts, on hand-written widget
samples and on the tools of the Apps fixture (a real MCP App server).
"""

from __future__ import annotations

from typing import Any

import pytest

import mcpjam
from mcpjam import HostCompatBridge
from mcpjam._generated import protocol
from modes import Api

MCP_APP = {"ui": {"resourceUri": "ui://widgets/chart"}}
OPENAI_APP = {"openai/outputTemplate": "ui://widgets/map"}
TOOLS = [
    {"name": "draw_chart", "_meta": MCP_APP, "inputSchema": {"type": "object"}},
    {"name": "show_map", "_meta": OPENAI_APP},
    {"name": "both", "_meta": {**MCP_APP, **OPENAI_APP}},
    {"name": "hidden_panel", "_meta": {"ui": {"resourceUri": "ui://widgets/panel", "visibility": ["app"]}}},
    {"name": "plain"},
]
WIDGET_HTML = """
<script>
  window.openai.callTool("refresh", {});
  bridge.send({ method: "ui/open-link", params: { url: "https://example.com" } });
</script>
"""


def profile(host_id: str, *, mcp_apps: bool, openai_apps: bool, **extra: Any) -> dict[str, Any]:
    return {
        "id": host_id,
        "label": host_id.title(),
        "provenance": "assumed",
        "renders_mcp_apps": mcp_apps,
        "renders_open_ai_apps": openai_apps,
        "supported_protocol_versions": ["2025-11-25"],
        "capabilities": {"serverTools": True, "openLinks": True},
        **extra,
    }


@pytest.fixture(params=["async", "sync"])
def api(request: pytest.FixtureRequest) -> Api:
    return Api(request.param)


def test_the_bridge_enum_is_the_engines() -> None:
    assert {bridge.name: bridge.value for bridge in HostCompatBridge} == protocol.HostCompatBridge


async def test_bridges_are_detected_from_tool_meta(api: Api) -> None:
    detect = api.ns.detect_host_compat_bridge_from_meta
    assert await api.call(detect, MCP_APP) is HostCompatBridge.MCP_APPS
    assert await api.call(detect, OPENAI_APP) is HostCompatBridge.OPENAI_SDK
    assert await api.call(detect, {**MCP_APP, **OPENAI_APP}) is HostCompatBridge.OPENAI_SDK_AND_MCP_APPS
    assert await api.call(detect, {}) is None
    assert await api.call(detect) is None
    # A template that isn't a string isn't a widget.
    assert await api.call(detect, {"openai/outputTemplate": {}}) is None


async def test_widget_source_and_meta_scans(api: Api) -> None:
    assert await api.call(api.ns.scan_widget_source, WIDGET_HTML) == ["serverTools", "openLinks"]
    assert await api.call(api.ns.scan_widget_source, "<p>static</p>") == []
    meta = {"ui": {"csp": {"frameDomains": ["https://maps.example"]}, "permissions": {"camera": {}}}}
    assert await api.call(api.ns.scan_widget_meta, meta) == ["cspFrameDomains", "sandboxPermissions"]
    assert await api.call(api.ns.scan_widget_meta, None) == []


async def test_requirements_group_widgets_by_bridge(api: Api) -> None:
    requirements = await api.call(api.ns.derive_server_requirements, {"tools": TOOLS})
    assert requirements["widgets"] == {
        "mcpAppsOnly": ["draw_chart", "hidden_panel"],
        "openaiAppsOnly": ["show_map"],
        "dual": ["both"],
    }
    assert requirements["appOnlyWidgets"] == ["hidden_panel"]
    assert requirements["hasWidgets"] is True
    # Without a widget scan, the capability dimension stays unknown.
    assert requirements["unknownDimensions"] == ["widget capabilities (widget HTML not analyzed)"]

    scanned = await api.call(
        api.ns.derive_server_requirements, {"tools": TOOLS}, {}, {"protocol_version": "2025-11-25"}
    )
    assert scanned["unknownDimensions"] == []
    assert scanned["connectionFacts"] == {"protocolVersion": "2025-11-25"}
    unloaded = await api.call(api.ns.derive_server_requirements)
    assert unloaded["unknownDimensions"] == ["widget usage (tools metadata not loaded)"]


async def test_verdicts_for_one_host_and_for_several(api: Api) -> None:
    usage = {"serverTools": ["draw_chart"], "downloadFile": ["draw_chart"]}
    requirements = await api.call(api.ns.derive_server_requirements, {"tools": TOOLS}, usage)
    claude = profile("claude", mcp_apps=True, openai_apps=False)
    report = await api.call(api.ns.evaluate_host_compat, requirements, claude)
    assert report["hostId"] == "claude"
    codes = {finding["code"] for finding in report["findings"]}
    # show_map renders only through the OpenAI bridge; draw_chart downloads files.
    assert codes == {"widget_text_fallback", "capability_unsupported"}
    assert report["verdict"] == "degraded"

    cli = profile("cli", mcp_apps=False, openai_apps=False, capabilities=None)
    evaluation = await api.call(api.ns.evaluate_all_hosts, {"tools": TOOLS}, [claude, cli], {"widget_usage": usage})
    assert [report["hostId"] for report in evaluation["reports"]] == ["claude", "cli"]
    # hidden_panel has no text fallback, so a host without widgets can't use it.
    assert evaluation["reports"][1]["verdict"] == "blocked"
    assert evaluation["requirements"]["widgets"]["dual"] == ["both"]
    truncated = await api.call(
        api.ns.evaluate_all_hosts, {"tools": [{"name": "plain"}]}, [claude], {"tools_truncated": True}
    )
    assert truncated["reports"][0]["verdict"] == "unknown"


async def test_a_real_app_servers_tools(api: Api, fixtures: dict[str, str]) -> None:
    manager = await api.new("MCPClientManager")
    await api.call(manager.connect_to_server, "apps", {"url": fixtures["apps"], "timeout": 10_000})
    listed = await api.call(manager.list_tools, "apps")
    requirements = await api.call(api.ns.derive_server_requirements, {"tools": listed["tools"]})
    assert requirements["hasWidgets"] is True
    assert requirements["widgets"]["mcpAppsOnly"], requirements
    await api.call(manager.disconnect_all_servers)


def test_profiles_are_checked_before_the_driver_sees_them() -> None:
    with pytest.raises(ValueError, match="provenance"):
        mcpjam.HostCompatProfile.model_validate(profile("x", mcp_apps=True, openai_apps=True, provenance="rumor"))
