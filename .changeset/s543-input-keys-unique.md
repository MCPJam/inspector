---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S543 Tasks conformance check `tasks-input-request-keys-unique` (2026-07-28) behind the `conformance-new-checks` flag: each key in a task's `inputRequests` is used for one request over the task's lifetime. It fails when a key holds a different request, or comes back after its answer was delivered. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
