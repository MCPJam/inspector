---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

OAuth conformance now passes the invalid-client check when the token endpoint returns HTTP 400 or 401 with an `invalid_client` error. For authorization-code flows, HTTP 400 with `invalid_grant` also passes with a note that the spent code may have caused the rejection. A server error fails the check. An unrelated OAuth rejection leaves the check incomplete.
