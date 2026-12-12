---
"@mcpjam/sdk": patch
---

Add the S232 conformance check `modern-missing-envelope-status-400` (2026-07-28): a request that lacks a required `_meta` field must be refused with HTTP 400. It is unscored.
