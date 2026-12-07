---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
"@mcpjam/python": minor
---

Add the Audit-31 conformance check `prompt-audio-data-base64` (every revision): each audio content block in the prompt picked for it must carry standard Base64 `data` (RFC 4648, with its padding), the same rule as Audit-29's image check. With no prompt picked for it, it grades the run's shared prompt fixtures instead. It reads the raw `prompts/get` reply, so data the client SDK rejects is still graded. Prompts with no audio are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.5 and scores it.
