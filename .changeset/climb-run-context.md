---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
---

`get_climb` and `mcpjam cloud climbs get` return the client and models a climb's rounds run with (`runContext`) and, for each round a member decided, `decisionReason` and `decidedAt`. Climbs and rounds from before the platform recorded them read without them.

`submit_climb_round` refuses a change round once a climb has kept or reverted 10, before it starts a paid run. The climb tools say how a round counts iterations, that goal completion is always watched when the run has goal grades, and that a finding with 2 or fewer failed iterations is refused as a target.
