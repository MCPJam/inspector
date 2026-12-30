---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Add two Events rule checks for SHOULD rules, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: a webhook subscription is not granted for longer than the client's `ttlMs` (`events-22`), and the body of a delivery is at most 256 KiB (`events-23`). A server that breaks one of them gets a warning, never a failure.
