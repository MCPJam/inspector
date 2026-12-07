---
"@mcpjam/inspector": patch
---

An eval's Trace tab now shows a server's question, answered from a saved reply, as a row under the tool call that asked it. The stored question carries the step of that call in hosted evals too, where it was saved as step -1. A tool call a mock answered no longer shows an expand arrow that opens to nothing.
