---
"@mcpjam/inspector": patch
---

A delayed server check can no longer overwrite a newer connection. Cancelling one shared validation leaves other callers running. Inspector distinguishes a busy check queue from an upstream failure and reports a single outcome across retries.
