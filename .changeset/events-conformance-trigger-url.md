---
"@mcpjam/cli": minor
---

Add `--trigger-url <url>` (and `--trigger-body <json>`) to `mcpjam events conformance`. The run POSTs to the URL to make the server publish an event, so servers that publish from upstream and have no triggering tool can now get a complete run with the delivery checks. `--trigger-url` and `--trigger-tool` are mutually exclusive. A non-2xx response, a network error or a timeout (10 seconds) warns on stderr and leaves the delivery checks as could-not-run.
