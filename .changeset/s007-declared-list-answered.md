---
"@mcpjam/sdk": patch
---

Add the 2026-07-28 conformance check `modern-declared-list-answered` (S007): a
server that declares tools, prompts or resources must answer that list call
with the list. It reads the run's own list calls and sends no request.
`capabilities-consistent` no longer grades declared lists, so one server bug
fails one check.
