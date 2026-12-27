---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Add five Events rule checks for `events/subscribe`, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: malformed webhook secrets are refused (`events-6`), a subscription expires unless the client asked for no expiry (`events-7`), a caller with no login cannot subscribe or unsubscribe (`events-8`), an `http://` callback URL is refused (`events-9`), and a caller cannot subscribe to what it has no permission for (`events-10`). For `events-10`, name an event and arguments that are off limits for the caller in `checkInputs`; without them the check is skipped. When a run has no login or no webhook receiver, the rule checks that need one are skipped too: they say what to set up, and cost no points.
