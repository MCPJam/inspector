---
"@mcpjam/sdk": patch
---

Add the 2026-07-28 conformance check `modern-result-type-known` (S041): every
`resultType` must be a value the server supports, `complete` or
`input_required`, plus `task` on a `tools/call` when it advertises the tasks
extension; `server/discover` may not return `input_required`. It reads the
same results as `modern-result-type-present`, which now grades only that the
member is there, so one server bug fails one check. The scored profile moves
to v2026-12-04.1.
