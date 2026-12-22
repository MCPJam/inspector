---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/python": minor
---

Add the Tasks conformance check `tasks-undeclared-unknown-task-rejected`, graded by MCPJam's spec ruling CQT-185-B of 18 Dec. A client that did not declare the Tasks extension asks `tasks/get`, `tasks/update` or `tasks/cancel` for a task the server does not have, and the server must answer -32021 on HTTP 400. `tasks/get` may answer -32602 instead, because the extension makes both errors a MUST there and does not order them. The check is unscored for now: `mcp-tasks` moves to `2026-12-18.1` with the same scored checks, so no score changes. `CONFORMANCE_RULINGS` records the ruling, and `mcpjam tasks conformance --category lifecycle` runs the check.
