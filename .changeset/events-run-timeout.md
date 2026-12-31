---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Events conformance now shares a configurable 300-second run timeout across checks. Independent checks can run together, and checks that could receive each other's events run one at a time. Set the total with `--run-timeout-seconds` in the CLI, `runTimeoutSeconds` in TypeScript, or `run_timeout_seconds` in Python. Legacy delivery wait settings are ignored.
