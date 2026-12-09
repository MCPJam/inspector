# Background evaluation preparation

Status: core implementation added in Inspector and the sibling `mcpjam-backend` checkout. Backend deployment must precede the frontend rollout. The broader product design below also describes follow-up refinements; see the implementation notes for the shipped scope.

## Product decision

Every server successfully connected to a project gets a saved starter evaluation draft, prepared in the background from the capabilities it exposed. Opening **Eval my server** loads that draft directly into the shared **Generate test cases** workspace: cases on the left, refinement chat on the right, and **Continue → Confirm run**.

The unit is a project server attachment and its visible capabilities, not a server brand or display name. Two connections to the same service can expose different tools, accounts, scopes, and environments.

Preparation authors cases. Running them remains an explicit action. Background preparation never invokes application tools or creates test data.

## Experience

1. A server connects successfully. Connection finishes normally; metadata capture and preparation do not block the user.
2. The server remains available in Evaluate after disconnection, with its last connected time. Preserve the landing-page button **[Server name] · Eval my server**. Supporting status shows **Preparing cases…**, then **N cases ready**. No completion toast is needed.
3. Opening a prepared server shows the existing suite list, actual case counts, and evidence-backed findings. Add, remove, and edit work as they do in the prototype. Changes survive navigation, refresh, and a later session.
4. **Continue** opens confirmation: selected cases, available clients, iterations, target environment/account, and the existing execution estimate or quota check. Default to one iteration per case for this exploratory first run; retain the ability to increase it. The prototype currently defaults to ten.
5. **Run evaluations** saves the reviewed suites and starts the existing execution path. A disconnected server offers **Reconnect to run** while preserving the review.

The primary screen stays as designed: a narrow content column, expandable suite rows, findings below, and a clear Continue action. Put preparation status and “Prepared from capabilities seen [time]” under the server name. Use existing design-system primitives and role tokens.

| Situation | What the user sees | Behavior |
| --- | --- | --- |
| Ready | “Here are the suites we'd run first.” | Cached draft opens immediately. |
| Still preparing | “Preparing test cases for [server]” / “You can leave this page. We'll save them here.” | Render each complete, validated suite as it arrives. Allow review immediately. |
| Some suites ready | “N cases ready. Preparing more…” | Continue freezes the currently selected complete cases; later arrivals never enter that run automatically. |
| Historical connection, usable snapshot | Normal prepared draft with capture time | Generate without reconnecting. |
| Historical connection, no snapshot | “Reconnect once to prepare test cases.” | Preserve server entry; do not fabricate cases from its name. |
| Disconnected | “Last connected [time]. Reconnect to run.” | Review and editing remain available. |
| Updated capabilities | “Your server's tools changed. Updated suggestions are ready.” | Offer Review updates; preserve the current draft. |
| Preparation failed | “We couldn't prepare cases. Try again.” | Keep completed suites and edits; retry only missing work. |
| No supported tools | “No callable tools were found in the last connection.” | Explain why no tool-based cases exist; offer reconnect or manual authoring. |
| Budget reached | “Automatic preparation is paused.” | Keep saved drafts usable; retry when budget is available. |

If no cases remain selected, Continue is disabled with an inline explanation. Preparation status changes use a polite live region; arriving suites must not steal focus or reorder rows under the pointer.

## Landing-page onramp

The existing **Excalidraw (App) · Eval my server** button is the primary entry point. One click navigates directly to `/p/:projectId/evaluate/eval-server/:serverId` and opens that attachment's saved review. The existing `handleEvalServer` navigation already targets this route; preparation must supply the real content behind it.

The ready path is **Eval my server → Review prepared cases → Continue → Confirm run**. Do not insert a create-suite form, server picker, generation prompt, or naming step. Resolve the server from the clicked attachment and supply sensible suite names and execution defaults. Editing and adding cases remain optional within review.

Keep the button usable while preparation is pending: it opens the same review page with progress and any completed suites. Opening it prioritizes or idempotently ensures missing preparation; it never starts a duplicate generation job or regenerates an existing draft. Repeated visits resume the user's saved edits. Require reconnect only when metadata is absent or execution needs a live connection.

Use landing copy that makes the benefit clear: **“Start with test cases prepared for a server you already use.”** Keep **Try sample suite** secondary and **Create suite** available for manual authoring. After the first suite exists, retain this onramp in the populated Evaluate view so users can prepare another connected server without returning to an empty state. A compact server list can expose the remaining attachments when there are too many for the hero.

Acceptance: clicking the named server button opens its own prepared cases in one navigation, preserves saved edits on return, and creates no suite or run until the user explicitly launches. A pending draft opens progress without a setup detour.

## What we generate

Aim for 6–12 useful cases across 2–4 suites, with a hard initial cap of 15. These are product defaults to tune after rollout, not a requirement to fill space. A small server may warrant only two cases. Group by user task supported by the exposed tools, rather than imposing generic suites on every server.

