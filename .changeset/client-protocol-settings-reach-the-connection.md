---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

`mcpjam test` and `--host` now connect with the client's saved cancellation and tool-list-change settings. A client that never opens the notification channel, ignores `tools/list_changed`, or doesn't cancel tool calls in one protocol era now behaves that way on the run, as it does in the app.
