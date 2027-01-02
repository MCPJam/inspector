---
"@mcpjam/inspector": patch
---

A Claude web or ChatGPT web turn on a local Inspector now says when its browser is still installing, with progress, and asks you to send again when it finishes. When the install failed or the browser is missing, it names `npx playwright install chromium` instead of showing Playwright's raw error.
