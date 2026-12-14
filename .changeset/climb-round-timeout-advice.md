---
"@mcpjam/cli": patch
---

`mcpjam cloud climbs round` no longer tells you to retry with `--idempotency-key` when it times out, a flag it doesn't take. It says the round may have started its run without registering, and how to find and cancel that run before you submit the round again.
