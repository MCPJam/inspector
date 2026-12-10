---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
"@mcpjam/python": minor
---

Add the Audit-32 conformance check `prompt-audio-mime-type-valid` (every revision): each audio content block in the prompt picked for it must have a valid MIME type (`type/subtype` by RFC 6838, with optional RFC 9110 parameters), the same syntax rule as Audit-30's image check. With no prompt picked for it, it grades the run's shared prompt fixtures instead. It reads the raw `prompts/get` reply, so a MIME type the client SDK rejects is still graded. Prompts with no audio are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.7 and scores it.
