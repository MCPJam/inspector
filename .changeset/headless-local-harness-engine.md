---
"@mcpjam/inspector": minor
"@mcpjam/sdk": minor
---

The app's eval engine (`@mcpjam/inspector/eval-engine`) can run a client's real agent (Claude Code, OpenCode, and Codex on Macs with Apple silicon) on the machine that runs it, with no Inspector server and nothing written to MCPJam's backend. The caller names the member the Playground setup authorized and sends the agent's model calls on its own project lease; session state stays in the process. `checkLocalHarness` says, before a run starts, whether the agent can run here and why not. The engine contract gains `localHarness` and its types.
