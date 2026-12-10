---
"@mcpjam/inspector": patch
---

A cancelled Eval run now also marks a write as unknown when its tool call failed or timed out before Cancel, since the server may still have committed it. Run again asks you to confirm you checked your server before repeating it.
