---
"@mcpjam/inspector": patch
---

A cancelled Eval run now marks a write as unknown when you cancel within seconds of it starting, including when the write finishes before the run notices the Cancel. Run again asks you to confirm you checked your server before repeating it.
