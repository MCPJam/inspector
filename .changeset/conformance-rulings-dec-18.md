---
"@mcpjam/sdk": minor
---

Two conformance checks now grade by MCPJam's spec rulings of 18 Dec, under `mcp-protocol@2026-12-18.1`. Protocol Version Header Mismatch passes a refusal with HTTP 400 and -32022 as well as -32020. Subscription Acknowledgement Ordering fails a log or progress message tagged with the subscription before its acknowledgement. Both answers are scored again; neither awaits a ruling.
