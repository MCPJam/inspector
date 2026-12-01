export type TurnDispatchState = "not-started" | "confirmed" | "unknown";

export type TurnAwaitingReason =
  | "approval"
  | "tool-result"
  | "suspended"
  | "scope-step-up";

export type TurnResult =
  | { state: "finished"; dispatch: TurnDispatchState }
  | {
      state: "awaiting";
      reason: TurnAwaitingReason;
      resumable: boolean;
      dispatch: TurnDispatchState;
    }
  | { state: "failed"; dispatch: TurnDispatchState }
  | { state: "cancelled"; dispatch: TurnDispatchState };

export type TurnApprovalBinding = { approvalId: string; toolCallId: string };

export type HarnessFinalizationEvidence = {
  pendingApprovals: Array<{ approvalId: string; toolCallId?: string }>;
  pendingApprovalBindings: TurnApprovalBinding[];
  pendingToolResultCount: number;
  observedToolCallIds: string[];
  unboundApprovedAction?: boolean;
  completedToolCallIds: string[];
  settledToolCallIds: string[];
  notDispatchedToolCallIds: string[];
  suspendedScopeToolCallId?: string;
  scopeStepUpContinuationPersisted: boolean;
  scopeStepUpDispatch: TurnDispatchState;
  sdkHasUnfinishedTurn: boolean;
  localStateCommitted: boolean;
};

export function harnessTurnHasUncommittedAction(
  evidence: HarnessFinalizationEvidence | undefined,
  observedToolCallIds: readonly string[] = [],
): boolean {
  if (evidence?.unboundApprovedAction || evidence?.pendingToolResultCount) return true;
  const notDispatched = new Set(evidence?.notDispatchedToolCallIds ?? []);
  const pendingApprovalCalls = new Set(
    [
      ...(evidence?.pendingApprovals.flatMap((approval) =>
        approval.toolCallId ? [approval.toolCallId] : [],
      ) ?? []),
      ...(evidence?.pendingApprovalBindings.map(({ toolCallId }) => toolCallId) ?? []),
    ],
  );
  const settledOrCompleted = new Set([
    ...(evidence?.settledToolCallIds ?? []),
    ...(evidence?.completedToolCallIds ?? []),
  ]);
  const actionIds = new Set([
    ...observedToolCallIds,
    ...(evidence?.observedToolCallIds ?? []),
    ...(evidence?.settledToolCallIds ?? []),
    ...(evidence?.completedToolCallIds ?? []),
  ]);
  return [...actionIds].some(
    (toolCallId) =>
      !notDispatched.has(toolCallId) &&
      (!pendingApprovalCalls.has(toolCallId) ||
        settledOrCompleted.has(toolCallId)),
  );
}

export class HarnessTurnEvidenceCollector {
  private pendingApprovalBindings: TurnApprovalBinding[] = [];
  private completedToolCallIds = new Set<string>();
  private settledToolCallIds = new Set<string>();
  private notDispatchedToolCallIds = new Set<string>();
  private scopeStepUpAuthorityPersisted = false;
  private snapshot?: {
    pendingToolApprovals?: readonly { approvalId: string; toolCallId?: string }[];
    pendingToolResults?: readonly unknown[];
  };

  recordApprovalBinding(binding: TurnApprovalBinding) {
    this.pendingApprovalBindings.push(binding);
  }

  recordSuccessfulToolCall(toolCallId: string) {
    this.notDispatchedToolCallIds.delete(toolCallId);
    this.completedToolCallIds.add(toolCallId);
  }

  recordNotDispatchedToolCall(toolCallId: string) {
    this.notDispatchedToolCallIds.add(toolCallId);
  }

  recordToolExecution(toolCallId: string, policyBlock: boolean, isError: boolean): boolean {
    this.settledToolCallIds.add(toolCallId);
    if (policyBlock) this.recordNotDispatchedToolCall(toolCallId);
    else this.notDispatchedToolCallIds.delete(toolCallId);
    if (policyBlock || isError) return false;
    this.recordSuccessfulToolCall(toolCallId);
    return true;
  }

