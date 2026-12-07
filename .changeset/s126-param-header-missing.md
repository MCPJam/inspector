---
"@mcpjam/sdk": minor
---

Add the S126 conformance check `modern-param-header-missing-rejected` (2026-07-28): a `tools/call` that leaves out an `Mcp-Param-*` header while the body has the value must be refused with HTTP 400 and JSON-RPC `-32020`. It sends one of the run's `fixtures.toolCalls` that sets an `x-mcp-header` argument, with that header left out. It is not applicable without such a tool call. The `mcp-protocol` profile moves to v2026-12-06.7 and scores it.
