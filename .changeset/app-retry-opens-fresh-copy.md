---
"@mcpjam/inspector": patch
---

Retry on an App that failed to open now works. When an App's entry-point call comes back with an error, the failed copy is closed right away, and Retry opens a new one that calls the server again. Before, Retry replayed the same failure without reaching the server until the App was closed. If the response was lost on the network, Retry still repeats the same activation, which runs at most once.
