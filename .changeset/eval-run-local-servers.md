---
"@mcpjam/cli": minor
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

`mcpjam cloud eval run --local <name>=<url-or-command>` runs a suite's server from your machine for one run: MCPJam's cloud reaches it through a tunnel only your own runs can use, the command waits for the run, and the server closes when it ends. `eval rerun --local` opens the same servers again. No saved server changes, and the run is labelled with your name in run history.

`mcpjam cloud tunnel` no longer repoints a saved server of the same name; it registers a server only your runs reach. A tunnel's key now travels in a request header instead of the address, and a run that can't reach your machine says whether the command stopped, the tunnel was busy or nothing answered there. The local Inspector's Swarm setup no longer refuses servers on your machine.
