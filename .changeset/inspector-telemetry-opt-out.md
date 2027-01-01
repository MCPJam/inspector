---
"@mcpjam/inspector": patch
---

Inspector honors `MCPJAM_TELEMETRY_DISABLED=1` as well as `DO_NOT_TRACK=1` across startup, analytics, error reporting and remote feature flag lookups. Opening `/index.html` directly now applies the same runtime privacy settings as opening the app at its root.
