---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

`describeMcpCall` takes the call's `arguments` (and optionally the `inputSchema` the model was given) and, on a tool error result or the server's `-32602`, records `invalidArguments`: the top-level argument names that break the schema, with MCPJam's `link_id` account selector left out. A schema with a regex keyword (`pattern`, `patternProperties` or `format`), more than 2,000 nodes, or arguments over 32 KiB is not checked, so a server's schema cannot stall the event loop. Eval runs, relayed harness turns and proxied turns of an eval run record it on their tool spans; relayed turns and proxied eval turns also record `errorSource` and `errorType`.
