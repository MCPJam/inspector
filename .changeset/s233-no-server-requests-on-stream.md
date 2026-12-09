---
"@mcpjam/sdk": minor
---

Add the S233 conformance check `modern-no-server-requests-on-stream` (2026-07-28): an SSE stream answering a request may carry notifications and the final response, but never an independent JSON-RPC request from the server. It reads the `server/discover` answer, then every other SSE answer the run got off the wire. It is added unscored.
