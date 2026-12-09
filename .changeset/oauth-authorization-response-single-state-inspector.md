---
"@mcpjam/inspector": patch
---

OAuth checks run from the Inspector now count repeated `state` parameters in the sign-in callback, so the unscored S092 check can grade instead of reporting that it could not see the callback.
