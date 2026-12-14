---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

Use `mcpjam cloud eval run --wait-for-slot` to wait up to 30 minutes when two runs are active. Refreshing a signed CLI token no longer resets the caller's run count.
