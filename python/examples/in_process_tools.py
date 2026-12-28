"""Call your own MCP server's tools from a test, with the server in process.

Follow "Install from source" in python/README.md first. In the same shell,
run these commands from the repository root. No model key is needed.

    python -m pip install "mcp>=2"
    python python/examples/in_process_tools.py
"""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer

import mcpjam
from mcpjam import sync_api

server = MCPServer("weather")


@server.tool()
def forecast(city: str) -> str:
    """Today's forecast for a city."""
    return f"sunny in {city}"


def main() -> str:
    # The server runs inside this process, so fakes and breakpoints in it work.
    with mcpjam.serve_in_process_sync(server) as served:
        manager = sync_api.MCPClientManager()
        manager.connect_to_server("weather", served.config)
        tools = [tool["name"] for tool in manager.list_tools("weather")["tools"]]
        result = manager.execute_tool("weather", "forecast", {"city": "Lima"})
        manager.disconnect_all_servers()
    text = result["content"][0]["text"]
    print(f"tools: {tools}; forecast: {text}")
    return text


if __name__ == "__main__":
    main()
