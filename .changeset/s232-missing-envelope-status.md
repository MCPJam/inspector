---
"@mcpjam/sdk": patch
---

Add the S232 conformance check `modern-missing-envelope-status-400` (2026-07-28) behind the `conformance-new-checks` flag: a request that lacks a required `_meta` field must be refused with HTTP 400. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
