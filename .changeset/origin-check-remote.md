---
"@mcpjam/sdk": patch
---

Reject Invalid Origin (`localhost-host-rebinding-rejected`) now checks remote servers. On versions that require HTTP 403, a 403 passes only when the same request without `Origin` succeeds. If that request also fails, or the remote server accepts the foreign Origin, the result is inconclusive.
