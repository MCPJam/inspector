---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

`describeMcpCall` takes the call's `arguments` (and optionally the `inputSchema` the model was given) and, on a tool error result or the server's `-32602`, records `invalidArguments`: the top-level argument names that break the schema, with MCPJam's `link_id` account selector left out. The check runs in bounded time, so a server's schema cannot stall the event loop: a schema with a regex keyword (`pattern`, `patternProperties` or `format`) or a reference (`$ref`, `$dynamicRef` or `$recursiveRef`) is not checked, nor is a schema over 5,000 values (its `enum`, `const`, `default` and `examples` data included) or 64 KiB of UTF-8, arguments over 2,000 values or 32 KiB of UTF-8, or a call whose schema values times argument values pass 200,000. Eval runs, relayed harness turns and proxied turns of an eval run record it on their tool spans; relayed turns and proxied eval turns also record `errorSource` and `errorType`.
