---
"@mcpjam/inspector": patch
---

Preserve normalized connection failure details on reconnect and OAuth error paths so server cards show the specific cause and next steps instead of a generic failure, and `server_connect_outcome` always records `error_slug` on failures and timeouts.
