---
"@mcpjam/sdk": minor
---

Add the S132 conformance check `modern-input-requests-known-kinds` (2026-07-28): every `inputRequests` value in an `input_required` answer must be an `elicitation/create`, `sampling/createMessage` or `roots/list` request. It calls the run's `inputRequiredProbe` tool, declaring elicitation, sampling and roots, and retries a `requestState`-only answer as a client does. It is not applicable without that tool, or when the server never sends `inputRequests`. The `mcp-protocol` profile moves to v2026-12-04.1 and scores it.
