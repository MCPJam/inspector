---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Add the S129 conformance check `modern-missing-name-header-status` (2026-07-28): a server that refuses a `tools/call` with no `Mcp-Name` header must answer HTTP 400 Bad Request. The check sends the tool call a normal client sends, with only `Mcp-Name` left out. It passes on HTTP 400, and fails when the server refuses with the header error `-32020` at another status. It is not applicable when the server runs the call (nothing was refused) or serves no tools; it could not run without a tool, behind a login wall, or when the refusal has another code at another status (it may be about the tool, not the header). It calls the run's `missingNameHeaderStatusProbe` tool, else the first `fixtures.toolCalls` entry (JS config only, like `streamNotificationsProbe`). In the app the check has its own tool pick, which falls back to the output check's tool. The pick is saved with the server, never in browser storage; saving it needs the matching backend change to be live. The check stays pending outside the `mcp-protocol` profile.
