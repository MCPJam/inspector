---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

Draft an advisory repeated-call check from an accepted Benchmark finding with `proposeFindingEvaluator`. Preview it with `backtestEvalRun` before a member saves it.

After a member saves the check, pass `outcomeRunId` to `getFindingResolution` to read its recorded result for each iteration. A passing advisory result does not verify a fix.
