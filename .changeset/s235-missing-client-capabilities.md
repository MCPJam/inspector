---
"@mcpjam/sdk": patch
---

Add the S235 conformance check `modern-missing-client-capabilities-rejected` (2026-07-28): a request with no `io.modelcontextprotocol/clientCapabilities` in `_meta` must be refused with JSON-RPC `-32602`. It is unscored.
