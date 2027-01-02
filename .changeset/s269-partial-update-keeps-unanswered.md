---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S269 Tasks conformance check `tasks-partial-update-keeps-unanswered` (2026-07-28): after a `tasks/update` that answers only some of a task's input requests, a task that still waits for input must still list the requests that got no answer. It is unscored.
