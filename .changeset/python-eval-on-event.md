---
"@mcpjam/python": minor
"@mcpjam/sdk": patch
---

Pass `on_event` in the run options of `EvalTest.run`, `EvalSuite.run`, `EvalSuite.run_with_client` and `run_suite_file` to receive each event of the run, typed as `mcpjam.EvalRunEvent`. A `def` callback runs on a thread of its own and an `async def` one on your event loop; the run waits for it only once the run ends, for 10 seconds at most.

Cancelling the task that runs one of these calls now stops the run in the engine too: it sends `runFinish` with `"aborted"`, and the call raises `CancelledError`.
