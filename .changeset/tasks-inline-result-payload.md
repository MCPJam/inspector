---
"@mcpjam/sdk": patch
---

Completed Task Carries Its Result (`tasks-inline-result`) now grades what the finished task hands back, not only that something came back. On 2025-11-25, a `tasks/result` answer fails when it has no `content` array, when it is a task object instead of the tool's result, or when its `_meta` lacks the `io.modelcontextprotocol/related-task` key for the task. The spec says `tasks/result` MUST return exactly what the `tools/call` would have returned, and MUST include that key. On 2026-07-28, a completed task whose `tasks/get` answer has no `result` now fails instead of reporting could not run. The tool result is graded against the revision's `CallToolResult`, with every `content` entry a valid content block, and a 2026-07-28 failed task's `error` against the JSON-RPC `Error` (a numeric code and a string message).
