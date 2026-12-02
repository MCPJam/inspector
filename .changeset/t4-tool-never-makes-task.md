---
"@mcpjam/sdk": patch
---

Undeclared Task Creation Refused (`tasks-undeclared-creation-refused`, T4) now checks that the probe tool makes a task when the tasks extension is declared before it passes a plain answer to the undeclared call. A tool that never makes a task (for example one that always returns `isError`) gave the server nothing to keep back, so the check now reports could not run instead of passing. When no other Tasks check made the declared call, T4 sends one itself.
