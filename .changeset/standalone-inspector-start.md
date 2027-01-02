---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
---

The CLI now allows up to three minutes for Inspector to download and start on first use. It reports early startup failures and stops a stalled launch when the timeout expires.
