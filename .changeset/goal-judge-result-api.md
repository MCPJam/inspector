---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Eval iterations (`GET /eval-runs/{runId}/iterations`, `list_eval_run_iterations`) and goal run sessions return `judges.goalCompletion`: where each one stands with the goal judge, as the platform decides it. Its `status` is `scored`, `error`, `running`, `queued`, `not_requested`, `skipped` or `not_applicable`, and says which other fields exist. The SDK exports `goalJudgeResultSchema` and its types, and `PlatformEvalIteration` and the goal run session types carry the field. A value the API can't read is left out, and the field is absent until the platform sends it. A session's `goalScore` stays the judge's stored record.
