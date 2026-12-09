---
"@mcpjam/python": minor
---

OAuth conformance reports whether the `issuer` in the authorization server's RFC 8414 metadata is exactly the issuer the metadata URL was built from (RFC 8414 §3.3, compared as exact strings, so a trailing slash is a mismatch), starting with MCP 2025-06-18. The check is unscored for now.
