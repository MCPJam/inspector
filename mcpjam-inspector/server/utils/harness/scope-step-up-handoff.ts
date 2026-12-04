import {
  classifyFinalizedHarnessTurn,
  type HarnessFinalizationEvidence,
} from "../turn-result.js";

type ScopeStepUpBinding = { continuationId: string; toolCallId: string };

/** The managed OAuth operation owns the retry. Never give the same call back
 * to a vendor runtime after the operation has run through the chat engine. */
export function nativeScopeStepUpHandoff(
  binding: ScopeStepUpBinding | undefined,
  evidence: HarnessFinalizationEvidence | undefined,
) {
  if (!binding?.continuationId || !binding.toolCallId ||
    evidence?.suspendedScopeToolCallId !== binding.toolCallId ||
    evidence.pendingApprovalBindings.length > 0 ||
    // Only a matching observed call and successful result prove that another
    // operation already finished. Its transcript stays in the chat.
    evidence.completedToolCallIds.some(id => !evidence.observedToolCallIds.includes(id))) return undefined;
  const result = classifyFinalizedHarnessTurn(evidence, {
    completed: false,
    failed: false,
    cancelled: false,
    backgroundDrainEnded: false,
    pausedForScopeStepUp: true,
  });
  if (result.state !== "awaiting" || result.reason !== "scope-step-up" ||
    !result.resumable || result.dispatch !== "not-started") return undefined;
  return {
    type: "mcpjam-scope-step-up-handoff" as const,
    continuationId: binding.continuationId,
    toolCallId: binding.toolCallId,
  };
}

/** An idle native client has no suspendable turn. Read any real suspended
 * work before deciding, then retire the old client before releasing its lease. */
export async function finalizeManagedScopeStepUp<Snapshot>(input: {
  event: ScopeStepUpBinding;
  suspend?: () => Promise<Snapshot>;
  capture: (state: Snapshot | undefined) => HarnessFinalizationEvidence | undefined;
  commit: (state: Snapshot | undefined, marker: NonNullable<ReturnType<typeof nativeScopeStepUpHandoff>>) => Promise<boolean>;
  destroy: () => Promise<unknown>;
}) {
  const state = await input.suspend?.();
  const marker = nativeScopeStepUpHandoff(input.event, input.capture(state));
  await input.destroy();
  if (!marker || !await input.commit(state, marker)) {
    throw new Error("The native turn could not hand off its pending authorization.");
  }
}
