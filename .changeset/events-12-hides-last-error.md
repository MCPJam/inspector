---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

The Events check `events-12` no longer shows a `lastError` that is not one of the six listed words. The server wrote that text, so it could hold a secret, such as a login token. The message now says that the value is hidden.
