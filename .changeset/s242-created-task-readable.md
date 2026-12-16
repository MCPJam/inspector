---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S242 Tasks conformance check `tasks-created-task-readable` (2026-07-28): a `tasks/get` sent right after a task is created must get the task, not `-32602`. It is unscored.
