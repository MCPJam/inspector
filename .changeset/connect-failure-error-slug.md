---
"@mcpjam/inspector": patch
"@mcpjam/sdk": patch
---

Preserve normalized connection failure details on reconnect and OAuth error paths so server cards show the specific cause and next steps instead of a generic failure, classify unresolvable hostname egress refusals as `transport/enotfound`, preserve numeric `rawCode` on `auth/http_401` failures, and ensure `server_connect_outcome` always records `error_slug` on failures and timeouts.
