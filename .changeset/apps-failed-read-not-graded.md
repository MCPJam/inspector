---
"@mcpjam/sdk": patch
---

Apps conformance no longer fails a server when a `resources/list` or `resources/read` gets no answer about the resource. A timeout, a dropped connection or an internal error (`-32603`) now makes UI Resources Listed Validly (`ui-listed-resources-valid`) and UI Resources Readable (`ui-resources-readable`) report that they could not run, and a login refusal on `resources/list` reports the login. An answer the server gives about the request is still graded: a read answered "resource not found" (`-32002`, or `-32602` on 2026-07-28) still fails UI Resources Readable, as does a `resources/list` answered "method not found". When some reads fail on an answer and others time out, only the answered ones are reported.
