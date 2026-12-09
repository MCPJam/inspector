---
"@mcpjam/sdk": minor
---

Add the S147 conformance check `modern-input-required-only-on-mrtr-methods` (2026-07-28): only `prompts/get`, `resources/read` and `tools/call` may be answered with `resultType: "input_required"`. It grades `server/discover` and the declared list calls, then every other JSON result the run got off the wire, such as `completion/complete`, a later list page or a relist. The `mcp-protocol` profile moves to v2026-12-06.5 and scores it.
