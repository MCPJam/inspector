---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": minor
"@mcpjam/mcp": minor
---

Grade a swarm run's sessions again with `POST /v1/projects/{projectId}/swarm-runs/{swarmRunId}/judge`, the SDK's `requestSwarmRunJudge`, `mcpjam cloud swarms judge` and the `request_swarm_run_judge` tool. It grades each session without a verdict, or only the sessions named, optionally on another judge model, and returns once the grades are queued. A session's `goalScore` now documents `retry`: the one retry a grade got after its judge failed, or why no retry was made.
