---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Add the S128 conformance check `modern-missing-name-header-error-code` (2026-07-28): a server must answer a tool call that arrives without the `Mcp-Name` header with JSON-RPC error -32020. Any other error code, or serving the call, is a Fail. The check calls one tool once with the header left out. It has its own tool pick, which falls back to the shared tool-call pick. The pick is saved with the server, never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-08.1 and scores it.
