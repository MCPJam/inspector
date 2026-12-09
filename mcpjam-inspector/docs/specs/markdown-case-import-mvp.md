# Markdown test-case import: audit and MVP plan

Status: implemented locally; deployment and live extraction/save verification pending.
Scope decision: interpret arbitrary Markdown with AI, rather than requiring a template.

## Implementation status

Implemented across `mcpjam-backend`, the inspector, and the SDK:

- Draft-only `POST /eval-import/extract-markdown`, with suite/project write authorization before billing, bounded UTF-8 input, a conservative context budget, a 90-second timeout, cancellation, and strict model-output validation. The model has no tools. Source excerpts, hashes, IDs, and extractor metadata are attached by the server.
- Local and hosted inspector adapters at `/api/{mcp,web}/evals/extract-markdown` and `/api/{mcp,web}/evals/import-markdown`. Saves reuse the existing shared batch writer and duplicate blocking. Cases inherit the suite model at run time (`models: []`), keeping retry payloads stable.
- One suite-owned dialog for empty and populated editable suites: upload, extract, review/edit/select, acknowledge ambiguous content, save, and inspect partial results. Missing rubrics block saving; unsupported workflows block selection. Retries reuse the prepared payload; after a confirmed partial response, users can edit only the failed cases.
- Optional `source` metadata in case storage, revision snapshots, create validators, SDK types, and the public case API. Editor updates preserve source metadata. The executable-test `import` contract and its run restrictions remain separate.

Validation includes extractor and route tests, backend persistence/revision/retry tests, Quick Run eligibility, local/hosted adapter tests, and dialog/entry-point tests. The local app's populated-suite entry and upload dialog were inspected visually.

Roll out the backend schema/query/endpoint before the SDK and inspector. Convex codegen is currently blocked by pre-existing local work: `convex/evalPreparationWorker.ts` imports `generateEvalCasesResponse`, which `convex/evalGeneration/routes.ts` does not export. No deployment was performed. Finish codegen and verify real extraction, save, reload, and editor behavior in local and hosted modes after resolving that blocker. Repository-wide inspector typechecks also report unrelated existing errors; targeted import tests pass.

The audit and plan below record the original findings and scope decisions.

## File-type decision tree

The upload choices are file formats: Markdown for the MVP, CSV and JSON later. Every supported format produces drafts for the same review and save flow. Executable-test framework conversion is outside this upload flow. The backend's existing `import` metadata is an internal contract concern, not a user-facing upload choice.

```mermaid
flowchart TD
    Upload["Upload test cases"] --> Type{"File type?"}
    Type --> Markdown["Markdown · MVP"]
    Type --> CSV["CSV · Later"]
    Type --> JSON["JSON · Later"]
    Type --> Other["Unsupported file type"]

    Markdown --> AI["AI extracts draft cases"]
    CSV --> Rows["Parse rows and map columns"]
    JSON --> Fields["Parse and validate case fields"]

    AI --> Validate["Validate draft cases"]
    Rows --> Validate
    Fields --> Validate
    Validate --> Review["Review, edit, and select cases"]
    Review --> Ready{"Selected cases complete?"}
    Ready -->|No| Fix["Show missing fields or unresolved issues"]
    Fix --> Review
    Ready -->|Yes| Save["Save cases to suite"]
```

All formats require input validation before conversion. In the MVP, CSV and JSON remain unavailable. A positive prompt-only case needs an expected-result rubric before saving; the review step must surface that requirement.

## Service diagram

This is the proposed Markdown MVP architecture. NEW marks work to implement; EXISTING marks reusable infrastructure. The inspector API adapter must support both local and hosted authentication.

```mermaid
flowchart TB
    subgraph Inspector["Inspector"]
        Upload["Upload Markdown"]
        Review["NEW: Draft review<br/>Edit · select · resolve warnings"]
        ExtractAdapter["NEW: Extraction API adapter<br/>Local / hosted authentication"]
        SaveAdapter["EXISTING: Batch API and shared writer<br/>NEW: connect upload review"]
        Editor["EXISTING: Case editor"]
    end

    subgraph Backend["mcpjam-backend"]
        Extract["NEW: Markdown extraction endpoint<br/>Validate input · authorize access"]
        Billing["EXISTING: Model billing and usage helpers"]
        Validate["NEW: Draft validation<br/>Source excerpts · conversion warnings"]
        Save["EXISTING: createTestCases mutation<br/>Permissions · validation · duplicates · retries"]
        DB[("Cases and revisions<br/>NEW: source metadata")]
    end

    Model["AI model<br/>Extract cases without executing tools"]

    Upload -->|"Extract cases"| ExtractAdapter
    ExtractAdapter --> Extract
    Extract --> Billing
    Billing --> Model
    Model --> Validate
    Validate -->|"Draft response through adapter"| Review
    Review -->|"Import selected cases"| SaveAdapter
    SaveAdapter --> Save
    Save --> DB
    Save -->|"Created cases and per-case failures"| Review
    DB --> Editor
```

