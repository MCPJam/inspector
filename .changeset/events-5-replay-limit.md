---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": patch
"@mcpjam/python": minor
---

`events-5` ("Server says when it leaves out missed events") now works with any replay limit. Tell it how many missed events your server sends at most: `--replay-limit <n>` in the CLI, `replayLimit` in the SDK, or the "Replay limit" box in the Inspector. The check makes one event more than that and expects `truncated: true`. It tests polling and webhooks, and no longer push streams.
