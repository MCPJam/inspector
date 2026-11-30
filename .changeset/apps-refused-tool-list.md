---
"@mcpjam/sdk": patch
---

The Apps suite now grades a `tools/list` that the MCP client refuses because of a malformed tool entry. A UI tool whose `inputSchema` is missing, `null` or an array makes the client reject the whole list, so UI Tool Input Schema Valid (`ui-tool-input-schema-valid`) used to report could not run, and UI Tools Present failed with "tools/list failed". The suite now reads the raw `tools/list` answer: UI Tool Input Schema Valid fails for that tool, and the other tool checks grade the tools the server sent. A refusal about anything other than a tool entry still fails UI Tools Present as before.
