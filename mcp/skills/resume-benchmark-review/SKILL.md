---
name: resume-benchmark-review
description: Trace a recorded MCPJam finding through member review, evaluator drafting and backtesting.
---

# Resume a Benchmark Review

Do not copy private evidence or treat a suggestion as acceptance. Only a member decides in Inspector.

When Preview tools are listed, use `search_review_evidence` on the exact session and `propose_review_evidence` for one supported finding instead of submitting it twice. Resume with `get_review_status`. Only for a recorded acceptance, use the stored decision timestamp and original run with `get_finding_resolution`.

Report the supporting run by ID and state the limit: this read shows current support, not verification history. After a recurrence, the current run can replace an earlier verification in this view. Do not infer that the earlier verification never happened.

If needed, `propose_finding_evaluator` returns a draft, not a saved check. Validate it with `backtest_eval_run` against both failing and unaffected Journeys. A backtest is not proof the server was fixed.
