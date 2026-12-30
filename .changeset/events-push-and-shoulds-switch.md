---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/python": patch
---

Add the `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS` switch for two kinds of Events rule check: the ones that can only read a push stream (`events-1` and `events-2`) and the ones for a SHOULD rule (`events-22` and `events-23`). It is off by default, so a run with `MCPJAM_CONFORMANCE_EVENTS_ENABLED` on leaves those four out, and naming one in `--checks` or `checkIds` gives an error that names the switch. The other rule checks run as before. `runEventsConformance` takes the same choice as `pushAndShoulds`.
