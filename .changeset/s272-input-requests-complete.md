---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S272 Tasks conformance check `tasks-input-requests-complete` (2026-07-28) behind the `conformance-new-checks` flag: a task that reports `input_required` must list the requests it is waiting on in `inputRequests`. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