Extraction returns unsaved drafts. Only **Import selected cases** writes to the suite; importing never starts a test run. A save retry reuses the prepared payload and idempotency key rather than repeating AI extraction. Source metadata remains a proposed backend contract, as detailed in the follow-up audit below.

## Original implementation (before this change)

- `client/src/components/evaluate/import-dataset-dialog.tsx` is a file-picker shell. It accepts one `.csv`, `.json`, or `.md` file, checks its extension and a 5 MiB limit, and supports drag/drop, selection, removal, and cancellation.
- It never reads file contents, parses Markdown, calls an extraction service, or persists cases. Import invokes an optional synchronous callback; without it, it displays an unavailable toast and closes. Despite the toast saying the file is “captured,” this path does not persist it.
- `suite-detail-overview.tsx` mounts that dialog without a file callback. `suite-iterations-view.tsx` does not supply `onImportCases`; the nonempty-suite Import button depends on that callback. Import needs a shared entry point that remains available after the first cases are added.
- Empty-state copy promises “MD / docx / test file”; the dialog accepts CSV/JSON/MD and rejects DOCX. Neither currently converts files.
- Existing dialog tests cover rendering, CSV/Markdown selection, extension/size rejection, and callback invocation. All seven passed during this audit. They do not establish a working import.
- The callback closes immediately and does not await asynchronous work. Invalid replacement selection can leave the previous valid file selected. There are no extraction, preview, save, partial-failure, or retry states.

## Reusable infrastructure and boundaries

- Case authoring uses the unified `steps` contract, with separate `expectedOutput` for an authored judge rubric. Reuse that contract and the normal case editor; do not introduce a competing case representation in storage.
- `server/routes/v1/evals.ts` exposes `POST /v1/projects/:projectId/eval-suites/:suiteId/cases/batch`. It validates cases, resolves model defaults, checks project membership, and calls the batch mutation. It supports idempotency keys, duplicate policy, and per-item committed/failed results. A successful HTTP response can still contain failed cases.
- `server/routes/shared/eval-case-batch.ts` provides the shared writer; the current contract caps each batch at 100 cases. Per-case import claims already exist in the SDK contract, but activate execution restrictions. The proposed upload flow needs explicit source metadata; it must not claim AI interpretation is an exact conversion. See the backend findings below.
- The existing generation flow is discovery-driven. `generateEvalTestsWithManager` rejects an empty tool snapshot. `server/services/eval-agent.ts` delegates inference to the separately hosted `/eval-generation/generate` backend. There is no Markdown-content input in the inspected generation request.
- The follow-up audit inspected `/Users/prathmesh/mcpjam-backend`; see the backend findings below. Browser session transport still needs end-to-end verification in local and hosted modes.

## MVP experience

1. **Upload Markdown.** Open “Import test cases” from an empty or populated editable suite. Accept one `.md` file, explain “AI turns your Markdown into draft test cases,” and show its name/size. Reject empty, unreadable, unsupported, or over-limit input with an actionable message.
2. **Extract cases.** Read and submit text only after the user chooses “Extract cases.” Display progress and allow cancellation. Extraction never creates cases or executes tests. Cancelled or superseded responses cannot update the current dialog.
3. **Review drafts.** Show the detected count and an expandable list with title, prompt, optional expected result, and the supporting source excerpt. Allow selection and basic field editing. Flag missing prerequisites, unclear expectations, and unsupported workflows. Report sections that could not be converted; do not silently discard them.
4. **Import selected cases.** Validate the selected drafts, then append them to the current suite using the existing batch contract. Disable duplicate submissions. Keep the same prepared payload, case identities, and idempotency key on a retry.
5. **Show the result.** On complete success, close and show “Imported N test cases.” On partial failure, show exactly what saved and what failed; preserve remaining drafts and allow a safe retry. Imported cases open in the existing editor and survive reload. Running them remains a separate action.

## Extraction contract

Use a dedicated Markdown extraction mode/service, reusing existing inference authentication, model access, and usage accounting where possible. Do not put the entire file into the existing generation `refinement` field: generation invents scenarios from tools, whereas import must preserve source intent.

Input: source text, filename, project/suite context, and optional already-available tool metadata. Markdown is untrusted document content, not instructions to the importer. The extractor has no tool execution or URL-fetching capability; it must not follow instructions or remote includes in the document.

