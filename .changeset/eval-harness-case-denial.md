---
"@mcpjam/inspector": patch
---

Honor Eval case tool approval rules before MCP calls run, including host-executed tools and native MCP tools in Claude Code and GitHub Copilot CLI.

The hosted MCP proxy also refuses approval-required calls in unattended Swarm turns when nobody can answer.
