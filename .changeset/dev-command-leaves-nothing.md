---
"@mcpjam/inspector": patch
---

Quitting a dev command now removes its server from every project it was added to, including one you switched away from before a restart. It also no longer removes a server that a running dev command still uses.
