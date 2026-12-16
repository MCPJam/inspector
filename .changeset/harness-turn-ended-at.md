---
"@mcpjam/inspector": patch
---

Stop counting post-stream teardown in persisted harness turn `endedAt`, so Claude Code and other real-client harness latency numbers reflect model stream duration and will look shorter going forward (previously saved sessions keep their existing numbers).
