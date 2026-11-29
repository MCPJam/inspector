---
"@mcpjam/sdk": major
---

The operation feature table now matches what the backend gates, so `isOperationAvailable` answers with what `GET /v1/me/features` reports.

- `PLATFORM_FEATURE_KEYS` mirrors the backend's gated feature keys, plus `scheduled-evals`, which no organization has yet. Added: `mock-servers`, `github-checks`, `eval-account-selection`, `client-agent-loop`, `copilot-cli-harness`, `opencode-harness`, `harness-box-preparation`, `production-traffic`, `eval-code-evaluators` and `eval-setup-cleanup-scripts`. Removed, because the backend gates none of them: `sandboxes`, `conformance`, `computers`, `browser`, `local-browser` and `multi-account-connections`.
- A gated feature is hidden whole: its reads and cleanup operations now map to its key too.
- Swarms, studies, conformance, readiness runs and `rotate_share_link` are released (`null`). Mock server operations map to `mock-servers`, `reset_computer` to `sandbox-images`, and `set_eval_suite_schedule` to `scheduled-evals`.
- `OperationFeature` is a single key or `null`; the any-of-several form is gone.
