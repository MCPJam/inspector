---
"@mcpjam/sdk": minor
---

`EvalSuite.run`, `EvalSuite.runWithClient` and `EvalTest.run` accept a `gate` option, the same policy `assertGate` takes: `gate: { minimumPassRate: 0.9 }`. A run that does not pass it still returns its result, with the decision in `result.gate`, and sets `process.exitCode` to 1, so a CI script fails without extra code. An exit code that is already non-zero is never lowered. A gate that cannot be decided, such as a run where no iteration completed, also sets 1. An invalid gate is rejected before any iteration runs, including `maximumCostUsd`, which an SDK run cannot check because it records no cost.

Every run now prints a short verdict: which tests failed, the expected and used tools for tests that declare `expectedToolCalls`, and why each iteration failed. Pass `summary: "none"` to print nothing. A gate set inside a Vitest or Jest test also sets the test process's exit code.
