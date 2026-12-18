---
name: resume-benchmark-review
description: Trace a recorded MCPJam finding through member review, evaluator drafting and backtesting.
---

# Resume a Benchmark Review

Do not copy private evidence or treat a suggestion as acceptance. Only a member decides in Inspector.

When Preview tools are listed, use `search_review_evidence` on the exact session and `propose_review_evidence` for one supported finding instead of submitting it twice. Resume with `get_review_status`. Only for a recorded acceptance, use the stored decision timestamp and original run with `get_finding_resolution`.

Report the supporting run by ID and state the limit: this read shows current support, not verification history. After a recurrence, the current run can replace an earlier verification in this view. Do not infer that the earlier verification never happened.

If needed, `propose_finding_evaluator` returns a draft, not a saved check. Validate it with `backtest_eval_run` against both failing and unaffected Journeys. A backtest is not proof the server was fixed.

## Hand the draft to a member

Send the run link, finding ID, tool name and backtest summary. Do not put draft data in the URL. In Inspector, ask the member to:

1. Choose **Finish review**, then open the accepted finding in **Results**.
2. Choose **Create evaluator** → **Suggested from this finding** → **Review draft for <tool>**.
3. Compare the report-only assertion with the one you backtested. If the tool is missing, the decision is stale or the assertion differs, stop and refresh Review. Do not recreate the draft from scratch.

Only the member can choose **Save to Benchmark**. Saving does not verify a fix or authorize a run.

## Resume from a fresh client

Recover the accepted finding with `list_review_findings`. Keep the same project, `suiteId`, `findingId`, original `runId` and exact `decidedAt`. If `get_finding_resolution` advertises `outcomeRunId`, call it once per authorized, completed ordinary follow-up in that Benchmark. Set only `outcomeRunId` to the follow-up run ID.

Report the linked evaluator version and each `advisory.iterations` entry (`iterationId`, `passed`) by follow-up run, separately from verification state and its supporting run. If the read is unsupported, denied or missing results, mark the evidence incomplete. Do not infer a pass or failure. Only a member can verify a fix in Inspector.

When tracing earlier decisions, treat bounded history as incomplete. A missing finding or run is not evidence that it never existed. Use saved IDs for direct reads and report any gaps.
