---
"@mcpjam/sdk": minor
"@mcpjam/cli": minor
---

Agents can list and end sign-ins to a mock server, and expire any sign-in they can see by its ID. Each person acts on their own sign-ins, and a mock's editors on everyone's. The SDK adds `listMockSignIns`, `endMockSignIn`, an optional `signInId` on `expireMockSignIn`, and the `list_mock_sign_ins` and `end_mock_sign_in` operations, with `signIn` on `expire_mock_sign_in`. The CLI adds `mcpjam cloud mocks sign-ins list --mock <mock>`, `mcpjam cloud mocks sign-ins end --mock <mock> --sign-in <id>`, and `--sign-in <id>` on `mcpjam cloud mocks sign-ins expire`. Ending a sign-in means its client has to sign in again.
