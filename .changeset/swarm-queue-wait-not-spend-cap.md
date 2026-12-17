---
"@mcpjam/inspector": patch
---

A Swarm session whose MCP request waited too long in MCPJam's own request queue no longer stops the other sessions in the run or shows up as a provider rate limit and an organization usage limit. The session now says the request waited in MCPJam's queue and what to change.
