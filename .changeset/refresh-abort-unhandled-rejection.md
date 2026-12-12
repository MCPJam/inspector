---
"@mcpjam/sdk": patch
---

A connect or request aborted while `onUnauthorized` is refreshing the access token now rejects with the abort error only. The refresh's own failure no longer escapes as an unhandled promise rejection.
