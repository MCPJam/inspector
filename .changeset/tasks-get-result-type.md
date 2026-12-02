---
"@mcpjam/sdk": patch
---

Status Payload Shape (`tasks-status-payload-shape`) now fails a 2026 Tasks extension `tasks/get` reply if `resultType` is missing or has any value other than `"complete"`.
