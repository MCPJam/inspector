---
"@mcpjam/inspector": patch
---

With your own model key, a tool call repeated after a sign-in or scope step-up now runs inside the turn's trace: its span carries `mcpjam.tool.pause.resumed` and the wait, and it sends its own `traceparent` when trace context is on.
