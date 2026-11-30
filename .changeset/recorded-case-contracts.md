---
"@mcpjam/sdk": minor
"@mcpjam/evaluators": minor
"@mcpjam/inspector": minor
"@mcpjam/cli": patch
---

Eval cases can carry what a recorded session needs to replay. `toolApprovals` decides tool calls that need approval: rules matched by tool, server and partial arguments, the first that fits decides, and `times` caps how many calls a rule decides in one iteration; a call no rule fits is denied. A new `agent` step holds an instruction an agent carries out in an app at run time, with action and time budgets and a `canApprove` switch, and a prompt step can keep the tool calls it made when recorded (`recordedToolCalls`). Two checks read a run's decisions: `serverAsked` and `approvalDecided`. Iterations gain the `left_recording` status, for a run that failed after meeting a question or approval its recording didn't cover, which verdicts and gates leave out (`leftRecording`), and an `effort` count of the questions, approvals and clicks it took. Runners that predate agent steps fail them rather than skip them. A suite file's `toolApprovals` sync to the hosted case with `mcpjam cloud eval run --file` and come back with `eval export`. A local run (`mcpjam test`) and a code-first `EvalTest` refuse `toolApprovals`, `serverAsked` and `approvalDecided`, since neither has a client to apply the rules or record the decisions.
