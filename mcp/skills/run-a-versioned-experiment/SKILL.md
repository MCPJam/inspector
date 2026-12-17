---
name: run-a-versioned-experiment
description: Compare one authorized MCPJam change with the original control and its immediate parent.
---

# Run a versioned Experiment

Require explicit member authorization and a known maximum cost before execution. Run the unchanged baseline first. Reuse a request key only for identical retries, after checking saved rounds. Only a member chooses Keep or Revert.

Before the first Climb, check `list_climbs` for approved `previewTargets`, even when there are no Climbs. Stop if the requested build, tools or current scope are missing. When Experiment tools are listed, use `start_experiment` for a versioned target and `submit_experiment_round` for an authorized execution. Pin the control and candidate. Include the reviewed build ID and `catalogHash` for each Preview pin. Reject unsupported targets and unsafe writes; do not fall back to an unversioned launch. Resume with `get_experiment_decision` for the exact round run ID. A stale reference requires rediscovery, not a new launch. Compare against both the parent and the unchanged control.
