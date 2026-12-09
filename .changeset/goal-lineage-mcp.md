---
"@mcpjam/mcp": minor
"@mcpjam/inspector": minor
---

`create_goal` and `update_goal` take a goal's `judgeNote` (text only the judge reads), `sources` and `possibleGap`, and `get_goal_run` returns `frozenGoal`. Goal create and update (`/projects/{projectId}/goals`) accept and return the same fields, and goal-run detail (`/projects/{projectId}/goal-runs/{runId}`) returns them inside `frozenGoal`.
