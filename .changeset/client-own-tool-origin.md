---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

A harness's own tools named `mcp__<harness id>__…` (Codex's `mcp__codex__…`) are recorded as native, not as MCP server tools, and progressive discovery's `search_mcp_tools` and `load_mcp_tools` carry `_toolOrigin: "builtin"`, so traces no longer count a call to one of them as a call to a tool no server has.
