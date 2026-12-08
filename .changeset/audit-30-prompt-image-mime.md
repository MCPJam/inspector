---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
"@mcpjam/python": minor
---

Add the Audit-30 conformance check `prompt-image-mime-type-valid` (every revision): each image content block in the prompt picked for it must carry a valid MIME type (`type/subtype` by RFC 6838, optional RFC 9110 parameters). A missing `mimeType`, or one like `png`, fails. With no prompt picked for it, it grades the run's shared prompt fixtures instead. Text-only prompts are not applicable; a login wall, no prompt to call at all, or a required argument left out is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-06.5 and scores it.
