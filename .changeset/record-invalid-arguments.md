---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

`describeMcpCall` takes the call's `arguments` (and optionally the `inputSchema` the model was given) and, on a tool error result or the server's `-32602`, records `invalidArguments`: the top-level argument names that break the schema, with MCPJam's `link_id` account selector left out. The check reads only the root schema: `required`, `additionalProperties: false`, and each argument's `type` and primitive `enum` or `const` (up to 100 candidates). It never runs a general JSON Schema validator on the server's schema, so a schema cannot stall the event loop; nested schemas, combinators, references, `pattern` and `format` are not checked. A root that is not an object schema with `properties`, arguments over 32 KiB of UTF-8, or a schema over 64 KiB records no field. Eval runs, relayed harness turns and proxied turns of an eval run record it on their tool spans; relayed turns and proxied eval turns also record `errorSource` and `errorType`.
