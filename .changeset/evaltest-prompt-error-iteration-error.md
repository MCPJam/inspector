---
"@mcpjam/sdk": patch
---

Populate `IterationResult.error` and the `platform:iterationError` score from prompt-level errors in `EvalTest.run` when no iteration timeout fired, matching `promptsToEvalResult` on upload so model/runner errors surface locally and in run verdicts. An iteration with a prompt error now fails even when `test()` returns true, unless an iteration timeout fired or the run sets `failOnToolError: false`.
