---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Tasks conformance now grades `tasks-status-payload-shape` when the run has its own RPC logger, such as `mcpjam tasks conformance --rpc`. Before, the check could not see the server's `tasks/get` answers and gave a Warning. The run's logger still gets every message. Behind the `conformance-new-checks` flag, `tasks-created-task-readable`, `tasks-get-status-valid` and `tasks-input-requests-complete` now report a failed tool call as a Warning with the real error, not as a Skip for "a plain result".
