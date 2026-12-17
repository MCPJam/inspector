---
"@mcpjam/sdk": minor
---

Inside `EvalSuite` and `EvalTest`, `mcpjam/` models now use the eval run's credential in this order: explicit runner `mcpjamAuth`/`apiKey`, explicit run `mcpjam.apiKey`/`mcpjamAuth`, `MCPJAM_API_KEY`, then the saved `mcpjam cloud login`. Runs that set both a run credential and `MCPJAM_API_KEY` now bill the run's credential instead of `MCPJAM_API_KEY`. Standalone `HostRunner` calls remain key-only.
