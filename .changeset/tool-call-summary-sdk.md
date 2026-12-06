---
"@mcpjam/sdk": minor
---

A tool call made through `getToolsForAiSdk` is now metered: how many `tools/call` requests it sent, how long a server's question waited on a person, and, when the server answered with a task, which task and its status. `toolCallSpanFields(tool, toolCallId, startedAt)` reads them as span fields (the task id is hashed), and `HostRunner` puts them on its tool spans. On 2025 revisions a question names no call, so it is charged to the one call open on its server; see the OTLP conventions for the limits. `ToolTaskAwaitOptions` gains `onState`, called with each task state an `await` drive reads.
