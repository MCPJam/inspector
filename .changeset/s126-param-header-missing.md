---
"@mcpjam/sdk": minor
---

Add the S126 conformance check `modern-param-header-missing-rejected` (2026-07-28): a `tools/call` that leaves out an `Mcp-Param-*` header while the body has the value must be refused. Any refusal passes (a JSON-RPC error with any code, or a bare 400): the row names no code, and the exact HTTP 400 and `-32020` is graded by `modern-param-header-mismatch` (S123). It sends one of the run's `fixtures.toolCalls` that sets an `x-mcp-header` argument, with that header left out. It is not applicable without such a tool call. The `mcp-protocol` profile moves to v2026-12-06.7 and scores it.
