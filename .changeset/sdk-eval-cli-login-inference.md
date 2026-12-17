---
"@mcpjam/sdk": minor
---

Inside `EvalSuite` and `EvalTest`, `mcpjam/` models now use the eval run's credential in this order: explicit runner `mcpjamAuth`/`apiKey`, explicit run `mcpjam.apiKey`/`mcpjamAuth`, `MCPJAM_API_KEY`, then the saved `mcpjam cloud login`. Standalone `HostRunner` calls remain key-only.
