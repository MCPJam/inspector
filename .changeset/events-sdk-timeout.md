---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/python": minor
---

Events conformance uses a total run timeout that defaults to 300 seconds. Set it with `--run-timeout-seconds` in the CLI, `runTimeoutSeconds` in TypeScript, or `run_timeout_seconds` in Python.
