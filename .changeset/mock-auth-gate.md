---
"@mcpjam/sdk": minor
---

`buildMock` now serves a mock with an `auth` section behind a sign-in gate. The host passes `options.auth` with the caller the request's mock token names (or none), the resource metadata URL, and whether an anonymous live call may go out; without it, `buildMock` throws for such a definition. The gate answers 401 or 403 with a `WWW-Authenticate` challenge, or a tool-result challenge, and answers a token-less `initialize` older than 2025-06-18 with a JSON-RPC error. An anonymous call to a public tool is answered from a saved answer, then by a live call when the tool is in `auth.anonymousLiveCalls` and the host allows it, and otherwise with a tool error. `tools/list` gives each tool's `securitySchemes`, and state declarations can read `{{auth.subject}}`, `{{auth.email}}` and `{{auth.name}}`. `decideMockAuth` and `mockAuthResponse` are exported for hosts that check a request before building the mock.
