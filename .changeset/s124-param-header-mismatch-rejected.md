---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Add the S124 conformance check `modern-param-header-mismatch-rejected` (2026-07-28): a server must compare each `Mcp-Param-*` header with the same argument in the request body. The check sends one `tools/call` whose `Mcp-Param-*` header holds another value than the body. A JSON-RPC error reply to that call, or a bare HTTP 400, passes whatever the error code (the 400 and `-32020` shape is S123's rule). An answer with HTTP 401, 403 or 429 asks for a login, a permission or a wait first, so the check could not run. A JSON-RPC result, or a 2xx answer with no reply to the call, means the tool ran and fails. It calls the new `paramHeaderMismatchRejectedProbe` tool call, else the first `fixtures.toolCalls` entry that sets an `x-mcp-header` argument on a tool with no `number` header argument, and is not applicable without one. In the Inspector the check has its own tool field, saved with the server and never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-06.12 and scores it.
