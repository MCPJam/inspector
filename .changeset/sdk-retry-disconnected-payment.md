---
"@mcpjam/sdk": patch
---

Recover from brief connection failures when starting evals or paying for iterations in Jest. Payment retries reuse the original iteration key, and payment failures report how many iterations completed.
