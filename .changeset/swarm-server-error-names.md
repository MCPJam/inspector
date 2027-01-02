---
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
"@mcpjam/chat-ui": patch
---

Show the saved MCP server name and underlying transport/timeout reason (connection refused, HTTP 503, timed out) on Swarm launch-failure banners, session failed tool calls, `get_tool_errors`, and `swarms status --launch-failures` while keeping model-visible `error-text` and existing server ID fields unchanged.
