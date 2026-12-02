---
"@mcpjam/sdk": patch
---

Result Type Discipline (`tasks-result-type-discipline`) and Undeclared Creation Refused (`tasks-undeclared-creation-refused`) no longer treat a `tools/call` result with `resultType: "complete"` as a task because it carries a `taskId` member. The tasks extension makes `resultType` the discriminator, and only `"task"` marks a `CreateTaskResult`. A result with a `taskId` and no `resultType` at all still fails as an undiscriminated task.
