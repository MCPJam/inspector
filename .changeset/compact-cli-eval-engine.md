---
"@mcpjam/cli": patch
---

The CLI now includes the shared evaluation engine and installs without downloading Inspector. `mcpjam test` uses the same grading and exit codes. Commands that open Inspector can still attach to a running instance or start one on demand.
