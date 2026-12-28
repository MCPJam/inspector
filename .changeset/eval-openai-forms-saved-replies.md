---
"@mcpjam/inspector": patch
---

Evals answer OpenAI forms (`openai/elicitation`) from a case's saved replies on clients whose Forms extension is on, the same way the Playground offers them, behind the client workspace rollout. An invalid saved reply stays on the client. In a tool-call step, it fails the iteration with a message naming the field. During a model turn, the tool call fails and the model receives the error.
