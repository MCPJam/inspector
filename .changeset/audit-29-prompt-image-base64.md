---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
"@mcpjam/python": minor
---

Add the Audit-29 conformance check `prompt-image-data-base64` (every revision): each image content block in the prompt picked for it must carry standard Base64 `data` (RFC 4648, with its padding). With no prompt picked for it, it grades the run's shared prompt fixtures instead. It reads the raw `prompts/get` reply, so data the client SDK rejects is still graded. Text-only prompts are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.4 and scores it.
