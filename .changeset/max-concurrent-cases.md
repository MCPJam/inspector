---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

Eval suites can set **Max concurrent cases** (`executionBudgets.maxConcurrentCases`, 1 to 100) in Time & retry limits, through the suite settings API, or with `mcpjam cloud eval update --json`. One launch then never runs more cases at once than that number, counted across every client and model it starts: with 1, Run all runs one case at a time across all of them. Clients and models take turns, and the platform's own limits still apply underneath. The Inspector process that runs the launch keeps the limit, so a self-hosted deployment with several Inspector instances applies it per instance. Time a run spends waiting for its turn doesn't count toward its run time limit. A blank setting keeps today's behavior. The run page now shows cases that haven't started as Queued instead of Running, with running and queued counts and the limit in effect.

Hosted runs no longer stop partway with "Worker heartbeat lost" when they outlast the browser's sign-in token: the run now keeps its sign-in fresh while it goes on, the way swarm runs do.
