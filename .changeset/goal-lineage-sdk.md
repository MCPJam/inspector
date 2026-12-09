---
"@mcpjam/sdk": minor
---

`create_goal` and `update_goal` take `judgeNote`, `sources` and `possibleGap` (on update, `null` clears each), goal reads return them when set, and a goal-run read returns `frozenGoal`, the goal as the run launched it. Adds the `PlatformGoalLineage`, `PlatformGoalLineageUpdate`, `PlatformGoalSource` and `PlatformFrozenGoal` types.