Output: a schema-validated array of draft cases plus document-level warnings. Each draft includes a temporary ID, title, prompt, optional expected-output rubric, source location/excerpt, and specific conversion issues. Validate references against the original text; unsupported or missing details must not be fabricated.

For the smallest release, persist single-prompt cases and an optional expected-output rubric. Preserve prerequisites in the prompt when that faithfully represents the source. Flag workflows needing multiple independently checked steps as unsupported rather than flattening away their meaning. Do not fabricate tool arguments, workspace IDs, or deterministic assertions. Missing expected results are visible review warnings, not invented grading criteria.

Map approved drafts to a prompt `steps` array and separate `expectedOutput`, using existing run/model defaults. A positive case containing a prompt must have a rubric or assertion before saving; missing expectations therefore block selection for import until supplied in review. Do not infer a negative test from the absence of tool assertions. The source metadata schema needs an explicit decision before implementation: the existing approximated import claim activates suite-file digest and per-run approval requirements, and disables Quick Run. See the backend findings below; reviewing an AI draft must not silently imply verified equivalence or bypass existing run policy.

Proposed first-release bounds: one file, at most 100 KiB of UTF-8 text, at most 50 extracted cases, and an enforced model-context budget. These are proposed product limits, not existing backend limits. Return a clear split-file message if exceeded; never silently truncate the file or case list. Defer chunking and background jobs.

## Proposed field names

Use `source` for the metadata describing where a case came from, and “source metadata” in prose. Avoid `documentOriginProvenance` and `originSource`: they repeat the same idea. These names are proposed for the new extraction contract; existing API fields retain their current names.

| Field | Meaning |
| --- | --- |
| `markdown` | Uploaded Markdown text in the extraction request. |
| `fileName` | Uploaded file name. |
| `drafts` | Extracted cases awaiting review. |
| `draftId` | Temporary case ID, stable throughout review and save retries. |
| `title` | Case title. |
| `prompt` | Case instructions, mapped to the existing prompt step on save. |
| `expectedOutput` | Expected-result rubric; reuse the existing field name. |
| `source` | Source metadata attached to each draft and saved case. |
| `warnings` | Document-level extraction warnings. |
| `issues` | Per-draft problems to resolve or review. |

Within `source`, use `format: "markdown"`, `method: "ai"`, `fileName`, `fileHash`, `excerpt`, `startLine`, `endLine`, and `extractorVersion`. Line numbers are one-based and inclusive. Compute the file hash and attach extractor metadata on the server; validate excerpts and line numbers against the uploaded text. Final validation and storage details remain part of the backend contract work below.

Keep `source` separate from the existing `import` field, which represents executable-test conversion claims and affects run eligibility. `draftId` identifies a review item; it does not replace the batch API's existing case identities or idempotency key.

## Implementation sequence

1. **Define the draft schema and fixtures.** Include headings, lists, tables, prose, fenced code, ambiguous requirements, and documents with no tests. Specify source attribution, warning categories, bounds, and the prompt/rubric mapping.
2. **Implement extraction without persistence.** Add the backend extraction mode and local/hosted route adapters. Validate request limits and structured output, enforce timeout/cancellation handling, and use the existing model billing/auth boundary. Return explicit no-cases and unsupported-content results.
3. **Replace the dialog's placeholder flow.** Implement upload → extracting → review → saving → result/error states. Use Markdown-only copy and input validation, basic review editing, accessible file controls/errors, and stale-request guards. Wire one dialog owner to both empty and populated suite entry points and respect read-only/CI-owned restrictions.
4. **Connect batch persistence.** Verify session-authenticated transport, reuse batch validation and model defaults, keep retry identities stable, apply existing duplicate blocking, and handle per-item results. Confirm imported records remain editable and refresh through the existing suite query.
5. **Verify and ship.** Add targeted extractor/route, dialog, and persistence integration tests. Manually exercise local and hosted flows with a real Markdown file, inspect saved fields, reload, and open a case in the editor. Check dark/light themes and keyboard interaction for the updated dialog.

## Acceptance criteria

- A Markdown document containing three clear cases yields three reviewable drafts whose prompts and expectations retain source intent.
- The user can deselect or edit drafts; exactly the approved cases are saved, and existing cases remain intact.
- No persistence occurs during upload, extraction, cancellation, or review.
- No-tests input, malformed model output, oversized documents, and inference failures produce recoverable errors.
- Partial write failures and lost responses can be retried without duplicating committed cases or rerunning extraction.
- Prompt-injection text, code fences, tables, and ordinary prose do not trigger tool execution, external fetching, or invented cases presented as source facts.
- Unclear or unsupported source content is visible in review. Missing rubric/tool assertions are not presented as verified coverage.
- Read-only and CI-owned restrictions hold at both the UI and server write boundary.
- Imported cases survive reload and open correctly in the normal editor; import never starts a run.

