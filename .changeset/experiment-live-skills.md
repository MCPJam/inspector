---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/mcp": patch
---

Climb rounds can opt into live skill discovery on the built-in runner with `--live-skills` in the CLI or `liveSkillsEnabled` in the SDK and MCP tool. Skill removals require the same opt-in on the unchanged mock and each change.
