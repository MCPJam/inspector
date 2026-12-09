---
"@mcpjam/sdk": patch
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

`progress-values-increase` (S304) now reads progress notifications that a 2025-03-26 server sends inside a JSON-RPC batch; before, such a server was skipped instead of graded. The new `progress-token-from-active-request` check reads them the same way. Other revisions do not allow batches and are unchanged. Both checks also no longer pass a tool call that the check's timeout cut off before it answered: it is now "could not run (timed out)", while a violation seen before the cut still fails.
