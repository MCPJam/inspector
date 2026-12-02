---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/mcp": patch
"@mcpjam/inspector": patch
---

`compile_recorded_app_case` is deprecated in favor of `propose_eval_case`, which compiles any recorded session, decisions included. It is no longer listed in the operation catalog, the platform MCP tools, the agent API or CLI help. It still runs: `compileRecordedAppCaseOperation` stays exported from `@mcpjam/sdk/platform`, and `mcpjam cloud sessions compile-app-case` still works.
