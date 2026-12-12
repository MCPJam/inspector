---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Behind the `conformance-new-checks` flag, `tasks-listen-no-progress-or-log` now keeps the task's listen stream open for half a second after it stops watching the task, so a progress or log notification sent right after the acknowledgment still counts. It also reads the stream the client opens again after a 401, not the refused first try.
