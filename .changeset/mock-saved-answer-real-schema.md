---
"@mcpjam/sdk": patch
---

`checkSavedOutputs(definition, realTools?)` also checks a saved result against the real tool's output schema when the definition keeps it, so a mock refuses a saved answer that breaks it when it is saved, not first when a client calls the tool. A real schema that does not compile is left to the call.
