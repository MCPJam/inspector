---
"@mcpjam/sdk": minor
"@mcpjam/cli": patch
"@mcpjam/inspector": patch
---

Add five Events rule checks for failed webhook deliveries, which run when `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on: a delivery answered with `410` is not sent again and the subscription lives on (`events-11`), `deliveryStatus.lastError` is one of the six listed words (`events-12`) and does not repeat the endpoint's answer (`events-13`), each retry has a new timestamp and signature (`events-14`), and an event answered with `413` is not sent again (`events-15`). The local webhook receiver can now answer deliveries with an error (`answerEvents`), and its observations include `webhookTimestamp` and `signatureValid`.
