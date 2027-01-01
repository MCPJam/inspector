---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
---

`mcpjam test` runs a client's real agent on this machine. When the suite's client runs Claude Code, OpenCode or Codex in the app, the cases run on that agent here: for the signed-in person who set it up for the project in the app's Playground, with its model calls on the run's MCPJam lease, and nothing uploaded. When it can't run here (not set up, an API key instead of `mcpjam cloud login`, your own provider keys, this machine or its Git, or the rollout), the run stops before it starts and says why, with both fixes: set the client up on this machine, or run the suite in MCPJam's cloud with `mcpjam cloud eval run --file`. The agent takes its instructions only from the suite file: a client's saved system prompt isn't given to an agent on this machine, and the run says so. Set `defaults.systemPrompt` in the file to give it one.
