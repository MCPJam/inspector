---
"@mcpjam/sdk": minor
---

A host can attach request `_meta` to one model tool call: `withToolCallMetadata(options, metadata)` puts the entries on the AI SDK execution options, and the tools from `getToolsForAiSdk` send them as the `tools/call` request's `_meta` on every leg and retry of that call, on every protocol revision. A call with none sends exactly what it did before. `resolveHostTraceContext(host)` reads a client's `com.mcpjam/trace-context` setting; the MCPJam, VS Code and Goose templates now save `{ toolCalls: true }`.
