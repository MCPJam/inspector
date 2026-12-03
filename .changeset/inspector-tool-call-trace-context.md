---
"@mcpjam/inspector": minor
---

With `MCPJAM_TRACE_CONTEXT_ENABLED=1`, saved Playground and chat turns send W3C `traceparent` on MCP tool calls for clients whose setting sends it (new MCPJam, VS Code and Goose clients, and turns with no client), on both engines and every protocol revision. The value names the tool span MCPJam exports for the call, which stores it as `traceparent`. Off by default; with it off nothing changes.
