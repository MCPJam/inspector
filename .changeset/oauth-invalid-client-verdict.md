---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

OAuth conformance now passes the invalid-client check only when the token endpoint returns HTTP 400 or 401 with an `invalid_client` error. A server error fails the check. An unrelated OAuth rejection leaves the check incomplete.
