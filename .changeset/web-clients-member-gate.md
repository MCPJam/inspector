---
"@mcpjam/inspector": patch
---

A local Inspector no longer needs a flag file to run Claude web and ChatGPT web: each turn checks the signed-in member's `web-clients-enabled` flag, and a member without it is told the client isn't turned on for this account. A flag file still overrides the member's flag, and the desktop app is unchanged.
