---
"@mcpjam/sdk": patch
---

Protocol checks no longer fail a server for an answer written by something in front of it. When a login wall, a gateway or a rate limiter answers a probe with a non-2xx status and no recognizable JSON-RPC reply, at a status the rule does not name, the check reports that it could not run instead of failing. This covers Invalid Method Error (`protocol-invalid-method-error`) and, on 2026-07-28, the mismatched `MCP-Protocol-Version` and `Mcp-Method` header checks, the missing `Mcp-Method` header check, and Removed Methods Not Found (`modern-removed-methods-not-found`). A server that answers with the status the rule names but leaves out the JSON-RPC error object (a bare HTTP 400 to a missing header, for example) still fails. Invalid Method Error and Unsupported Version Error both report that they could not run when a gateway sends HTTP 502 with a plain JSON error.
