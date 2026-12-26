---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Add three Events rule checks for the headers of webhook deliveries, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: every delivery has `webhook-id`, `webhook-timestamp` and `webhook-signature` (`events-19`), the `webhook-id` is not made from the `eventId` (`events-20`), and `X-MCP-Subscription-Id` holds the subscription's `id` (`events-21`). A rejection listed by a conformance webhook receiver can now name the headers the request had (`headerNames`).