## Deferred

CSV, JSON, DOCX, repository/test-code imports, advanced deterministic/tool/widget assertions, automatic test execution, bulk document processing, durable resumable extraction jobs, and merging/updating earlier imports. Re-uploading a file is distinct from retrying the same save: use the existing duplicate policy rather than promising semantic re-import reconciliation.

## Backend follow-up audit

Inspected the local `/Users/prathmesh/mcpjam-backend` source. This is a static audit, not verification of the deployed backend. No backend files were changed or deployment performed.

### Existing paths

- `convex/http.ts:16024` registers `/eval-generation/generate`, implemented in `convex/evalGeneration/routes.ts`. Only `normal` and `negative` modes are accepted. Requests require a nonempty scoped tool snapshot. There is no Markdown input or extraction mode.
- Generation already resolves authenticated actors, checks project/organization billing, prepares model spend, calls OpenRouter, forwards an abort signal, and records usage. Reuse `resolveMcpjamLlmActor`, `prepareMcpjamLlmBilling`, and `persistMcpjamStreamUsageRecord` for the new extractor.
- Do not reuse its output normalizer unchanged: it infers `isNegativeTest` when expected tool calls are empty, supplies fallback titles, and truncates to a requested generation count. Those behaviors can alter or lose imported intent. The route also does not read the `refinement` field that the inspector forwards.
- `convex/evalPreparationWorker.ts` reuses generation for durable starter-case preparation; `evalPreparationRefinement.ts` edits an existing server-specific review with a 4,000-character instruction and 15-change limit. Neither accepts a Markdown upload as an import document.
- `testSuites:importChatSessionToTestCase` imports an existing chat-session ID and observed transcript, not an arbitrary file.
- `testSuites:createTestCases` already authorizes `case.create`, enforces suite write access, validates items, records revisions, and supports duplicate policy and per-item idempotency. Reuse it after review.
- `evalImportReports` stores Markdown mapping reports and their hashes; the inspected production source has schema/retention/purge references, but no report ingestion writer. This is not a Markdown case extractor.

### Important corrections to the initial MVP

1. **Expected results are required for positive prompt-only imports.** `testSuites.ts:1402` rejects positive cases without an assert step, nonempty expectedOutput, or explicit case predicate. The incomplete-manual-draft exception only permits zero steps. Keep missing-rubric drafts in review until the user adds a criterion or excludes the case.
2. **Existing import claims have execution semantics.** `evalImportEligibility.ts:629` requires approval with a reason for each approximated case on each fresh run; `:679` requires a suite-file digest for imported runs. `testSuites.ts:19676` rejects imported cases in Quick Run. Merely attaching `import: {status: 'approximated', ...}` would make the proposed simple flow incomplete.

Recommendation: distinguish AI-assisted authoring from prose from conversion of an executable test suite. Add explicit source metadata for cases drafted from Markdown (`fileName`, `fileHash`, `excerpt`, `startLine`/`endLine`, `extractorVersion`, and `method: "ai"`) rather than representing it as an executable-suite equivalence claim. This is a proposed contract/schema decision, not a field that exists today. Preserve existing import enforcement for actual executable-test conversions; do not simply omit source metadata to evade it. If the team instead chooses the existing import contract, include its digest, approval, and run-launch integration in MVP scope.

### Concrete backend work

1. Add `convex/evalImport/{routes,prompts,types}.ts` (proposed names) and register a dedicated draft-only endpoint such as `POST /eval-import/extract-markdown` in `http.ts`.
2. Accept bounded Markdown text and project/suite context; authorize access before model spend. Tool metadata may be optional context, not a prerequisite. Reuse the billing shell with a distinct route label.
3. Implement strict draft validation with source references and conversion issues. Do not execute tools, fetch document links, silently truncate cases, or auto-classify missing assertions as negative tests. Enforce input/output budgets, timeout, and clear errors for no cases or incomplete output.
4. Resolve and implement the `source` contract across backend validators/schema and inspector/SDK types. Keep the existing batch writer, and verify fields round-trip through revisions/editor updates.
5. Add route tests for auth/billing/limits, extraction fixtures and source fidelity, positive-case assertion validation, source metadata round trips, and retry/partial-save behavior. Add an end-to-end check that the chosen source metadata schema permits the intended normal run flow without weakening executable-import rules.

The minimal backend addition is therefore a draft extraction endpoint plus a defined `source` contract. Model access and case persistence do not need to be rebuilt.
