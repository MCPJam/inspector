---
"@mcpjam/inspector": minor
---

Eval runs decide tool calls that need approval from the case's `toolApprovals`: the first rule that fits the call's tool, the suite's server name and the arguments it lists decides it, up to the rule's `times` per iteration, and a call no rule fits, or past the cap, is denied. Each iteration records the questions servers asked and the calls it decided, so the `serverAsked` and `approvalDecided` checks grade them; a question no saved reply fits and a denial no rule covered are marked as leaving the recording. Interact steps now wait up to 15 s for their app to mount and their target to appear. Cases no longer read the unused `advancedConfig.modelToolApprovals`.
