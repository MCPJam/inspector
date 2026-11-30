---
"@mcpjam/sdk": patch
---

The Tasks suite now grades a 2026-07-28 task that the MCP client refuses because it is malformed. A `CreateTaskResult` whose `status` is outside the five, or whose `ttlMs` is missing or not a number, made the client reject the `tools/call`, so TTL And Poll Interval Shapes (`tasks-ttl-shape`) and Status Payload Shape (`tasks-status-payload-shape`) reported "there was no task to check". When the raw answer still names the task (`resultType: "task"` with a `taskId`), the run keeps that task. TTL And Poll Interval Shapes now also reads the raw creation and `tasks/get` answers on 2026-07-28, so it fails a missing or non-numeric `ttlMs`, and Status Payload Shape fails the unknown status.
