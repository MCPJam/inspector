---
name: run-a-benchmark
description: Plan a complete MCPJam Benchmark in Preview, check a member’s approval and resume the exact authorized run.
---

# Run a reviewed Benchmark

1. Discover the project and suite with `list_projects` and `list_eval_suites`. Confirm the scope. To add or replace a Journey, confirm the exact saved revision and target before `pin_eval_benchmark_journey`. Never edit the Benchmark just to make it runnable.
2. Use `plan_eval_benchmark` before spending. Omit filters for the whole Benchmark. Show the member every case, pinned revision, environment and repetition, including exclusions, missing judges, unavailable targets and maximum charges. Stop on unknown cost. Never narrow silently.
3. Use `request_benchmark_approval` with the exact selection and hashes. If an Experiment is planned, agree on a cumulative ceiling for the original run, both arms and verification. Set `limitMicros` (millionths of a US dollar) only on the original request. Omit it on pair and verification requests. Compare `requiredMicros` with `remainingMicros`; prior charges and open holds count. Stop if the remaining balance cannot cover the request. Save the request ID and send its project-scoped link to a member. Opening it does not approve anything. Resume with `get_benchmark_approval`; wait while pending and stop if declined. Recheck the plan after approval. Check `get_approval_status` for this plan and allowance. Stop if expired, changed, insufficient or unavailable. A Review acceptance or kept experiment does not authorize spending.
4. Only after authorization, use `run_eval_benchmark` with the reviewed hashes, pins, selection, allowance and a durable request key. On interruption check saved runs and approval again. Retry only the identical request with the original key. Never change scope or keys to recover a lost response.
5. Read each returned run with `get_eval_run`. Match cells against the plan and report missing results, pass rate, goal completion and token use separately. Follow iteration cursors. `list_eval_suite_runs` is bounded: an absent row is not proof a launch failed. Never report an incomplete selection as the whole Benchmark.

For verification, re-plan and call `request_benchmark_approval` with the new selection and hashes plus top-level `verificationOf: originalRequestId`. Use the original approved request ID, not a run or allowance ID. This requests member re-review under the same approved spending limit. Wait for the new decision and recheck the remaining allowance. If the link is unavailable, stop rather than requesting a separate budget.
