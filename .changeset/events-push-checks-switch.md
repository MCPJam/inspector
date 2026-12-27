---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/python": patch
---

Add the `MCPJAM_CONFORMANCE_EVENTS_PUSH` switch for the Events rule checks that can only read a push stream (`events-1` and `events-2`). It is off by default, so a run with `MCPJAM_CONFORMANCE_EVENTS_ENABLED` on leaves those two out, and naming one in `--checks` or `checkIds` gives an error that names the switch. A rule check that can also poll or read a webhook runs as before. `runEventsConformance` takes the same choice as `pushChecks`.
