# Describe: guided test creation MVP

Supersedes the broad authoring/refinement chat flow in ask-mcpjam-evals-design.md.

Ask MCPJam is available only while the Describe editor is mounted. General home,
header and suite-refinement entry points are gated. Manual editing, non-chat suite
generation, saving and running remain available through their existing UI.

The flow is describe → optional single question → proposal → Create → review.
The AI SDK transport and sessions are reused. A Zustand workflow stores the
question budget and validated proposal. Changing the description invalidates the
proposal but does not reset the question budget. Closing the panel preserves it.

The model can read context, ask the one question, or prepare 1–5 proposed cases.
It cannot edit, save, execute connected tools or run suites. The application stops
automatic model continuation after a question or proposal. The server filters the
allowlist; the UI executor also requires the matching mounted Describe target.

Case content is prepared before Create, using the existing SDK step schema. This
avoids a second generation call silently changing the preview. The create button
applies the proposal's exact cases and count. One case fills the current editor;
a batch stages separate drafts using the existing generated-draft store and review
UI. Expected outcomes populate the corresponding field. Save remains explicit.

Create validates target and revision. Repeating the same create action is a no-op;
manual edits or new input invalidate stale proposals. Batch saves use only the
selected batch, preserving unrelated staged drafts. On narrow screens the guide overlays the right edge with a width capped at
the viewport minus 24px; Create closes it and reveals the editor.

No new dependencies. Coverage includes controller transitions, streamed tool
round trips, server filtering, mounted-surface restrictions and batch saving.

### Progressive tool readiness

Describe reads the current case independently from optional suite history. Tool metadata loads per server with four concurrent requests, a 12-second wait limit per attempt, one automatic retry for transient failures, and a short-lived cache scoped to project/environment/server. A failed server does not remove metadata from a successful one. Auth failures expose a user-triggered reconnect; empty catalogs remain distinct from errors.

The composer accepts a description while context loads and queues it for the current session. It submits once when usable metadata arrives; editing cancels the queued copy, and Cancel retains the input. Existing navigation invalidation clears queued work. Partial metadata may be used, but the agent is instructed not to invent contracts for unavailable servers or poll context repeatedly.

Proposals pin the environment and contracts for explicit tool-call steps. Create revalidates those contracts and the case revision. Another server finishing does not invalidate a proposal. Suite history is optional during description; batch creation still requires the suite bridge.
