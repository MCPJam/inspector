---
"@mcpjam/sdk": minor
"@mcpjam/inspector": patch
---

A Claude web client offers claude.ai's own models (Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5) and an effort, and each chat is set to both before anything is sent. A saved model selection can now name `source: "account"`, the client runtime's own account, which has no connection and never falls back.

While an organization requires its own AI keys, Claude web is not available, in the Playground, the model pickers and eval launch alike: it runs on a claude.ai account, not on an organization key.
