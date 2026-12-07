---
"@mcpjam/sdk": minor
---

Add the S123 conformance check `modern-param-header-mismatch` (2026-07-28): a `tools/call` whose `Mcp-Param-*` header does not match the body must be refused with HTTP 400 and JSON-RPC `-32020`. It sends one of the run's `fixtures.toolCalls` that sets an `x-mcp-header` argument, with that header changed to another value of the same kind. It is not applicable without such a tool call. The `mcp-protocol` profile moves to v2026-12-06.6 and scores it.
