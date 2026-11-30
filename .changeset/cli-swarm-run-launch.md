---
"@mcpjam/cli": minor
---

Adds `mcpjam cloud swarms run [<swarm>] [--swarm-run <id>] [--goal <id>...] [--iterations <n>] [--environment <id>...] [--expected-sponsored <n>] [--idempotency-key <key>]`, which launches a whole swarm run on the server and prints the key it made when you give none; `mcpjam cloud swarms plan` with the same flags, which shows what it would launch with nothing launched; `mcpjam cloud swarms stop <swarm-run>`; and `mcpjam cloud swarms resume <swarm-run>`.
