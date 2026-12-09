---
"@mcpjam/inspector": patch
---

Retry on an App that failed to open now works. When an App's entry-point call comes back with an error, the failed copy is closed right away, and Retry opens a new one that calls the server again. Before, Retry replayed the same failure without reaching the server until the App was closed. Retry waits for that close, and closes again if it failed, so it never gets the failed copy back. An App opened from a deep link reopens at the same destination. If the response was lost on the network or unreadable (such as a gateway error page), Retry still repeats the same activation, which runs at most once.
