---
"@mcpjam/mcp": minor
"@mcpjam/inspector": minor
---

`create_goal` and `update_goal` take a goal's `judgeNote` (text only the judge reads), `sources` and `possibleGap`, and `get_goal_run` returns `frozenGoal`. The goal and goal-run routes under `/projects/{projectId}/goals` accept and return the same fields.
