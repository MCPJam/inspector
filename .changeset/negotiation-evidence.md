---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

The SDK’s local negotiation callback can now identify cancellation, timeouts and HTTP failures. Inspector honors both telemetry opt-outs when recording this outcome. Eligible diagnostics include a fixed entry point and a bounded cause when available. They exclude server names, error messages and challenge headers.
