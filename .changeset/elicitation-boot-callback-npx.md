---
"@mcpjam/inspector": patch
---

The local inspector started with `npx` now declares elicitation when it connects to a server on protocol 2025-11-25 or earlier, so a tool that asks the user for input shows the elicitation dialog in Tools and the Playground. Before, the capability was left out of `initialize` until something opened the Tasks tab, and the server rejected the request with "Client does not support form elicitation."
