---
"@mcpjam/sdk": minor
---

Add the S231 conformance check `error-response-echoes-request-id` (every revision): an error response to a request the server could read must carry that request's id, not `null`, no id or another value. It reads the error the unknown-method request already draws, so the request is sent once for it and `protocol-invalid-method-error`. The `mcp-protocol` profile moves to v2026-12-06.8 and scores it.
