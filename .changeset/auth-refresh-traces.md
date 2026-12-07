---
"@mcpjam/inspector": patch
---

A tool span in chat and eval traces now says when the call waited for a new access token: `mcpjam.auth.refresh.count` and `mcpjam.auth.refresh.duration_ms`, and `mcpjam.auth.refresh.failed` when a refresh produced no token. A call that refreshed and succeeded is not an error. They export with "Include content" off. A span without them does not show that no refresh happened. Nothing on screen changes.
