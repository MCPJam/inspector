---
"@mcpjam/sdk": minor
---

A mock definition can now have an `auth` section that says how the mock asks for sign-in: on connect or when a tool needs it, its scopes, which tools are public or need which scopes, how clients register, how long tokens last, and which of 23 named sign-in faults are on. `validateMockDefinition` checks it and names the field to fix. `readMockAuth` reads it with defaults, and new builders return the mock's protected resource metadata, authorization server metadata, 401 and 403 challenges, and tool-result challenge. Mocks do not ask for sign-in yet; that comes in a later release.
