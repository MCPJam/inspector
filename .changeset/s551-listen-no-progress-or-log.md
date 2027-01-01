---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S551 Tasks conformance check `tasks-listen-no-progress-or-log` (2026-07-28) behind the `conformance-new-checks` flag: a `subscriptions/listen` stream opened for a task must carry no progress or log notifications. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
