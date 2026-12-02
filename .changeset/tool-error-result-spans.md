---
"@mcpjam/sdk": patch
"@mcpjam/inspector": patch
---

A tool result with `isError: true` now records a failed tool span in SDK eval runs, so the trace timeline and the trace export show the call as failed, as hosted evals already do. A policy-blocked call still records no span. A run that already counted the result as a tool error keeps its verdict; one whose stored transcript lost the `isError` flag (an error result with images, or a host that turns tool results into text) now fails the tool-execution check, as the same run does when hosted. In hosted evals, an App's tool call that gets such a result is recorded as failed, and the App and the model still receive the result as before.
