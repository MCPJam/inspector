---
"@mcpjam/inspector": patch
---

Playground chat, evals, goal runs and event turns now include the selected servers' instructions in the system prompt, in the same "MCP Server Instructions" layout Claude Code uses. Token counts and results can change for servers that send instructions, so measure an eval baseline again. Codex, OpenCode and clients set to run on MCPJam's MCP client get them in their instructions; a harness session whose servers send instructions starts fresh once. Hosted Claude Code gets them from its own MCP client's handshake, which MCPJam's proxy answers from the real server only with `MCPJAM_HARNESS_LISTEN_RELAY=1`; without it, Claude Code still gets none.
