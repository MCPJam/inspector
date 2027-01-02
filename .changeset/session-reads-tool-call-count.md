---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Goal-run and swarm-run session rows return `toolCallCount`, the tool results each session stored from every server and from the client's own tools. It is absent on rows that predate the counter and from backends that predate the field. `get_chat_session` returns `goalRunId` and `goalId` for a goal-run session, and `null` for any other. `goalId` is also `null` when the run can't be read, so check `goalRunId` to tell whether a session came from a goal run.
