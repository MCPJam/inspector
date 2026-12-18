---
"@mcpjam/cli": minor
"@mcpjam/sdk": minor
---

`mcpjam test` now runs each case on MCPJam's own eval engine, so a suite file is graded the way the app grades it:

- Each assertion is graded at its step, and a case stops after a failed gating assertion. Before, every assertion was graded against the whole conversation, so a tool call made in a later turn could pass an earlier assertion.
- A turn may take up to 20 model steps (was 10), and an iteration may run for the app's limit, 10 minutes (was 120 seconds). `--iteration-timeout` still sets it, up to 2 hours; `--max-steps` is ignored, with a warning in the report.
- With no `--host`, a case runs on the app's default client, as a file suite does in the app: temperature 0.7 unless the file sets one (was the provider's default).
- A case with saved replies (`inputAnswers`) answers its servers' questions with them.

Results are still never uploaded, and a run still needs an MCPJam login or API key for metering. `runSuiteFile` takes the engine through `createSuiteFileRunner({ caseEngine })`; without one, cases run on the SDK's `EvalTest` as before. A report from the engine names it in `metadata.execution.runner` (`"mcpjam-app"`).
