---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Add the S544 Tasks conformance check `tasks-input-request-key-not-reused` (2026-07-28) behind the `conformance-new-checks` flag: after the answer to an input request is delivered, the server must not ask again under the same key. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
