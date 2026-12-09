---
"@mcpjam/sdk": minor
---

Add the S048 conformance check `modern-missing-version-header-rejected` (2026-07-28): a request with no `MCP-Protocol-Version` header must be refused with HTTP 400 and JSON-RPC `-32020`. It sends the normal `server/discover` with only that header left out. It is not applicable when the server serves the request, or when its `server/discover` lists a protocol version older than 2025-06-18, because the spec lets a server that still supports such clients treat the request as `2025-03-26`. A wrong refusal could not run when `server/discover` does not list its supported versions. It replaces the `readiness-protocol-version-header-required` advice, which is removed. That advice id is still accepted (`RETIRED_MCP_READINESS_IDS`): picking it runs the new check instead. The `mcp-protocol` profile moves to v2026-12-08.3 and scores it.
