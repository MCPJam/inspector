---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Behind the `conformance-new-checks` flag, `tasks-get-status-valid` and `tasks-input-requests-complete` now read the task until it ends or waits for input when they share it with `tasks-created-task-readable`. Before, they graded only that check's one early read, so a bad status that came later passed. Checks that share a task now poll it once: a failed poll is not repeated, and `tasks-input-request-key-one-request` reuses the poll of the two checks above.
