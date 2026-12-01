---
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
---

Local harness clients can subscribe to MCP tool, prompt and resource changes through the loopback bridge. Each listener receives its own acknowledged changes and closes when the turn is held, rebound or stopped.
