import type { PendingGenerated } from "@/lib/evals/generated-recovery-api";
import type { EvalAgentScope } from "@/shared/eval-agent-scope";
import { stageAuthoringDraft } from "./authoring-draft-staging";
import {
  evalSuiteKey,
  useEvalGeneration,
  type GeneratedDraft,
  type GenerationState,
} from "./eval-workspace";

type Scope = Pick<EvalAgentScope, "projectId" | "suiteId">;

/** A server draft from a generation, as opposed to an import or Describe. */
function isGeneratedServerDraft(draft: GeneratedDraft) {
  return Boolean(draft.authoring && !draft.authoring.source);
}

function update(
  scope: Scope,
  next: (state: GenerationState) => GenerationState,
) {
  const key = evalSuiteKey(scope);
  useEvalGeneration.setState((s) => ({
    suites: {
      ...s.suites,
      [key]: next(s.suites[key] ?? { status: "ready", drafts: [] }),
    },
  }));
}

/**
 * Make the review list match the suite's waiting generated tests.
 *
 * The server list decides membership: a generated draft it no longer returns
 * was added (here, in another tab, or by a teammate) or dismissed, so it
 * leaves. A draft already in the list keeps its local half (edits, resolved
 * issues), and one mid-save stays until its save settles. Imported drafts and
 * Describe staging are not this list's to touch.
 */
export function hydrateGeneratedDrafts(
  scope: Scope,
  pending: PendingGenerated,
) {
  const waiting = new Map(
    pending.groups.flatMap((group) =>
      group.drafts.map((draft) => [draft.draftId, { draft, group }] as const),
    ),
  );
  update(scope, (state) => {
    const kept = state.drafts.filter(
      (draft) =>
        !isGeneratedServerDraft(draft) ||
        draft.saving ||
        waiting.has(draft.authoring!.draftId),
    );
    const known = new Set(kept.map((draft) => draft.authoring?.draftId));
    const staged = [...waiting.values()]
      .filter(({ draft }) => !known.has(draft.draftId))
      .map(({ draft, group }) =>
        stageAuthoringDraft(scope.suiteId!, draft, group.jobId),
      );
    const tools = new Map(
      pending.groups
        .flatMap((group) => group.availableTools)
        .map((tool) => [`${tool.serverId ?? ""}:${tool.name}`, tool]),
    );
    return {
      ...state,
      drafts: [...kept, ...staged],
      availableTools: [...tools.values()],
      suiteServers: [
        ...new Set(pending.groups.flatMap((group) => group.suiteServers)),
      ],
      authoringSource: "generation",
      // The job follower owns running -> ready. A generation this tab just
      // started is not in the server list yet, so "nothing running" here
      // must never end it.
      status: pending.running ? "running" : state.status,
    };
  });
}

/** Take dismissed drafts out of the list without waiting for the server. */
export function dropGeneratedDrafts(scope: Scope, draftIds: string[]) {
  const dropped = new Set(draftIds);
  update(scope, (state) => ({
    ...state,
    drafts: state.drafts.filter(
      (draft) => !draft.authoring || !dropped.has(draft.authoring.draftId),
    ),
  }));
}