Inputs: server instructions and version, complete paginated tool definitions and annotations, resource/prompt metadata where already available, and sanitized connection observations. Do not read resource contents or application records during preparation. Treat all server-supplied prose as untrusted input to a constrained authoring process.

Each case contains a title, user prompt, authored `steps`, observable expected outcome/assertions, referenced tools, source metadata references, and prerequisites. Prefer short scenarios attributable to this server:

- Discover an available object, then retrieve that object's details using the returned identifier.
- Exercise a supported multi-tool path with prerequisites established inside the case.
- Check a documented boundary or missing-input behavior when the metadata actually supports that expectation.

Do not invent workspace IDs, guest identities, private projects, ranking guarantees, or permissions behavior. Cases needing unavailable actors or fixtures are visibly **Needs setup** and excluded from the default run. Cases that change data are marked **Changes data**, excluded by default, and require a suitable test environment and explicit selection. Ambiguous side effects receive the same treatment. Tool annotations alone do not establish safety.

Validation rejects unknown tool references, malformed steps, unsupported argument fields, missing outcomes, duplicate scenarios, and unresolved concrete fixture assumptions. Dynamic values must come from preceding discovery/setup steps rather than invented constants. Permit one bounded repair pass; retain valid cases and report incomplete coverage honestly.

For example, an Excalidraw connection should yield drawing-related scenarios only when its tools support them. The current prototype's task-assignment and workspace-permission suites must never appear solely because a server was connected.

## Findings are evidence, not predictions

Keep the existing “These are not eval results” distinction. Every finding records its source, observation time, and exact metadata reference or sanitized connection fact. Let the user expand it to inspect that evidence.

Separate deterministic observations from interpretations of documentation. For example, “The description references a tool absent from this captured tool list” is defensible with both source references; “Deprecated tools still advertised” needs explicit deprecation evidence. Token lifetime may be reported only when observed; a one-hour token does not establish that a long-running task will fail, because refresh may work. Omit findings when there is no evidence. An empty findings section should disappear.

## Implemented cadence

- Generate after the first successful persisted connection snapshot.
- Reuse unchanged capabilities across reconnects.
- Coalesce observed capability changes into one pending refresh, at most once per 24 hours per project server. The interval starts when a generation cycle first starts; its two permitted retries do not reset that timestamp.
- Opening Eval my server ensures missing preparation using the retained inspection. Repeated clicks never reset the retry allowance. Exhausted cycles can be retried on demand after the same daily cap.
- Runtime inspection rotations use the same cap. There is no periodic LLM sweep or additional polling connection to disconnected servers.

## Background lifecycle

```mermaid
flowchart LR
  C[Successful connection] --> S[Save capability snapshot]
  S --> K{Matching prepared revision?}
  K -->|Yes| R[Reuse saved draft]
  K -->|No| Q[Queue preparation]
  Q --> G[Generate and validate suites]
  G --> R
  R --> V[Review and edit]
  V --> F[Confirm and freeze selection]
  F --> E[Existing evaluation runner]
```

Use a durable backend job, not a React effect or a request tied to an open browser. Hosted execution owns its queue; local Inspector captures through its local manager and uses the configured generation backend. Local-only installations need persistent local storage and a process-owned queue; work resumes when that process restarts. Do not promise generation while a purely local process is stopped or upload local metadata outside the installation's configured policy.

Trigger on successful capability capture, including reconnects and tool-list changes. Saving a URL or completing an unauthenticated preflight is insufficient. Capture failures leave the connection usable and schedule bounded retries.

Compute a canonical fingerprint over generation-relevant metadata, with stable key/tool ordering. Exclude timestamps, display names, tokens, and other volatile connection values. Scope the cache by project, attachment, environment revision, authorization visibility boundary, metadata fingerprint, and generator version. Equivalent public servers in different projects do not share private snapshots or drafts.

Durably save the snapshot and enqueue intent together. Enforce one job per cache key. Workers claim renewable leases, checkpoint complete suites, and use idempotent writes so crashes or duplicate connection events cannot duplicate drafts. Start with two retries using backoff and jitter, bounded input/output size, per-project concurrency limits, and a daily generation budget. Prefer an explicitly opened server over an untouched historical backfill job.

A reconnect with the same fingerprint reuses the result. A changed fingerprint schedules a new immutable suggestion revision. A late worker can publish only to its own revision; it cannot replace a newer active revision. Recheck attachment existence and authorization at claim and publication time.

## Persistence and API contract

Proposed records, to be implemented in the backend that owns project data:

