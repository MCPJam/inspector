---
"@mcpjam/mcp": minor
---

Adds the `plan_swarm_run`, `launch_swarm_run`, `stop_swarm_run` and `resume_swarm_run` tools. `launch_swarm_run` launches every goal of a swarm run, of a swarm or of a list in one call and requires an `idempotencyKey`, so a retried call answers with the same launch instead of starting another.
