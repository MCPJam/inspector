---
"@mcpjam/inspector": minor
---

Eval runs carry out `agent` steps. On each action the agent sees the app's named controls and text fields, then clicks, types, finishes or gives up, and each action is traced under the step. The step fails when the agent gives up (with its reason) or uses up its actions or time (saying which). A `{{secret:NAME}}` in the instruction stays a reference in everything the model reads and is filled in only when typed, from the project environment's secrets on hosted runs; a run that can't read them fails the step naming the secret. While the step runs, a question no saved reply fits goes to the agent, and so does an approval no rule decides when the step's `canApprove` is on; otherwise that approval is denied. The agent uses the case's model, on the same path and billing as its prompt steps, and a case with an agent step now counts as needing a model.
