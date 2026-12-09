# Background evaluation preparation: implementation notes

The Inspector frontend now consumes real prepared cases; its old sample data is used only by explicitly seeded tests. **Eval my server opens the shared Generate test cases workspace directly:** saved cases on the left, refinement chat on the right, and Continue into run confirmation.

## Backend first

Changes are in `/Users/prathmesh/mcpjam-backend`:

- `convex/evalPreparations.ts`: authenticated ensure/get/review APIs, durable scheduling, job claims, completion guards, and crash watchdog.
- `convex/evalPreparationWorker.ts`: saved-snapshot LLM generation through the existing generation and billing path, case validation, and suite persistence.
- `convex/lib/evalPreparationPolicy.ts`: 24-hour regeneration interval.
- `convex/serverInspections.ts`: schedule after successful connect snapshots and observed runtime capability changes.
- `convex/schema.ts`: preparation and per-user review tables.
- `convex/evalGeneration/routes.ts`: common generation function used by both HTTP and internal scheduled actions. It retains existing billing checks and usage accounting; it does not persist a user's bearer token for later work.

Deploy this backend schema and functions to the intended development/staging deployment before running the updated Inspector UI. This change does not deploy production or run a broad historical backfill. An old attachment with an inspection is prepared on its next Evaluate visit; one without metadata needs a reconnect.

## Behavior

First capture queues immediately. Reconnects with unchanged metadata reuse results. Changed snapshots are coalesced, with the latest snapshot used when the daily deadline arrives. Generation failures get two retries, at 15 and 60 seconds. A three-minute watchdog recovers an interrupted action; attempts and generation numbers reject late completions. The provider request times out at two minutes. Normal billing budgets still apply.

Generation authors at most six starter cases per pass, grouped into core capabilities and follow-up requests. It never calls application tools. Cases whose expected tools are not explicitly read-only, or are marked destructive, are visible but excluded from the initial selection. Findings are empty until evidence-backed discovery findings are integrated; the previous invented warnings are gone.

The page subscribes to persisted state. Edits are stored per user/server with optimistic revision checks, with session storage only as an editor buffer. Updated suggestions require an explicit Add new suggestions action and do not replace edited cases. The first-run confirmation uses actual configured clients, pins each client to the chosen server, and defaults to one iteration. Suite/case creation and run requests use stable idempotency keys across retries and invoke the existing quota/readiness/execution flow.

## Deliberate boundaries

- Capability changes are detected when existing inspection paths capture them, rather than by a newly introduced always-on polling process.
- Complete model responses are published as suites; individual suites are not streamed mid-response.
- The initial validator checks required authored content, known tools, deduplication, and step conversion. Failed output retries through the bounded generation cycle; there is no separate targeted repair pass yet.
- Updated suggestions are added explicitly with prompt-based deduplication. A full field-by-field revision comparison remains follow-up work.
- A local Inspector uses its configured Convex backend for this feature; fully offline local-only generation/storage is not implemented.

## Validation

Backend coverage exercises first-connect generation, reconnect/fallback deduplication, daily coalescing, retry exhaustion, stale completion rejection, removed-server publication, access isolation, and conflicting review edits. Existing generation-route and inspection tests are included.

Frontend coverage exercises loading/progress, real generated results, configured clients, preserving edits, excluding cases requiring setup, idempotent authoring, case editing, Evaluate navigation, and the existing run handler. Model calls are mocked in tests; no live LLM generation or deployment is implied by these checks.


## Conversational refinement

The prepared-case workspace reuses `SuiteCaseGenerationWorkspace`, including its responsive split layout, case list, and chat composer. Cases arrive in that workspace as background preparation completes. Selecting a case opens its editor; returning restores the same draft and conversation. Selection and removal remain available directly in the list.

`evalPreparationRefinement:refine` operates on the saved tool snapshot, current review, and recent conversation. The LLM returns explicit additions, updates, and removals, or a conversational reply without edits. Only referenced cases change; unknown tool/case/suite references fail validation. Chat history and edits are committed together. Concurrent review edits reject the model's stale result, and repeated request IDs return the saved result rather than generating twice.

These are explicit user requests using the existing model billing and usage accounting. They do not reset or consume the 24-hour automatic regeneration interval. Refinement invokes no application tools. The review lock expires after three minutes to recover from an interrupted request; provider calls are bounded to two minutes.

Deploy the new backend refinement action, review endpoints, and additive review-table fields before exposing the chat in Inspector. Tests use a mocked model; live provider generation has not been exercised by the test suite.
