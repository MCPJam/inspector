---
"@mcpjam/sdk": patch
---

Tools List (`tools-list`), Prompts List (`prompts-list`) and Resources List (`resources-list`) no longer fail a 2025 server for answering the list call with a JSON-RPC error. The rule that a server declaring the capability MUST respond to the list request is new in 2026-07-28, so on 2025-03-26, 2025-06-18 and 2025-11-25 the check now reports that the list could not be inspected. On 2026-07-28 the error still fails. A list the client refuses as malformed still fails on every version.
