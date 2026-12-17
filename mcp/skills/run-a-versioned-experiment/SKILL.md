---
name: run-a-versioned-experiment
description: Compare one authorized MCPJam change with the original control and its immediate parent.
---

# Run a versioned Experiment

Starting an Experiment requires Mock servers and permission to write mocks in the same project, even for registered Preview builds. If `start_experiment` is unavailable, stop and ask a member to check access. Do not switch targets or change project settings.

Check that the required tools are available. Start from a completed ordinary Benchmark run on the registered server, without a pair. Keep its selection, ordered Journey pins, repetitions, plan hash and allowance ID. Never pass a pair to `run_eval_benchmark`.

## Compare registered Preview builds

1. Check `list_climbs` for `previewTargets`, even before the first Climb. Pin the unchanged control and candidate separately with `kind: "preview"`, `serverId`, `buildId` and `catalogHash`. Stop on missing or expired targets, unsafe writes or tools outside the approved scope. Never substitute an unversioned target.
2. Call `start_experiment` with the completed run ID, server ID and objective. This creates the Experiment without running a round.
3. Call `plan_eval_benchmark` with the original selection and `approvedPreview: { climbId, control, candidate, readOnly: true }`. Match the ordered pins and repetitions. Check the maximum cost of both arms against the remaining balance.
4. Call `request_benchmark_approval` with that exact selection including the pair, its `planHash` and its `inputHash`. Omit `limitMicros`. Send the review link to the member for a separate decision in Inspector. Approval does not start a round.
5. Read `get_benchmark_approval` with the project and pair request ID. While pending or running, poll the same request without launching. On active approval, re-plan the exact pair. Recheck both pair hashes, build pins, Journey pins, repetitions and the original allowance ID. Use `get_approval_status` to check the balance using the original plan hash, not the pair hash. Stop on a refusal, missing evidence or mismatch. Never request replacement approval on retry.
6. Use `submit_experiment_round` for both arms with the same climb ID, pair plan hash and both pins. Give each arm its own request key and summary. Submit `kind: "baseline"` first without a control run or aim. Wait for it to settle and recheck the balance. Submit `kind: "change"` with the settled `controlRunId` and the objective as `aimKey`.

Check saved rounds before retrying. Reuse the same key only with an identical payload. Resume with `get_experiment_decision` for the exact round run ID. A stale reference requires rediscovery, not a new launch. Compare with both the immediate parent and unchanged control. Only a member chooses Keep or Revert. Neither a kept change nor a passing run proves improvement without matching goal evidence.
