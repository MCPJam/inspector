---
"@mcpjam/inspector": patch
---

A hosted eval run that outlasts the browser's sign-in token renews it while it runs, and each renewal now checks that the signed-in session hasn't been revoked. Revoking a session stops renewal; a token already issued keeps working until it expires.
