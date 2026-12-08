---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Add the S124 conformance check `modern-param-header-mismatch-rejected` (2026-07-28): a server must compare each `Mcp-Param-*` header with the same argument in the request body. The check sends one `tools/call` whose `Mcp-Param-*` header holds another value than the body. A server that refuses the call passes, whatever the HTTP status or error code (the 400 and `-32020` shape is S123's rule). A JSON-RPC result, or a 2xx answer with no error, means the tool ran and fails. It calls the new `paramHeaderMismatchRejectedProbe` tool call, else the first `fixtures.toolCalls` entry that sets an `x-mcp-header` argument, and is not applicable without one. In the Inspector the check has its own tool field, saved with the server and never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-06.12 and scores it.
