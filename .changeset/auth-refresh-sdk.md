---
"@mcpjam/sdk": minor
---

A tool call made through `getToolsForAiSdk` now records the access-token refreshes it waited on: how many, their total time, and whether one produced no token. `toolCallSpanFields` returns them as `authRefresh`, and `HostRunner` puts them on its tool spans. A refresh shared by parallel calls, or one during a status check of the task the call started, counts on each call that waited. A handler that declines by rethrowing the error it was given records nothing. Refreshes while connecting, on servers configured with a refresh token or an OAuth provider, and on calls with no tool span are not recorded.
