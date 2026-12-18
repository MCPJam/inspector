---
"@mcpjam/inspector": patch
---

Evals answer OpenAI forms (`openai/elicitation`) from a case's saved replies on clients whose Forms extension is on, the same way the Playground offers them, behind the client workspace rollout. A saved reply that doesn't fit its form, such as one that picks a part the form doesn't offer, fails the iteration with a message naming the field, and nothing is sent to the server.
