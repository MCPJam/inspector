---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Tasks conformance now grades `tasks-status-payload-shape` when the run has its own RPC logger, such as `mcpjam tasks conformance --rpc`. Before, the check could not see the server's `tasks/get` answers and gave a Warning. The run's logger still gets every message. `tasks-created-task-readable`, `tasks-get-status-valid` and `tasks-input-requests-complete` now report a failed tool call as a Warning, not as a Skip for "a plain result". When the call throws, the Warning shows the real error. When the tool returns `isError: true`, it says only that the tool returned a tool error.
