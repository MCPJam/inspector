---
"@mcpjam/inspector": patch
---

A local Inspector can run a case's iterations side by side: set `MCPJAM_EVAL_ITERATION_CONCURRENCY` to how many may run at once, up to 8. It defaults to 1, so iterations still run one after another unless you set it. Results keep their iteration order, and a failed iteration doesn't stop the others. Iterations stay one at a time for hosted runs, local harnesses, runs that boot a sandbox, and Claude web or ChatGPT web.
