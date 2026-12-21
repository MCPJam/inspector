---
"@mcpjam/cli": minor
---

Add `--trigger-url <url>` (and `--trigger-body <json>`) to `mcpjam events conformance`. The run POSTs to the URL to make the server publish an event, once for each event type it tests, so servers that publish from upstream and have no triggering tool can now get a complete run with the delivery checks. `--trigger-body` takes a JSON object as inline JSON, `@file` or `-` (stdin). `--trigger-url` and `--trigger-tool` are mutually exclusive, and a URL with a username or password is rejected. A non-2xx response, a redirect (not followed), a network error or a timeout (10 seconds) warns on stderr and leaves the delivery checks as could-not-run. Warnings never include the query string or credentials.
