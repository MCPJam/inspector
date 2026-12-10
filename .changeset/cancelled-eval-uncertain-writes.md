---
"@mcpjam/inspector": patch
---

A cancelled Eval run now keeps the tool calls it dispatched before Cancel, so it no longer shows Calls 0 when a write may have gone through. A write that was still running is marked on the run as unknown, and Run again asks you to confirm you checked your server before it can repeat it.
