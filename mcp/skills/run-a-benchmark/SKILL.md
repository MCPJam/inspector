---
name: run-a-benchmark
description: Plan a complete MCPJam Benchmark in Preview, check a member’s approval and resume the exact authorized run.
---

# Run a reviewed Benchmark

1. Discover the project and suite with `list_projects` and `list_eval_suites`. Confirm the scope. To add or replace a Journey, confirm the exact saved revision and target before `pin_eval_benchmark_journey`. Never edit the Benchmark just to make it runnable.
2. Use `plan_eval_benchmark` before spending. Omit filters for the whole Benchmark. Show the member every case, pinned revision, environment and repetition, including exclusions, missing judges, unavailable targets and maximum charges. Stop on unknown cost. Never narrow silently.
3. Use `request_benchmark_approval` with the exact selection and hashes. If an Experiment is planned, agree on a cumulative ceiling for the original run, both arms and verification. Set `limitMicros` (millionths of a US dollar) only on the original request. Omit it on pair and verification requests. Compare `requiredMicros` with `remainingMicros`; prior charges and open holds count. Stop if the remaining balance cannot cover the request. Save the original plan hash and request ID. Send its project-scoped link to a member. Opening it does not approve anything. Resume with `get_benchmark_approval`; wait while pending and stop if declined. Recheck the plan after approval. Check `get_approval_status` with the original plan hash and allowance ID. Stop if expired, changed, insufficient or unavailable. A Review acceptance or kept experiment does not authorize spending.
4. Only after authorization, use `run_eval_benchmark` with the reviewed hashes, pins, selection, allowance and a durable key. For the single ordinary run use `requestKey: originalRequestId`.
5. Read each returned run with `get_eval_run`. Match cells against the plan and report missing results, pass rate, goal completion and token use separately. Follow iteration cursors. `list_eval_suite_runs` is bounded: an absent row is not proof a launch failed. Never report an incomplete selection as the whole Benchmark.

## Verify after a change

1. Re-plan after saving the evaluator. Call `request_benchmark_approval` with the new selection and hashes plus top-level `verificationOf: originalRequestId`. Use the original approved request ID, not a run or allowance ID. This requests member re-review under the same approved spending limit.
2. Save the new verification request ID separately. Pass it to `get_benchmark_approval` and wait for member approval of the changed plan.
3. Call `get_approval_status` with the original plan hash (`planHash`) and original `allowanceId`. The ledger checks the original budget, not the changed plan. Stop on a mismatch or insufficient funds. Never request a separate budget to recover.
4. Only after both checks, use `run_eval_benchmark` with `verification: true`, the new approved plan and input hashes, reviewed pins and selection, the same allowance and `requestKey: verificationRequestId` (the new verification request ID). If verification is unsupported, stop. Never substitute an ordinary run.

## Resume from a fresh client

The project alone cannot list pending requests through hosted MCP. As the original requester, recover the saved review link or ask the member for it. Use its `project` and `approval` values as `project` and `requestId` for `get_benchmark_approval`. Those two IDs also work without the link. Never create a replacement request to find a missing one.

- Pending: wait for the member’s decision.
- `status: "running"` with `nextAction: "wait"`: the selection and allowance ID are intentionally withheld. Keep the exact payload and key. Do not re-plan or launch. Poll the same request with backoff and re-read it after the lease closes.
- Active with `nextAction: "check_plan"`: require the selection, allowance ID and ordered pins. Pass `{project, ...status.selection}` to `plan_eval_benchmark`. Compare both hashes and the ordered pins with the approval. Recheck the original allowance and remaining balance.
- Stop on any mismatch, unavailable approval, missing active fields, declined, expired, revoked, stale or exhausted approval, or any other state. Never retry a terminal refusal.

Save the key and exact payload before sending. On interruption, check saved runs and approval again. Repeat the identical payload with the same key until complete. Never replace an existing key on recovery, even if it differs from the recipe above. If an earlier attempt may have used a different key, recover it first or stop.
