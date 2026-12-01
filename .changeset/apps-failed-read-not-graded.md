---
"@mcpjam/sdk": patch
---

Apps conformance no longer fails a server when a `resources/list` or `resources/read` gets no answer about the resource. A timeout, a dropped or closed connection, or an internal error (`-32603`) now makes UI Resources Listed Validly (`ui-listed-resources-valid`) and UI Resources Readable (`ui-resources-readable`) report that they could not run. A login refusal on either reports the login. A read the server answered is still graded: "resource not found" (`-32002`, or `-32602` on 2026-07-28) still fails UI Resources Readable. When some reads fail on an answer and others get none, only the answered ones are reported. When `tools/list` stops before its last page, a check that already could not run keeps its own reason.

A JSON-RPC `-32601` is now read as an absent method by its code, whatever message the server sends with it, so a `resources/list` answered "No such method" is not applicable like one answered "Method not found".
