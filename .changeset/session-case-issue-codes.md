---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

`compileSessionCase` returns `issues` beside `notes`: the same notes, in order, each with a stable code such as `server_unnamed` or `unnamed_secret`. The SDK exports the session reader behind `propose_eval_case` (`readSessionForCase`, `compileSessionRead`), which also reports messages the read cut where a replay needs them whole. `propose_eval_case` returns what it returned before. The goal-run read's `frozenGoal` includes the run's frozen `rubric` when the goal had one.
