---
"@mcpjam/sdk": minor
---

Inside `EvalSuite` and `EvalTest`, `mcpjam/` models now fall back to the eval run's resolved credential (including a saved `mcpjam cloud login`) when the runner has no explicit `mcpjamAuth`/`apiKey` and `MCPJAM_API_KEY` is unset. Standalone `HostRunner` calls remain key-only.
