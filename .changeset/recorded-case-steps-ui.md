---
"@mcpjam/inspector": minor
---

Behind `eval-recorded-cases`, the steps editor adds Agent steps from "Add actions or assertions": an instruction the agent carries out as the user, the app it acts in, its budgets (10 actions and 60 s by default, at most 20 and 180 s) and a switch, off by default, that lets it approve tool calls no approval rule covers. The "Server asked…" and "Approval decided…" assertions are offered only with the flag on. Set up run offers Live or Frozen; Frozen sends `mode: "frozen"`, and says why it is unavailable when none of the cases can run frozen (an agent step, or no recorded tool calls). An iteration's results show where the run left its recording (and, for a "Left the recording" result, what to do about it), its effort count, and the checks a frozen run skipped with the reason.
