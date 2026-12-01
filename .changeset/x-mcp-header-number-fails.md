---
"@mcpjam/sdk": patch
---

x-mcp-header Declarations Valid (`tools-x-mcp-header-declarations-valid`) now fails an `x-mcp-header` on a `number`-typed property. The 2026-07-28 spec allows the header only on integer, string and boolean parameters ("Parameters with type `number` are not permitted"), and upstream SDK 2.4.0 rejects it too. The check used to pass it, because MCPJam copied an older upstream rule that accepted `number` for a conformance fixture since corrected. How MCPJam mirrors `Mcp-Param-*` headers on its own calls does not change.
