---
"@mcpjam/sdk": minor
"@mcpjam/inspector": minor
---

A chat session's app recording (`GET /chat-sessions/{id}/trace?includeAppRecording=true`) now includes what a person did in a Playground chat's apps: each action has `actor: "person"`, the app's `toolName`, the element it acted on (`locator`) and, for typing, `text`. With the `eval-recorded-cases` flag on, a signed-in Playground saves your clicks and typing in every MCP App on the session, so the chat can later become a test case with its clicks. Typing into a password field, a field named like a key or token, or a value shaped like a credential or an email address is saved as `{{secret:?}}`; the value never leaves the app. A field's label counts too, and a clicked or typed-into element is never located by text shaped like a secret or holding a value already kept back, so neither leaves the app through a locator. This applies to the eval editor's Record mode too.
