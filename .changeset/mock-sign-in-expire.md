---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
---

Agents can expire their own sign-in to a mock server, to check that their client refreshes its token. The SDK adds `expireMockSignIn` and the `expire_mock_sign_in` operation, and the CLI adds `mcpjam cloud mocks sign-ins expire --mock <mock>`. Expire ends the current access token only: the next call is refused, and a refresh gets a new token.
