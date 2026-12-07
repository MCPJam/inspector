---
"@mcpjam/sdk": minor
---

Add the S126 conformance check `modern-param-header-missing-rejected` (2026-07-28): a `tools/call` that leaves out an `Mcp-Param-*` header while the body has the value must be refused. Any JSON-RPC error passes, whatever its code or status (a non-2xx with no JSON-RPC body may come from in front of the server, so it could not run; a JSON-RPC result means the tool ran, so it fails; a tool call that times out could not run): the row names no code, and the exact HTTP 400 and `-32020` is graded by `modern-param-header-mismatch` (S123). It sends one of the run's `fixtures.toolCalls` that sets an `x-mcp-header` argument, with that header left out. It is not applicable without such a tool call. The `mcp-protocol` profile moves to v2026-12-06.9 and scores it.
