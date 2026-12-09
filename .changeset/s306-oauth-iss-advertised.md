---
"@mcpjam/sdk": patch
---

Add an OAuth conformance check, behind the `conformance-new-checks` flag, that an authorization server which sends `iss` in the authorization response advertises it in its metadata (2026-07-28).
