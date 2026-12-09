# Ask MCPJam for eval authoring

Status: design proposal, September 7, 2026. The companion HTML is an interactive simulation, not a production implementation. Example responses, tools, and case data are scripted.

## Product decision

Describe, Generate, and Refine all use the existing Ask MCPJam agent. Eval pages own the editable cases; the global agent panel owns conversation, streaming, composer, tool execution, and session history. There is one mounted chat surface. “Describe a case” is an entry action, never a second chat panel.

## Layout and behavior

- Keep the global Ask MCPJam trigger, keyboard shortcut, New chat, Close, resizing, shared composer, transcript rendering, stop control, tool approvals, and errors.
- Wide layouts (1024px and above): keep the current default 420px right panel, minimum 360px and current 50vw width cap. The editor takes the remaining width and scrolls independently.
- Responsive update requested during implementation: below 1024px, dock the shared chat beneath the editor as a resizable split. Both remain visible, editable, and independently scrollable. No Sheet, scrim, modal behavior, or focus trap. Above that breakpoint, keep the resizable right panel. The same mounted chat instance and composer survive breakpoint changes.
- Add a compact context strip beneath the panel header: `Case · <title>` or `Suite · <name>`, with suite and draft state. The mockup also shows a small Ask MCPJam label for recognition; any shared header change applies to all uses of the panel.
- On Describe, navigate to the draft editor, open the existing panel, and focus its composer. Provide contextual starter prompts when the current conversation is empty. Do not send a message just because the panel opened.
- On Generate, keep the suite list as the main workspace. Open the same panel with suite context and a generation intent. A deliberately submitted generation action enters that same transcript exactly once. Apply the existing agent approval behavior.
- The header button toggles the same panel and active session. Opening Describe or Generate must not silently discard an existing conversation or start a second session. Add a visible context-change event when a conversation changes scope.
- Close / reopen preserves transcript, typed composer text, and running work. New chat resets conversation only; it does not reset the case draft. Navigation within the project preserves the active conversation and its eval scope; navigating to an unrelated surface does not broaden capabilities or change the target. Retain project isolation on project changes.
- After a successful agent edit, the workspace updates and the transcript identifies changed fields. Offer View changes and Undo. Highlight the latest changed fields with a subtle role-token tint and edge, supplemented by text.
- Edits to an existing case stay in its working draft until Save case. Proposed generation stages new cases for review before Add cases. This staging behavior is a deliberate change from today's generation, which adds cases directly to the suite.
- On narrow screens the editor remains interactive above chat. Users can resize or close the bottom panel for more editing space; Ask MCPJam resumes the conversation. Saving does not close the chat.

## Keeping the conversation focused on evals

Follow-up design decision: the shared chat needs an enforced, persistent task scope. Prompt instructions alone cannot ensure that it stays in Evaluate. This is proposed behavior, not an existing restriction.

Show `Evals · <suite> · <case or selection>` in the context strip. Describe and Generate establish this scope before submitting anything. The header trigger only opens or closes the same conversation; it cannot reset scope or restore all app tools. New chat in this workflow inherits the eval scope. A user-controlled Switch to general chat action explicitly leaves it. Merely viewing Playground, receiving a tool result, or restoring a session does not widen the scope.

Persist a validated task scope with the session: kind, project ID, suite ID, explicit case/draft IDs, capability profile, and policy version. Each turn pins that scope and its draft revisions. An explicit case selection within the scoped suite can change the next turn's target. Switching suites requires an explicit user action and a visible scope change. A scope change during a running turn cancels or invalidates outstanding mutations; it must never grant a previously queued call wider permissions. Resumed eval sessions with missing/invalid scope must request scope selection rather than default to general tools.

Enforce the scope in three places:

1. **Tool exposure.** Build a per-session allowlist before the request. Expose eval reads, connected-tool metadata, case drafting/generation/refinement, and appropriate eval save/run/result actions. Omit generic navigation, open-Playground/run-tool fallbacks, server management, settings, and unrelated surface actions. Keep global registration intact for other conversations; filter each conversation's snapshot rather than unregistering global tools.
2. **Execution.** Check the same scope in the browser tool executor and server execution paths, including approval-resume and retry paths. Validate both capability and arguments: a permitted eval tool still cannot mutate another suite or a case outside the selected targets. Validate membership and permissions server-side where data is authoritative. Apply scope to server/platform tools as well as browser `ui_*` tools. Unknown capabilities default to unavailable. Approval is a separate requirement and cannot authorize an out-of-scope tool.
3. **Navigation.** Allowed eval actions must return data or update the editor without navigating. A run can start in the background and return a result card. User-clicked View case / View run links navigate within the allowed project and suite. Use explicit action adapters for tools whose current implementation auto-navigates; the current `mayNavigate` annotation is handoff metadata, not a sufficient policy boundary.

