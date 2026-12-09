# GitHub context in Evaluate run history

A GitHub run row must identify the code under test and link back to its GitHub check. Keep the existing suite/run/date, client/model, verdict, iteration pass, latency, tokens, and tool-call columns. Add a Git / CI cell with repository, PR, branch, short commit SHA, and a check or workflow link.

The source column and filter are labelled **Platform**. When `ciMetadata.prUrl` is supplied, the platform badge includes a linked `#123` tag; the number comes from the recorded PR URL. A legacy `runUrl` pointing directly to a github.com pull request also works. Workflow run IDs are never treated as PR numbers. The UI accepts this optional field, but persisting and returning it still requires the backend changes below.

## Available now

`testSuites:listProjectRuns` exposes `ciMetadata`: provider, pipelineId, jobId, runUrl, branch, commitSha. The UI now renders these and filters loaded history by repository, branch, and commit SHA prefix. Repository is derived only when runUrl explicitly names a github.com repository. It is not inferred from a suite name or its current integration settings. Absent GitHub metadata is labelled “Not recorded.”

The GitHub checks worker claim already includes repoFullName, prNumber, headSha, and triggerId. Its prepareEvalRun request sends source and idempotencyKey, but does not forward these Git fields. The run-start recorder has no CI-metadata argument. The Convex implementation is maintained outside this repository, so the UI cannot guarantee that GitHub rows contain metadata yet.

## Required backend work

Extend the persisted run context and compact list projection together. Use frozen launch-time values, not the repository's current branch or current PR head.

| Field | Row display | Filter |
| --- | --- | --- |
| repositoryId, repositoryFullName | owner/repo link | Repository |
| prNumber, prUrl (optional prTitle) | PR #123 link | PR number |
| branch, baseBranch | head branch → target branch | Head and target branch |
| commitSha | Short SHA linked to the exact commit; full SHA in tooltip | SHA prefix |
| checkRunId, checkRunUrl | Open GitHub check | Optional |
| runUrl, pipelineId, jobId (workflow runs only) | Open CI run | Optional workflow |
| eventName, actorLogin | Trigger and actor, secondary detail | Optional trigger/actor |

Do not call a GitHub App check an Actions workflow. Keep workflow and check links distinct. The mandatory minimum for a check-triggered run is repository identity, PR number, exact head SHA, and a check link when GitHub has assigned one. Branch names require extending the claim payload; the current claim does not contain them.

Persist trigger context when associating a run with its GitHub trigger, or extend the authenticated run-start contract. The backend must validate the trigger/run/project association, preserve metadata across idempotent retries, and include it in listProjectRuns. The worker must not start sending extra mutation fields until that backend contract is deployed.

Backfill old runs only where a recorded trigger-to-run association establishes the values. Otherwise retain “Not recorded.” PR filters and links can then be enabled in the UI without inventing PR data from suite names or commit messages.

## Comparison semantics

The current percentage-point indicator compares with the preceding loaded run in the same suite. For a PR gate comparison against its base commit, the backend must supply an explicit baseline run/commit and comparison result; it should not be inferred from whichever row happens to precede the PR in the global feed.
