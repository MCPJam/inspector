---
"@mcpjam/inspector": patch
"@mcpjam/sdk": minor
---

Keep the 401 challenge on a tokenless sign-in trace without reporting a refresh that never ran. SDK recovery hooks can use `markAuthRefreshDeclined` to surface sign-in without counting it as a failed refresh.
