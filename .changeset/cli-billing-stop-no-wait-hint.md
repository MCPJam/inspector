---
"@mcpjam/cli": patch
---

Stop appending "Wait before retrying; do not retry in a loop." to action-required billing stops (locked wallet, declined card, spend limit, out of credits) while keeping the wait hint for retryable wait cases.
