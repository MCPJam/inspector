---
"@mcpjam/inspector": patch
---

The Events suite in the Inspector lists the push-only rule checks (`events-1` and `events-2`) only with the new `conformance-events-push` flag on. The flag is off by default. A rule check that can also poll or read a webhook is listed as before.
