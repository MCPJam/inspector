---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Events conformance now shares a configurable 300-second run timeout across checks. Independent checks can run together, and checks that could receive each other's events run one at a time. Use `--run-timeout-seconds` or `runTimeoutSeconds` to set the total. Legacy delivery wait settings are ignored.
