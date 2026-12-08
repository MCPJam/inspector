---
"@mcpjam/sdk": minor
"@mcpjam/python": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": minor
---

Add the audit-23a conformance check `progress-token-from-active-request` (every revision): MCPJam calls the tool picked for the progress checks, `progressProbe`, once with a `progressToken` and fails a progress notification for any other token. On 2026-07-28 it also fails progress on the `subscriptions/listen` stream, whose request gave no token. A tool that sends no progress is not applicable; no tool picked, a login wall or a failed call with no progress is a gray setup gap. The check is unscored for now.
