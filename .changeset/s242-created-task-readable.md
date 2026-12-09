---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S242 Tasks conformance check `tasks-created-task-readable` (2026-07-28) behind the `conformance-new-checks` flag: a `tasks/get` sent right after a task is created must get the task, not `-32602`. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
