---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Add the MCP Apps conformance check `ui-tool-result-content-present` behind the `conformance-new-checks` flag: a tool that shows a UI must still return at least one `content` item in its result. It is the first Apps check that calls a tool, so the Apps suite takes `fixtures.toolCalls` (SDK and `apps conformance-suite` config files), `--fixture-tool` on `mcpjam apps conformance`, and its own UI tool pick in the Inspector, saved with the server. It is unscored, left out of default runs, and refused by id unless a host turns the flag on.