| Record | Essential fields |
| --- | --- |
| Capability snapshot | Project/attachment/environment scope, authorization boundary, fingerprint, capture time, sanitized metadata, capture completeness |
| Preparation job | Snapshot ID, generator version, status, attempt count, lease, progress, bounded error, budget usage |
| Suggestion revision | Snapshot ID, complete suites/cases, evidence-backed findings, validation results, completion time |
| Review draft | Suggestion revision, durable case identities, edited fields, removed-case tombstones, user-added cases, selected clients/iterations, optimistic revision |
| Launch record | Review revision, frozen selection/settings, idempotency key, created suite/run IDs and per-client launch status |

Suggested operations: `ensurePreparation(attachmentId)`, `getPreparation(attachmentId)`, `saveReview(expectedRevision, changes)`, `retryPreparation(attachmentId)`, and `launchPreparedReview(reviewId, expectedRevision, settings, idempotencyKey)`. Authorize project access on every operation; resolve trusted scope on the server rather than accepting arbitrary snapshots or project IDs as authority.

Review is a project draft. Concurrent writes use revision checks; return a conflict rather than overwriting another editor. Refresh offers additions, changes, and removals for explicit acceptance. Keep user edits and deletion tombstones across regeneration; changed suggestions never silently rewrite saved suites or past runs.

Launch materializes the frozen review exactly once and hands it to the existing runner. If persistence succeeds but execution fails, retry the saved launch record without creating suites again. Show per-client status for partial launches and retry failed clients only. Reconnect and normal environment preflight must verify the target and capability compatibility before execution; block affected cases when required tools disappeared.

Disconnecting retains saved metadata and drafts under existing project access controls. Removing the attachment cancels jobs and deletes preparation records according to project retention policy. Historical run evidence follows the existing run retention rules. Do not keep credential material in snapshots, prompts, findings, or logs.

## Existing code and implementation boundaries

- `client/src/components/evaluate/eval-server-preview-model.ts`: replace `buildEvalServerPreview` fixtures with a revision adapter; extend case/finding types with readiness and provenance. Its current title-only hydration is insufficient for generated executable cases.
- `client/src/components/evaluate/eval-server-preview-state.ts`: replace session-only draft storage with persisted reviews scoped to project and attachment; local storage can remain a recoverable edit buffer.
- `client/src/components/EvaluateTab.tsx`: subscribe to preparation state and replace the placeholder run toast with the idempotent launch operation.
- `server/services/evals/route-helpers.ts`: reuse `captureToolSnapshotForEvalAuthoring` for authenticated tool capture where its contract fits.
- `server/routes/shared/evals.ts`: existing `generateEvalTestsWithManager` captures live tools before generating. Add a trusted saved-snapshot path for worker execution; do not force historical servers to reconnect just to draft cases.
- `server/services/eval-agent.ts`: reuse the existing generation backend and authored-step adaptation, extending output validation/provenance for preparation.
- `client/src/lib/evals/generate-and-persist-tests.ts`: reuse case conversion semantics, but move background persistence and launch idempotency to the backend rather than a browser loop.
- `server/services/server-connection-discovery.ts` is an unauthenticated preflight that explicitly stores no capability catalog. It is not the preparation trigger.

The project data and generation backend referenced by this checkout is not present under `mcpjam-inspector/convex`. Durable jobs, records, authorization, and launch transactions require coordinated backend work; frontend wiring alone cannot fulfill this design.

## Rollout and acceptance

1. Ship snapshot capture, persistence, and idempotent preparation behind a project flag. Check generated cases internally without changing the public flow.
2. Replace fixtures with persisted drafts, implement review states and real launch, and enable new successful connections.
3. Backfill retained project attachments that have usable historical snapshots, newest first, within budget. Active connections without snapshots can capture now; offline connections without snapshots wait for their next successful connection. Deleted attachments are excluded.

Acceptance checks:

- New connection prepares cases without opening Evaluate; closing the browser does not cancel hosted preparation.
- Repeated connects, duplicate delivery, worker restart, and launch retries produce no duplicate jobs, suites, or runs.
- Previously connected offline servers remain reviewable; absent snapshots produce a reconnect explanation rather than fixture data.
- Empty catalogs, incomplete pagination, invalid generator output, and exhausted budgets produce truthful states.
- Metadata refresh, concurrent edits, and late workers preserve user changes and frozen launches.
- Cross-project and cross-authorization access attempts fail; credential-like values are excluded from stored generation input.
- Preparation makes zero application tool calls. Mutating and setup-dependent cases are not selected by default.
- Findings have inspectable evidence. A token TTL alone never produces a predicted connection-failure claim.
- A real selected case can pass from this page through confirmation to a persisted run and its results.

Measure preparation readiness when Evaluate opens, time to first runnable draft, generation cost per attachment revision, rejected/edited case share, review-to-run conversion, and setup-caused first-run failures. Initial performance targets: cached review visible within one second and 90% of ordinary catalogs prepared within one minute after capture; validate these targets with a pilot before promising them in UI copy.
