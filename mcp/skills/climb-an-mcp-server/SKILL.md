---
name: climb-an-mcp-server
description: Inspect MCPJam Climb history through hosted MCP, test one authorized change on a mock and hand the evidence to a member for Keep or Revert.
---

# Test one change

1. Use `list_projects` and `list_climbs`, then `get_climb` in the selected project. Check the source run with `get_eval_run`. Resume an existing climb rather than starting another. If the project refuses access, stop.
2. For a new climb, find a finished run with `list_eval_suites` and `list_eval_suite_runs`. Confirm the target and real server before `start_climb`. For a finding, require a member's recorded acceptance. Do not infer approval from a suggestion.
3. **Submitting a round costs money.** Require explicit permission, an isolated mock and a supported way to enforce the requested limit. Otherwise stop before launch. Never change the real server, sign-in or faults. If a member must sign in, direct them to Inspector.
4. Check the current `submit_climb_round` schema. Run the unchanged mock baseline first. Wait for it to settle before testing one change against a named target. Pin the mock version and parent. Use one request key per launch. After a timeout, check `get_climb` first. Retry only the identical request with its original key. If you cannot recover it, do not guess.
5. Read `get_climb_changes` for each round. Compare matched cases against the parent and unchanged mock separately. Report goal completion alongside token use, regressions and missing grades. Cite the source and round runs. A group of removals is one change, not evidence about each removal.
6. A measurement is not a decision. A member chooses Keep or Revert in Inspector. Distinguish older automatic verdicts from member decisions. Missing evidence is unknown. Keeping a change selects it for review. It does not verify a fix. Rebuild the server with the change and rerun the suite with separate authorization before claiming improvement.

After reconnecting, rebuild the timeline from saved rounds and decisions. Check later comparable runs for recurrence. If the history is incomplete, say which comparison you cannot make.
