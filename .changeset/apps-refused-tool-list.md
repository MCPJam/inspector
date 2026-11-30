---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

Remove the duplicate UI tool input schema check from Apps conformance. Protocol conformance covers input schemas for all tools. The Apps suite can still grade UI metadata when the client rejects a malformed tool entry.
