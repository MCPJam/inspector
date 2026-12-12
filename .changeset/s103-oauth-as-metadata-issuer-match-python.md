---
"@mcpjam/python": minor
---

OAuth conformance reports whether the `issuer` in the authorization server's RFC 8414 or OpenID Connect Discovery metadata is exactly the issuer the metadata URL was built from: RFC 8414 §3.3 from MCP 2025-06-18, and OpenID Connect Discovery §4.3 for an OpenID Connect document from 2025-11-25. The strings are compared exactly, so a trailing slash is a mismatch. The check is unscored for now.
