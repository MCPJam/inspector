---
"@mcpjam/sdk": minor
"@mcpjam/python": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": minor
---

Add the S304 conformance check `progress-values-increase` (every revision): MCPJam calls the tool picked for it, `progressProbe`, once with a `progressToken` and checks that each progress notification for that token carries a higher `progress` value than the one before. A tool that sends fewer than two progress notifications is not applicable; no tool picked, a login wall or a failed call is a gray setup gap. The CLI takes the tool as `--progress-tool` and `--progress-args`. In the Inspector the check has its own "Tool that reports progress" field, which lists every tool and is saved with the server. The `mcp-protocol` profile moves to v2026-12-07.1 and scores it.
