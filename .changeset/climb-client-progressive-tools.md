---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/mcp": patch
"@mcpjam/inspector": patch
---

A climb says how its client gives the model the server's tools. `get_climb` returns `runContext.progressiveTools` (`off` sends every tool's definition on every step, `on` and `auto` let the model search for tools, `native` is a real client's runtime), and `start_climb` (CLI `cloud climbs start`) returns the climb's `runContext` with a `warning` when the client has Progressive tools off: many clients load tools only as the model looks for them, so a gain measured on that client may not hold for their users. The climb page names the setting next to the client and model, with the same warning.
