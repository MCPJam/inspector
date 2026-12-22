---
"@mcpjam/cli": patch
---

`cloud projects servers connect` prints the handoff link only once the request waits on a person, and exits 1 when the request ends failed, expired, or cancelled, or when the connected server is disabled or can't be confirmed enabled. With no project given or configured, it asks in the terminal; without a terminal, or with `--format json`, it exits 2 with `PROJECT_REQUIRED` and lists the projects. A malformed flag such as a non-http(s) `--url` is now a usage error (exit 2).
