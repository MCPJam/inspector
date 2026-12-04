---
"@mcpjam/sdk": patch
---

Add the 2026-07-28 conformance check `modern-result-type-known` (S041): every
`resultType` must be a value the server supports, `complete` or
`input_required`, plus `task` when it advertises the tasks extension. Which
request may get which value is left to its own rules (S147, S241). It reads the
same results as `modern-result-type-present`, which now grades only that the
member is there, so one server bug fails one check. Both checks now also grade
every 2026-07-28 result the run got off the wire (`prompts/get`,
`resources/read`, `tools/call`), and a fixture call answered with a task gets
one `tasks/get`, whose result is graded too. The scored profile moves to
v2026-12-04.1.
