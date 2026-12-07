---
"@mcpjam/sdk": minor
---

OAuth conformance adds `oauth_refresh_token_rotation`: it refreshes the token once and checks that the server sends a new refresh token, as the MCP authorization spec requires for public clients from 2025-06-18. The run keeps the new tokens.
