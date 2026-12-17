---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

Changing a swarm's or goal's iterations and max turns no longer turns `setupWrites` off. An update that leaves the field out keeps its current value, and sending `false` turns it off. The `update_swarm`, `update_goal` and `update_journey` tool descriptions now say so.
