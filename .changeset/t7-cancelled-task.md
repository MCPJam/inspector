---
"@mcpjam/sdk": patch
---

Inline Result (`tasks-inline-result`, T7) is now not applicable on the tasks extension wire when the task ends `cancelled`, instead of passing. A cancelled task is returned with its status and nothing else; the result and error rules apply to completed and failed tasks, so there was no payload to grade.
