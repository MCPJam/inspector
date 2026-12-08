---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/mcp": minor
---

Adds climbs: `start_climb`, `get_climb`, `list_climbs`, `submit_climb_round` (reruns the climb's suite with the climb's server replaced by a mock and registers the round) and `stop_climb`. The CLI has `cloud climbs`. Climbs answer to the `climbs-enabled` flag. Overruling a round is left to members in the app.
