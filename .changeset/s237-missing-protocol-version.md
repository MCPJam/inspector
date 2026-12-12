---
"@mcpjam/sdk": patch
---

Add the S237 conformance check `modern-missing-protocol-version-rejected` (2026-07-28): a request with no `io.modelcontextprotocol/protocolVersion` in `_meta` must be refused with JSON-RPC `-32602`. It is unscored.
