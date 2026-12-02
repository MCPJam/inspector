---
"@mcpjam/sdk": patch
---

Wire Schema Valid (`wire-schema-valid`) now reports could not run when a result could not be matched to the request it answers (its id matched no request), instead of passing. Such a result is checked only against the generic JSON-RPC message, not its method's result, so the check had not graded it as it says it does. The unmatched results are listed in the details, also when a schema violation elsewhere fails the check.
