---
"@mcpjam/sdk": patch
---

Count one request that two protocol checks both send as one timeout, so a single unanswered request no longer skips the rest of the client checks.
