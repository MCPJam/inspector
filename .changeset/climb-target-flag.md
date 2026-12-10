---
"@mcpjam/cli": patch
---

`mcpjam cloud climbs start --target` refuses a bare `finding` before it calls the platform, and its help no longer lists one: a finding target is `finding:<id>`.
