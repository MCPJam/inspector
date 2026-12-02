---
"@mcpjam/sdk": patch
---

Functional SSE Streams (`server-sse-streams-functional`) is now not applicable when all three concurrent requests to a declared listing come back as plain JSON, instead of passing. A JSON answer is allowed, but no SSE stream was opened, so there was nothing to grade; the `ping` fallback already reported the same case this way.
