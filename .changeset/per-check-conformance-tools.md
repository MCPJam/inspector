---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

Every conformance check that calls a tool gets its own tool picker. The SDK adds `inputRequestKindsProbe`, `progressTokenFromActiveRequestProbe` and `progressOnlyWhileInProgressProbe`, and a check's own tool can be `null` to mean "no tool" rather than falling back to its group's shared one.
