---
"@mcpjam/sdk": patch
---

Apps conformance no longer fails a server when a `resources/list` or `resources/read` gets no answer about the resource. A timeout, a dropped or closed connection, or an internal error (`-32603`) now makes UI Resources Listed Validly (`ui-listed-resources-valid`) and UI Resources Readable (`ui-resources-readable`) report that they could not run. A login refusal on either reports the login. A read the server answered is still graded: "resource not found" (`-32002`, or `-32602` on 2026-07-28) still fails UI Resources Readable. When some reads fail on an answer and others get none, only the answered ones are reported. When `tools/list` stops before its last page, a check that already could not run keeps its own reason.

A JSON-RPC error answer is now read by its code, not its message: `-32601` is an absent method whatever the server says with it ("No such method" too), and any other code is not, even when its message reads "unsupported" or "not implemented". So a `resources/list` answered `-32603` "Unsupported database version" could not run instead of being treated as an empty list.
