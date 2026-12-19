---
"@mcpjam/sdk": minor
---

Add `onEvent` to `EvalTest.run`, `EvalSuite.run` (including `runWithClient`) and `runSuiteFile`. It receives one event as the run, each case and each iteration start and finish, and each attempt's trace as soon as the agent finishes, before grading: `runStart`, `caseStart`, `iterationStart`, `executionFinish`, `iterationFinish`, `caseFinish` and `runFinish` (suite files also send `identity` and `setup`). Every event names its run, and iteration events name their case, iteration and, across saved clients, the client.

The callback only watches: it receives copies, a throw or rejection becomes one warning (`observerErrors`, which `EvalSuiteResult` now has too, or a suite file's `warnings`), and the run waits for it only once the run ends, for 10 seconds at most, then drops and counts what is left. The returned result stays the record; ignore event types you don't recognize.
