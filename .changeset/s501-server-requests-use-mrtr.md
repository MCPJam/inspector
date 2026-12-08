---
"@mcpjam/sdk": minor
---

Add the S501 conformance check `modern-server-requests-use-mrtr` (2026-07-28): a server asks the client for input inside an `input_required` answer, never with a JSON-RPC request of its own while it answers. It calls the run's `serverRequestsProbe` tool, else the shared `inputRequiredProbe` (JS config only, like `loggingCapabilityProbe`), the way S132 does (form and URL elicitation, sampling with tools, and roots declared; a `requestState`-only answer retried) and keeps the SSE frames read before the deadline, so a request on a stream held open for its reply still fails. It passes on `input_required` with `inputRequests`; it is not applicable when the server serves no tools or never sends `inputRequests`; it could not run without that tool, when the tool completes or errors without asking, or when the stream ends before its answer. It stays pending outside the `mcp-protocol` profile. The `--input-required-tool` CLI help names the three checks that use it.
