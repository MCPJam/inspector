---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
---

Add the first five Events rule checks, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: additive schema changes keep subscriptions open (`events-1`), quiet streams get heartbeats (`events-2`), a missing `cursor` means start from now (`events-3`, skipped when the event type has no replay) and is accepted (`events-4`), and a server that leaves out missed events says `truncated: true` (`events-5`, skipped until you give the server's replay limit).
