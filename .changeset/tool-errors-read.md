---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": patch
---

Read the failed tool calls of a swarm run or an eval run, grouped by client, server, tool, where the call stopped (`stoppedAt`) and its cause, with one redacted example call, the argument paths it broke and the schema the tool advertised for each (left out, and marked `advertisedTruncated`, when longer than 500 characters), and how often the agent recovered. The API adds `GET /projects/{projectId}/tool-errors`; the SDK and the MCP server add `get_tool_errors`, which `mcpjam mcp --evals` also serves, and the SDK exports `mergeToolErrorPages`. One response reads up to 200 sessions or 20 seconds and its counts cover that page; `nextCursor` reads the next. `mcpjam cloud sessions tool-errors --swarm-run <id>` reads every page and merges them, or one with `--single-page`. One page's counts are always exact. Counts merged from several pages are exact unless one of them left groups out past its 200; `countsExact` is then false and they are lower bounds.
