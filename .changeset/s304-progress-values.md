---
"@mcpjam/sdk": minor
"@mcpjam/python": minor
---

Add the S304 conformance check `progress-values-increase` (every revision): MCPJam calls the tools in `fixtures.toolCalls` with a `progressToken` and checks that each progress notification for that token carries a higher `progress` value than the one before. A tool that sends fewer than two progress notifications is not applicable; no tool call given is not applicable; a login wall or a failed call is a gray setup gap. The `mcp-protocol` profile moves to v2026-12-07.1 and scores it.
