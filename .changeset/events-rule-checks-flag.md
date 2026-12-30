---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
---

Add the `MCPJAM_CONFORMANCE_EVENTS_ENABLED` switch for the new Events rule checks (`events-1` and up). It is off by default, so the SDK and CLI keep running the current Events checks. No rule check exists yet: with the switch on, an Events conformance run reports no checks and ends as incomplete.
