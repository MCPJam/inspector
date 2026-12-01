---
"@mcpjam/sdk": patch
---

Tool Input Schemas Valid is now not applicable when the server lists no tools, and x-mcp-header Declarations Valid when no tool declares `x-mcp-header`, instead of passing with nothing checked. An empty tool list is allowed and `x-mcp-header` is optional, so there is no subject to grade; the output-schema check already reports the same case as not applicable.
