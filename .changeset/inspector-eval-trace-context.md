---
"@mcpjam/inspector": minor
---

With `MCPJAM_TRACE_CONTEXT_ENABLED=1`, Inspector-run evals send W3C `traceparent` on MCP tool calls when the suite's client sends it (or the suite has no client), naming the iteration's exported tool span. On hosted evals the engine's tool span sends and stores it. Iterations without an id send nothing.