  markScopeStepUpAuthorityPersisted() {
    this.scopeStepUpAuthorityPersisted = true;
  }

  capture(
    snapshot: HarnessFinalizationEvidenceCapture["snapshot"],
    input: Omit<HarnessFinalizationEvidenceCapture, "snapshot" | "pendingApprovalBindings" | "completedToolCallIds" | "settledToolCallIds" | "notDispatchedToolCallIds" | "scopeStepUpContinuationPersisted">,
  ): HarnessFinalizationEvidence {
    if (snapshot) this.snapshot = snapshot;
    const pendingApprovals = (this.snapshot?.pendingToolApprovals ?? []).map(
      ({ approvalId, toolCallId }) => ({ approvalId, toolCallId }),
    );
    const completedToolCallIds = [...this.completedToolCallIds];
    return {
      pendingApprovals,
      pendingApprovalBindings: [...this.pendingApprovalBindings],
      pendingToolResultCount: this.snapshot?.pendingToolResults?.length ?? 0,
      observedToolCallIds: [...input.observedToolCallIds],
      ...(input.unboundApprovedAction ? { unboundApprovedAction: true } : {}),
      completedToolCallIds,
      settledToolCallIds: [...this.settledToolCallIds],
      notDispatchedToolCallIds: [...this.notDispatchedToolCallIds],
      ...(input.suspendedScopeToolCallId
        ? { suspendedScopeToolCallId: input.suspendedScopeToolCallId }
        : {}),
      scopeStepUpContinuationPersisted: this.scopeStepUpAuthorityPersisted,
      scopeStepUpDispatch: input.suspendedScopeToolCallId
        ? completedToolCallIds.includes(input.suspendedScopeToolCallId)
          ? "confirmed"
          : input.pendingScopeChallenge
            ? "not-started"
            : "unknown"
        : "not-started",
      sdkHasUnfinishedTurn:
        input.sdkHasUnfinishedTurn ||
        Boolean(
          this.snapshot?.pendingToolApprovals?.length ||
            this.snapshot?.pendingToolResults?.length,
        ),
      localStateCommitted: input.localStateCommitted,
    };
  }
}

type HarnessFinalizationEvidenceCapture = {
  snapshot?: {
    pendingToolApprovals?: readonly { approvalId: string; toolCallId?: string }[];
    pendingToolResults?: readonly unknown[];
  };
  observedToolCallIds: readonly string[];
  unboundApprovedAction?: boolean;
  suspendedScopeToolCallId?: string;
  pendingScopeChallenge: boolean;
  sdkHasUnfinishedTurn: boolean;
  localStateCommitted: boolean;
  pendingApprovalBindings: readonly TurnApprovalBinding[];
  completedToolCallIds: readonly string[];
  settledToolCallIds: readonly string[];
  notDispatchedToolCallIds: readonly string[];
  scopeStepUpContinuationPersisted: boolean;
};

export function buildTurnResult(input: {
  completed: boolean;
  failed: boolean;
  cancelled: boolean;
  backgroundDrainEnded: boolean;
  dispatch: TurnDispatchState;
  awaiting?: {
    reason: TurnAwaitingReason;
    resumable: boolean;
    dispatch?: TurnDispatchState;
  };
}): TurnResult {
  if (input.failed) return { state: "failed", dispatch: input.dispatch };
  if (input.cancelled && !input.backgroundDrainEnded) {
    return { state: "cancelled", dispatch: input.dispatch };
  }
  if (input.awaiting) {
    const dispatch = input.awaiting.dispatch ?? input.dispatch;
    return {
      state: "awaiting",
      reason: input.awaiting.reason,
      resumable: input.awaiting.resumable && dispatch !== "unknown",
      dispatch,
    };
  }
  if (input.completed || input.backgroundDrainEnded) {
    return { state: "finished", dispatch: input.dispatch };
  }
  return { state: "failed", dispatch: input.dispatch };
}

