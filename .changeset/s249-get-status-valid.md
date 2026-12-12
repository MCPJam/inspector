---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S249 Tasks conformance check `tasks-get-status-valid` (2026-07-28): every `tasks/get` answer must carry the task's status, one of the five values. It is unscored.
