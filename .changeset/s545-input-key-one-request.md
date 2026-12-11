---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S545 Tasks conformance check `tasks-input-request-key-one-request` (2026-07-28) behind the `conformance-new-checks` flag: while a task waits for input, each key in `inputRequests` must hold the same request on every `tasks/get`. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