Use an eval-specific system instruction to guide conversation: clarify intended behavior, discover relevant capabilities, draft attributable cases, interpret results, and refine the current selection. It complements the enforced tool boundary. Connected metadata, docs, and case/run evidence can be read without opening their UI surfaces. Preserve prerequisite discovery without granting arbitrary execution of the connected server's tools during authoring; live eval execution follows the existing run action and approval behavior.

For an unrelated user request, explain that it requires leaving eval scope and offer Switch to general chat. Do not navigate automatically or repeatedly ask permission for ordinary eval edits. The same panel and transcript can remain visible through an explicit switch; capability changes are recorded at a turn boundary.

```mermaid
flowchart LR
  E[Describe / Generate] --> S[Session scoped to evals]
  H[Header Ask MCPJam] --> S
  S --> F[Offer allowed eval capabilities]
  F --> A[Agent selects a tool]
  A --> G[Validate scope, target and revision]
  G --> W[Update eval workspace in place]
  G --> B[Reject out-of-scope call]
  W --> V[User clicks View case or run]
```

Additional acceptance checks: generic navigation and open-Playground tools are absent; an injected/stale out-of-scope call is rejected by the executor; alternate server/platform tools cannot bypass the scope; cross-suite IDs are rejected; close/reopen/reload/New chat do not widen scope; approval-resume revalidates scope; running evals do not auto-navigate; explicit user switching is the only path to broader capabilities. Model evaluations should separately check conversational relevance and handling of unrelated requests—the enforced boundary guarantees permitted actions, not every word the model produces.

## User flow

```mermaid
flowchart LR
  D[Describe a case] --> C[Open Ask MCPJam with case context]
  G[Generate cases] --> S[Open Ask MCPJam with suite context]
  H[Header Ask MCPJam / shortcut] --> R[Resume active conversation]
  C --> A[Shared agent session]
  S --> A
  R --> A
  A --> T[Inspect tools and apply structured draft changes]
  T --> V[Review in editor or case list]
  V --> F[Ask for a refinement]
  F --> A
  V --> K[Save case / add selected drafts]
  K --> U[Run when ready]
```

## Interaction examples

| Entry | Initial workspace | Chat behavior | Result |
| --- | --- | --- | --- |
| Describe | Blank editable case | Ask what behavior to verify; discover actual tool capabilities | Prompt, steps, and checks appear in the draft |
| Generate | Suite case list | Read existing coverage, discover tools, generate from the user's requested scope | New staged drafts appear in the list |
| Refine a case | Selected case draft | Interpret changes against current draft, including manual edits | Targeted field changes with summary and Undo |
| Refine a batch | Selected generated drafts | Show selected cases in context; apply only to that set | Updated selected drafts, with additions clearly distinguished |
| Explain or debug | Selected case and available run evidence | Read results and explain failures; change a case only when requested | Evidence-backed explanation or explicit draft changes |

Generated scenarios should use discovery-backed live workspace data. Do not invent ticket IDs, names, or fixture prerequisites. The prototype's support scenarios are illustrative, not verified against a connected server.

## Reuse and required work

Verified in the current checkout:

- `mcpjam-inspector/client/src/components/mcpjam-agent/AgentSidePanel.tsx` already implements shared panel (now a nonmodal bottom dock on narrow screens).
- `AgentSidePanelMount.tsx` mounts at app scope, above route navigation, and wires the shortcut.
- `McpjamAgentThread.tsx` and `McpjamAgentComposer.tsx` provide the actual agent transcript, composer, stop, and approval UI.
- `client/src/stores/agent-panel/agent-panel-store.ts` owns panel visibility, width and project-bound session selection.
- `evaluate/case-workspace/describe-case-workspace.tsx` implements separate local messages and a fixed assistant response, calling `onDescribe` with input text.
- `evaluate/suite-case-generation-workspace.tsx` implements its own refinement transcript around generation.
- `client/src/lib/webmcp/groups/evals.ts` already exposes `ui_edit_eval_case_draft` for prompt, tool assertion, and no-tool edits; it targets whichever case is currently open. `ui_generate_eval_tests` takes a suite but has no refinement or selected-case arguments.

Proposed implementation:

1. Remove both local chat implementations. Keep their editor and case-list responsibilities.
2. Add an idempotent shared panel entry API such as `openForEval({ context, intent })`, distinct from the header's toggle. It reuses the current project session, attaches visible context, and focuses the composer. Prompt submission stays a separate action.
3. Make context typed and explicit: project ID, suite ID, stable case/draft ID or selected case IDs, draft revision, intent, and relevant run IDs. Include a snapshot at turn submission. Empty selections must not imply every case.
4. Expand draft tool inputs to support validated structured patches: title, prompts, ordered steps, assertions, and expected outcomes. Include explicit target and expected revision. Add snapshots or inverse patches for Undo; do not build Undo by asking the model to reverse its prior prose.
5. Extend generation to accept instructions, coverage constraints, and explicit selected targets. Distinguish adding new coverage from editing existing drafts. Add draft staging and explicit commit actions for generated cases; do not label current auto-persisted generation as unsaved drafts.
6. Return structured tool results with the actual target, applied fields, new revision, and undo identifier. Render success only from successful results, using the shared chat tool UI. Preserve the existing policy for generation, run, and destructive actions.
7. Keep a single mounted nonmodal panel through close/reopen and breakpoint changes. Preserve composer text and the module-owned agent session.

```mermaid
sequenceDiagram
  participant U as User
  participant W as Eval workspace
  participant C as Shared Ask MCPJam
  participant A as Agent and tools
  U->>W: Describe / Generate / select a case
  W->>C: Open with visible case or suite context
  U->>C: Describe behavior or request refinement
  C->>A: Prompt + target IDs + draft revision
  A->>A: Inspect tools and existing coverage
  A->>W: Validated patch(target, expected revision)
  alt Target and revision still match
    W-->>A: Applied changes + new revision + undo ID
    A-->>C: Change summary and View / Undo
    W-->>U: Updated editable draft
  else User edited or navigated during execution
    W-->>A: Stale target / revision conflict
    A-->>C: Re-read current context and reconcile
  end
  U->>W: Save case / add reviewed drafts
```

## Failure and continuity rules

- Freeze the target per submitted turn. If the user navigates away during a tool call, do not retarget the pending mutation to the newly open case.
- Reject stale revisions rather than overwrite manual edits; re-read before preparing another patch. Undo likewise must not erase newer manual edits.
- Closing the panel hides it; it does not stop a generation job. Stop remains a separate chat action. Report completed partial work accurately.
- Tool failures show the existing agent error UI, preserve draft and input, and permit retry. Do not append success text unconditionally.
- During project/model loading, show the existing loading state and prevent duplicate submission. Retain typed input.
- Retry or reopening must not duplicate generated cases or a seeded first message. Use stable submission / job identities.
- In read-only contexts, explain and propose edits without exposing an enabled commit action. Use current app permissions and capability availability.

## Acceptance checks for implementation

1. Describe and Generate each open exactly one shared agent panel; there is no nested local transcript at any breakpoint.
2. Close via header, close control, or Escape; reopen via header or shortcut. Session, composer text, draft, and in-flight work survive.
3. A real agent tool edits the draft and a following turn reads the new values. Manual edits are included too.
4. Switching cases or editing during streaming cannot redirect or clobber pending changes. Cross-project context remains isolated.
5. Generate and refine selected drafts use explicit targets; repeated submission/retry cannot duplicate cases.
6. Change summaries reflect actual successful fields. Undo preserves later edits or reports a conflict.
7. Save, staged generation commit, tool error, approval, stop, and quota errors follow the shared app behavior.
8. Check desktop, 674px, and phone widths in light/dark themes, keyboard focus and independent scrolling.

## Prototype boundaries

The HTML demonstrates Describe, Generate, and Iterate scenarios; opening/closing the same chat; draft updates; Undo; Save; simulated generation; manual field editing; a narrow preview; and light/dark role tokens. Scenario buttons and preview controls are design-review controls, not proposed product modes. Free text triggers a scripted example, not a real model. Production agent execution, full step editing, multi-case selection, resize dragging, job persistence, and conflict handling are specified here but not implemented in the standalone mockup.


## Implementation notes

The app now uses one mounted agent panel, docking below 1024px. Describe opens a scoped eval session; generation entry points open that same scoped chat. Structured draft edit/undo tools validate revisions against the editor. Generation stages editable drafts locally for review and explicit saving, retaining them across navigation and reload; a reload interrupts an outstanding generation request and reports that state. Scoped suite runs keep the editor in place and return run IDs. The model does not receive general navigation, platform, or web tools in eval scope, and the UI executor rechecks scope on execution and approval resume.

Entering eval authoring from a general conversation creates an eval session (preserving the prior general conversation). Within eval authoring, Describe/Generate/header reuse the eval session. New chat inherits scope; General chat is an explicit switch and invalidates outstanding eval edits. An editor change summary and Undo appear after real tool success. Generated drafts use the existing step editor. Conversation transcripts retain the existing server history flow; eval scope and unsaved generated drafts are local to this browser, and missing eval scope fails closed.
