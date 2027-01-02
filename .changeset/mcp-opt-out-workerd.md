---
"@mcpjam/mcp": patch
---

Fix hosted MCP tool calls failing for callers who opted out of telemetry. The Workers runtime rejects the redirect mode the request used, so the call never reached the API. Redirects are still not followed.
