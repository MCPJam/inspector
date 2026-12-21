---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

`mcpjam test`: when an iteration's model calls hit a rate limit or a provider outage and never recover, the report labels that iteration `rateLimited` or `unavailable`, as it already did on the SDK's own runner. The app's eval engine now tells the caller which iteration each model is for, and a call that recovers on retry leaves no label.