export function classifyHarnessTurnResult(input: {
  evidence?: HarnessFinalizationEvidence;
  completed: boolean;
  failed: boolean;
  cancelled: boolean;
  backgroundDrainEnded: boolean;
  pausedForScopeStepUp: boolean;
  scopeStepUpResumable: boolean;
}): TurnResult {
  if (!input.evidence) {
    return { state: "failed", dispatch: "unknown" };
  }
  const evidence = input.evidence;
  const completedIds = new Set(evidence.completedToolCallIds);
  const settledIds = new Set(evidence.settledToolCallIds);
  const notDispatchedIds = new Set(evidence.notDispatchedToolCallIds);
  const approvalCallIds = new Set(
    evidence.pendingApprovals.flatMap((approval) =>
      approval.toolCallId ? [approval.toolCallId] : [],
    ),
  );
  const unresolvedAction = evidence.unboundApprovedAction === true || evidence.observedToolCallIds.some(
    (toolCallId) =>
      !completedIds.has(toolCallId) &&
      !settledIds.has(toolCallId) &&
      !notDispatchedIds.has(toolCallId) &&
      !approvalCallIds.has(toolCallId) &&
      toolCallId !== evidence.suspendedScopeToolCallId,
  );
  const uncertainAction = evidence.settledToolCallIds.some(
    (toolCallId) =>
      !completedIds.has(toolCallId) && !notDispatchedIds.has(toolCallId),
  );
  const unconfirmedAction = unresolvedAction || uncertainAction;
  const approvalBindings = evidence.pendingApprovalBindings.map(({ approvalId, toolCallId }) =>
    JSON.stringify([approvalId, toolCallId]),
  );
  const pendingApprovalBindings = evidence.pendingApprovals.map(({ approvalId, toolCallId }) =>
    JSON.stringify([approvalId, toolCallId ?? null]),
  );
  const approvalSnapshotMatches =
    approvalBindings.length > 0 &&
    approvalBindings.length === pendingApprovalBindings.length &&
    new Set(approvalBindings).size === approvalBindings.length &&
    new Set(pendingApprovalBindings).size === pendingApprovalBindings.length &&
    approvalBindings.every((binding) => pendingApprovalBindings.includes(binding));
  const scopeStepUpHasOtherPendingWork =
    unconfirmedAction ||
    evidence.pendingToolResultCount > 0 ||
    evidence.pendingApprovals.length > 0;
  const awaiting = input.pausedForScopeStepUp && evidence.suspendedScopeToolCallId
    ? {
        reason: "scope-step-up" as const,
        resumable:
          input.scopeStepUpResumable &&
          evidence.scopeStepUpContinuationPersisted &&
          evidence.scopeStepUpDispatch === "not-started" &&
          !scopeStepUpHasOtherPendingWork,
        dispatch: scopeStepUpHasOtherPendingWork
          ? ("unknown" as const)
          : evidence.scopeStepUpDispatch,
      }
    : evidence.pendingToolResultCount > 0
      ? {
          reason: "tool-result" as const,
          resumable: false,
          dispatch: "unknown" as const,
        }
      : evidence.pendingApprovals.length > 0
        ? {
            reason: "approval" as const,
            resumable:
              evidence.localStateCommitted &&
              approvalSnapshotMatches &&
              !unconfirmedAction,
            dispatch: unconfirmedAction
              ? ("unknown" as const)
              : completedIds.size > 0
                ? ("confirmed" as const)
                : ("not-started" as const),
          }
        : evidence.sdkHasUnfinishedTurn || unresolvedAction
          ? {
              reason: "suspended" as const,
              resumable: false,
              dispatch: "unknown" as const,
            }
          : undefined;
  const dispatch = awaiting
    ? awaiting.dispatch
    : unconfirmedAction
      ? "unknown"
      : completedIds.size > 0
        ? "confirmed"
        : "not-started";
  return buildTurnResult({
    completed: input.completed,
    failed: input.failed,
    cancelled: input.cancelled,
    backgroundDrainEnded: input.backgroundDrainEnded,
    dispatch,
    ...(awaiting ? { awaiting } : {}),
  });
}

