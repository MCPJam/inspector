---
"@mcpjam/inspector": patch
---

A chat tool call that stops to wait for the user (to approve it, sign in, grant a scope, or answer the server's question) is no longer saved as a failure: its span is ok, carries `mcpjam.tool.pause.reason` and `mcpjam.tool.pause.paused`, and writes no error span. With models MCPJam provides, the run in the next request after a sign-in or an answer now has a span too, with `mcpjam.tool.pause.resumed` and the wait in `mcpjam.tool.pause.wait_ms`; an approved call's span gains the same. A call repeated after sign-in sends its own `traceparent` when trace context is on. They export with "Include content" off. The timeline draws the same rows as before, without the false failure.
