---
"@mcpjam/inspector": minor
"@mcpjam/cli": minor
"@mcpjam/sdk": minor
---

Configure per-server MCP request pacing and backoff for Swarms in the app, CLI, and MCP tools.

Swarm requests now wait for their turn in order, and time spent waiting no longer counts against the host's request timeout. The SDK adds `admissionWaitMs` to server configs for this.
