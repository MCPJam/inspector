---
"@mcpjam/sdk": patch
---

`selectFormSchema` (set with `setMrtrInputCollector`) and `uploadEvalArtifact`'s `customParser` can now return a promise, which the SDK awaits. Existing synchronous functions work as before, and `validateRoundResponses` stays synchronous: it refuses a selector that returns a promise instead of validating against it.
