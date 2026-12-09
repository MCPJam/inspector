---
"@mcpjam/sdk": patch
---

Add the S235 conformance check `modern-missing-client-capabilities-rejected` (2026-07-28) behind the `conformance-new-checks` flag: a request with no `io.modelcontextprotocol/clientCapabilities` in `_meta` must be refused with JSON-RPC `-32602`. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
