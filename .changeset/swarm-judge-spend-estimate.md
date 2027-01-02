---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

A swarm run plan (`POST /v1/projects/{projectId}/swarm-runs/plan`, `plan_swarm_run`, `mcpjam cloud swarms plan`) answers `judgeSpendEstimate`: what the goal-completion judge would spend grading the launch's sessions, with a lower bound and a count of goals it could not price. A plan with no goals has no `judgeSpendEstimate`.
