---
"@mcpjam/inspector": patch
---

An iteration's scorecard says it failed when a Required evaluator scored below its threshold, even if a Required code evaluator also errored, and a code evaluator row with no matching definition keeps its logs. Replaying a run is no longer blocked by sandboxes the suite's own scripts and graders need now, since a replay runs the run's frozen setup. A refused test of a code evaluator draft is marked out of date once the draft changes.
