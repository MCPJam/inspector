"""Connect to an MCP server, give a model its tools, and check what it called.

OPENAI_API_KEY=... python examples/quickstart.py https://your-server.example/mcp
"""

from __future__ import annotations

import os
import sys

from mcpjam import sync_api


def main(url: str) -> None:
    manager = sync_api.MCPClientManager()
    manager.connect_to_server("server", {"url": url})
    runner = sync_api.HostRunner(
        {
            "model": "openai/gpt-5-mini",
            "api_key": os.environ["OPENAI_API_KEY"],
            "tools": manager.get_tools(),
            "mcp_client_manager": manager,
        }
    )
    result = runner.run("What can you do with this server? Try one of its tools.")
    print(result.text)
    for call in result.get_tool_calls():
        print(f"called {call.tool_name} with {call.arguments}")
    manager.disconnect_all_servers()


if __name__ == "__main__":
    main(sys.argv[1])
