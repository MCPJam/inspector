---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Add the S494 conformance check `modern-stream-notifications-relate-to-request` (2026-07-28): while a server answers a request over an SSE stream, every notification before the response must be about that request. A tool, prompt or resource list change, a resource update, or progress for another token on that stream is a Fail. The check calls the logging tool with a log level and a progress token. It has its own tool pick, which falls back to the shared logging tool. The pick is saved with the server, never in browser storage; saving it needs the matching backend change to be live. The `mcp-protocol` profile moves to v2026-12-06.11 and scores it.
