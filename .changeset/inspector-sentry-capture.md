---
"@mcpjam/inspector": patch
---

Inspector now captures every eligible browser trace and server error. Set `SENTRY_ERROR_SAMPLE_RATE=0` to disable server error reporting. Positive values now capture all eligible errors. Session recording settings are unchanged.
