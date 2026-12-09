---
"@mcpjam/sdk": patch
---

Add the S236 conformance check `modern-missing-meta-rejected` (2026-07-28) behind the `conformance-new-checks` flag: a request with no `_meta` must be refused with JSON-RPC `-32602`. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
