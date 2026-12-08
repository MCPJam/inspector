---
"@mcpjam/sdk": patch
---

`submit_climb_round` refuses, before it starts a paid run, a mock that is not of the climb's server, a baseline case the suite no longer has (compared by id, not by count), a baseline whose iterations it cannot read in full, and a round while another is running. A round repeats the one-off accounts the baseline chose for the servers it keeps. When the platform refuses to record a round, `submit_climb_round` cancels the run it started for it.

`start_climb` says that it always watches goal completion when the run has it, as well as the pass rate, alongside the targets you pass.
