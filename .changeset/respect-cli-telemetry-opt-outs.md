---
"@mcpjam/cli": patch
"@mcpjam/sdk": patch
---

The CLI now honors `DO_NOT_TRACK=true` and `MCPJAM_TELEMETRY_DISABLED=true` as well as `1`. If saved telemetry settings are damaged or unreadable, the CLI pauses telemetry until it can read them again or you explicitly reset them with `mcpjam telemetry enable` or `mcpjam telemetry disable`.

The CLI also applies its telemetry settings to SDK diagnostics, including failed eval uploads. Standalone SDK calls keep their own settings.
