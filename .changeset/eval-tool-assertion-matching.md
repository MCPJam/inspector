---
"@mcpjam/inspector": patch
"@mcpjam/evaluators": patch
---

Required tool call checks use the case's argument matching mode when the check omits it. Hosted results report an arguments score only when at least one required call checks arguments. A required call with argument matching set to ignore still has to occur.
