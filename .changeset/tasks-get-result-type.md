---
"@mcpjam/sdk": patch
---

Status Payload Shape (`tasks-status-payload-shape`) now fails a `tasks/get` answer whose `resultType` is present but not `"complete"`, such as `"task"`. The Tasks extension says the `tasks/get` result's `resultType` MUST be `"complete"`. A missing `resultType` is still left to Result Type Present (`modern-result-type-present`), which grades it on every result.
