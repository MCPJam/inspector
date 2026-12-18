---
"@mcpjam/inspector": patch
---

Exclude refused and unverified web calls from evals, show each refused call with its reason, and report missing tool evidence instead of passing a negative check. In every eval, a check skipped after a check that errored now reads as unresolved, not as not applicable.
