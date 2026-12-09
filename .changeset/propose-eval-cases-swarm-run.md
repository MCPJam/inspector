---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
---

`propose_eval_cases` takes a settled swarm run (`swarmRunId`, `--swarm-run`) and proposes a case for each of its goals, oldest goal run first. `limit` (`--limit`) sets the goals per page, 3 by default and 10 at most, and `nextCursor` carries on from one goal run to the next. A swarm run that hasn't settled is refused with `CONFLICT` (reason `run_not_finished`).
