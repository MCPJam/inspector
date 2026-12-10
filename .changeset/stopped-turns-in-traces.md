---
"@mcpjam/inspector": patch
---

A Playground turn you stop, or one that fails before its conversation is saved, now keeps its trace when the model is an MCPJam model or an organization key MCPJam hosts. Exported traces show it as its own trace, labelled `mcpjam.turn.outcome=stopped` or `failed`, with no message or tool content; turns saved with their conversation are labelled `completed` or `failed`. The conversation, its token totals and every screen stay as they were.
