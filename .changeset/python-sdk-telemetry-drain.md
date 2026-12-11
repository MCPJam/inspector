---
"@mcpjam/sdk": patch
---

Flush queued and in-progress telemetry when the Python SDK closes its driver, with a three-second shutdown budget.
