---
"@mcpjam/inspector": patch
---

Retry an eval iteration's final result write when Convex fails transiently, so the iteration no longer stays running until it is closed as "Worker heartbeat lost."
