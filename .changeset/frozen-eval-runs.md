---
"@mcpjam/sdk": minor
"@mcpjam/evaluators": minor
"@mcpjam/cli": minor
"@mcpjam/inspector": minor
---

Eval runs take a `mode`. A `frozen` run replays the tool calls each prompt recorded instead of asking the model, so it spends no model tokens. When the run's client asks before a tool runs, each call is approved or denied by the case's `toolApprovals`, and a call no rule fits, or past a rule's `times`, is denied. Checks on the model's reply, and checks on which tools the model chose, are skipped and reported with the reason. A case with an agent step, or with nothing recorded to replay, is refused before it starts. `run_eval_suite`, `run_eval_case`, `POST /eval-runs` and `POST /eval-run-groups` accept `mode`, and `mcpjam cloud eval run` and `cloud eval cases run` take `--mode live|frozen`. The mode is stored on the run; absent means live. The evaluators export `FINAL_MESSAGE_PREDICATE_KINDS`, the checks that read the model's reply.
