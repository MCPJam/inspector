---
"@mcpjam/inspector": patch
---

With Codex CLI as the lead client in Compare, servers that don't offer its pinned MCP protocol version stay connected after a reload. Changing a client's protocol version while a server is still connecting now reports it if the server doesn't offer the new version.
