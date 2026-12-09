---
"@mcpjam/sdk": minor
---

Add the S132 conformance check `modern-input-requests-known-kinds` (2026-07-28): every `inputRequests` value in an `input_required` answer must be an `elicitation/create`, `sampling/createMessage` or `roots/list` request. It calls the run's `inputRequiredProbe` tool, declaring form and URL elicitation, sampling with tools, and roots, and retries a `requestState`-only answer as a client does. It could not run without that tool, or when the tool completes or errors without asking for input; it is not applicable when the server serves no tools or never sends `inputRequests`. It grades only each request's `method`: the shape belongs to `wire-schema-valid`. The `mcp-protocol` profile moves to v2026-12-06.3 and scores it.
