---
"@mcpjam/sdk": minor
---

The SDK-layer sign-in faults in a mock's `auth.faults` now change what the mock sends: its 401 and 403 challenges (`no-challenge-header`, `bare-challenge`, `no-scope-in-challenge`, `insufficient-scope-as-401`, `no-scope-in-403`, `one-scope-at-a-time`, `no-implied-scopes`), its tool-result challenge (`challenge-as-string`, `no-error-description`), its `tools/list` (`no-tool-schemes`) and its discovery documents (`metadata-only-in-header`, `no-resource-metadata`, `wrong-resource-in-metadata`, `wrong-issuer-in-metadata`, `no-pkce-in-metadata`, and the metadata side of `authorization-server-moved`). No fault lets through a request the mock would refuse. `MockHttpChallenge.wwwAuthenticate` is now optional, absent under `no-challenge-header`. New for hosts: `mockResourceMetadataAt`, `activeMockAuthUrls`, `mockChallengeMetadataUrl` and `mockAuthFaultDelayMs`, which gives the Inspector's token route the `slow-token` wait.
