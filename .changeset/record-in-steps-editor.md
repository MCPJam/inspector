---
"@mcpjam/inspector": patch
---

Behind `eval-recorded-cases`: the steps editor gets a run pane with Record. It opens a live Playground chat bound to the case, where you play the user; Add check turns your next click in an app into a check on what you clicked. Stop waits for the last turn and what it recorded to be saved, then proposes the case with `propose_eval_case` and opens the same review as Save as test case, which creates a new case or updates the one you recorded in. Recording grades nothing and writes no run.
