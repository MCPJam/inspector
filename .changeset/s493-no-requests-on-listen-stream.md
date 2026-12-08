---
"@mcpjam/sdk": minor
---

Add the S493 conformance check `modern-no-requests-on-listen-stream` (2026-07-28): a `subscriptions/listen` stream may carry notifications and its closing result, but never a JSON-RPC request from the server. It reads the run's one listen stream, and skips a server that answers `subscriptions/listen` with -32601. It is added unscored. S233 (`modern-no-server-requests-on-stream`) no longer reads the listen stream, so one request there fails only S493.
