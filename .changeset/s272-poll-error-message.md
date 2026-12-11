---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Behind the `conformance-new-checks` flag, `tasks-input-requests-complete` now names the error when reading the task fails before the task asks for input. Before, its Warning blamed the time limit.