export function classifyFinalizedHarnessTurn(
  evidence: HarnessFinalizationEvidence | undefined,
  state: {
    completed: boolean;
    failed: boolean;
    cancelled: boolean;
    backgroundDrainEnded: boolean;
    pausedForScopeStepUp: boolean;
  },
): TurnResult {
  return classifyHarnessTurnResult({
    evidence,
    ...state,
    scopeStepUpResumable: state.pausedForScopeStepUp,
  });
}

export function classifyStreamTurnResult(input: {
  completed: boolean;
  failed?: boolean;
  cancelled: boolean;
  awaitingApproval: boolean;
  awaitingScopeStepUp: boolean;
  scopeStepUpResumable: boolean;
  scopeStepUpDispatch: TurnDispatchState;
  unresolvedToolCalls: boolean;
  hasToolResult: boolean;
}): TurnResult {
  const unresolvedAction = input.unresolvedToolCalls;
  const awaiting = input.awaitingApproval
    ? {
        reason: "approval" as const,
        resumable: !unresolvedAction && !input.awaitingScopeStepUp,
        dispatch: unresolvedAction || input.awaitingScopeStepUp
          ? ("unknown" as const)
          : input.hasToolResult
            ? ("confirmed" as const)
            : ("not-started" as const),
      }
      : input.awaitingScopeStepUp
        ? {
            reason: "scope-step-up" as const,
            resumable: input.scopeStepUpResumable && !unresolvedAction,
            dispatch: unresolvedAction
              ? ("unknown" as const)
              : input.scopeStepUpDispatch,
        }
      : unresolvedAction
        ? {
            reason: "tool-result" as const,
            resumable: false,
            dispatch: "unknown" as const,
          }
        : undefined;
  const dispatch = awaiting
    ? awaiting.dispatch
    : unresolvedAction
      ? "unknown"
      : input.hasToolResult
        ? "confirmed"
      : "not-started";
  return buildTurnResult({
    completed: input.completed,
    failed: input.failed === true || (!input.completed && !input.cancelled && !awaiting),
    cancelled: input.cancelled,
    backgroundDrainEnded: false,
    dispatch,
    ...(awaiting ? { awaiting } : {}),
  });
}

export function assertTurnFinished(
  result: TurnResult | undefined,
  surface: string,
): asserts result is Extract<TurnResult, { state: "finished" }> {
  if (result?.state === "finished") return;
  throw new Error(`${surface} ${describeTurnResult(result)}; refusing to start another prompt.`);
}

export function describeTurnResult(result: TurnResult | undefined): string {
  if (!result) return "turn result is missing";
  if (result.state === "awaiting") {
    return `turn is awaiting ${result.reason} (${result.resumable ? "resumable" : "not resumable"}; dispatch ${result.dispatch})`;
  }
  return `turn is ${result.state} (dispatch ${result.dispatch})`;
}

export function hasUnfinishedHarnessContinuation(state: unknown): boolean {
  if (state === null || state === undefined) return false;
  if (typeof state !== "object" || Array.isArray(state)) return true;
  const candidate = state as { type?: unknown; continueFrom?: unknown };
  if (candidate.type === "continue-turn") return true;
  if (candidate.type === "resume-session") {
    return hasUnfinishedHarnessContinuation(candidate.continueFrom);
  }
  return true;
}

export function assertHarnessPromptAllowed(
  state: { awaitingApproval?: boolean; resumeState?: unknown } | null | undefined,
  isApprovalResume: boolean,
): void {
  if (state && !state.awaitingApproval && hasUnfinishedHarnessContinuation(state.resumeState)) {
    throw new Error(
      "This conversation has an unfinished turn whose execution outcome may be unknown. It cannot be resumed safely; start a new chat.",
    );
  }
  if (state?.awaitingApproval && !isApprovalResume) {
    throw new Error(
      "This turn is paused for approval. Answer its matching approval before sending another message, or start a new chat.",
    );
  }
}
