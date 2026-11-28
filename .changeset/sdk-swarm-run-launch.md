---
"@mcpjam/sdk": minor
---

Adds `launch_swarm_run`, `plan_swarm_run`, `stop_swarm_run` and `resume_swarm_run`. `launch_swarm_run` launches the goals of a swarm run again, of a swarm's latest swarm run, or of a list in one call, and returns once the first goal has started; the same `idempotencyKey` answers with the same launch and resumes it once stopped. `plan_swarm_run` returns what that launch would start, its session total, every problem that would refuse it and its funding, with nothing launched. `stop_swarm_run` stops the launch and every goal run still running; `resume_swarm_run` starts the goals a stopped or interrupted launch did not start. The client has `launchSwarmRun`, `planSwarmRun`, `stopSwarmRun` and `resumeSwarmRun`, and `launchSwarmRunKeyedInput` is the launch input with the key required. `launch_goal_run`, `create_goal` and `launch_journey_run` no longer say they are behind the sandboxes beta.
