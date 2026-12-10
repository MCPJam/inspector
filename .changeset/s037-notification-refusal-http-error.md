---
"@mcpjam/sdk": patch
---

Add the S037 conformance check `notification-refusal-http-error`, behind the `conformance-new-checks` flag and unscored. A server that cannot accept a notification must answer with an HTTP error status like 400. Refusing it with HTTP 200 and a JSON-RPC error fails, and a server that accepts the notification is not applicable. On the 2025 versions it reads the handshake's `notifications/initialized` exchange. On 2026-07-28 it sends `notifications/cancelled` for a `server/discover` that already ended.
