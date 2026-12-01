---
"@mcpjam/sdk": patch
---

Remove the localhost Origin acceptance check. MCP requires servers to validate Origin and leaves the choice of allowed origins to each server.

Check 12 now keeps the real Host and reports an inconclusive result when the server also refuses a request without Origin.
