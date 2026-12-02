---
"@mcpjam/sdk": minor
"@mcpjam/evaluators": minor
---

Eval trace spans from `HostRunner` now record how each MCP tool call was made and, when it failed, why. A tool span gains optional fields: the negotiated protocol revision, the transport, the server's host and port, a 16-character hash of the session id (never the id itself), and the server's own name and version. A failed call adds `errorType` (the server's JSON-RPC code, `tool_error`, `output_schema_error`, `timeout`, `cancelled`, `connection_closed`, an HTTP status, a network or SDK code, a standard error name, or `_OTHER`) and `errorSource` (`server`, `tool`, `client` or `transport`), and a 401 or 403 sign-in challenge adds `authChallenge`. The type is `McpCallSpanFields`, exported from `@mcpjam/sdk` and `@mcpjam/sdk/browser`, and `EvalTraceSpanInput` includes it.

A Streamable HTTP tool call whose response stream ends before a result now fails with `ToolResponseStreamEndedError` (same message as before) rather than a plain `Error`.
