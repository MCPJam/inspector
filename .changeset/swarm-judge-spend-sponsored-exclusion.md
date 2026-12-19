---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

Exclude MCPJam-sponsored conversations from `judgeSpendEstimate` on swarm run plans (`POST /v1/projects/{projectId}/swarm-runs/plan`, `plan_swarm_run`, `mcpjam cloud swarms plan`), since MCPJam pays for their scheduled judge grades. When the funding preview is unavailable and sponsored coverage cannot be determined, `judgeSpendEstimate.credits` is returned as `null` rather than `0`.
