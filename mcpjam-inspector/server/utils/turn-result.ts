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
  completed: boolean;
  failed: boolean;
  cancelled: boolean;
  backgroundDrainEnded: boolean;
  pausedForScopeStepUp: boolean;
  scopeStepUpResumable: boolean;
  scopeStepUpDispatch: TurnDispatchState;
  suspendedScopeToolCallId?: string;
  pendingApprovals: Array<{ approvalId: string; toolCallId?: string }>;
  pendingApprovalIds: string[];
  pendingToolResultCount: number;
  observedToolCallIds: string[];
  completedToolCallIds: string[];
  sdkHasUnfinishedTurn: boolean;
  localStateCommitted: boolean;
}): TurnResult {
  const completedIds = new Set(input.completedToolCallIds);
  const approvalCallIds = new Set(
    input.pendingApprovals.flatMap((approval) =>
      approval.toolCallId ? [approval.toolCallId] : [],
    ),
  );
  const unresolvedAction = input.observedToolCallIds.some(
    (toolCallId) =>
      !completedIds.has(toolCallId) &&
      !approvalCallIds.has(toolCallId) &&
      toolCallId !== input.suspendedScopeToolCallId,
  );
  const approvalSnapshotMatches =
    input.pendingApprovalIds.length > 0 &&
    input.pendingApprovalIds.every((approvalId) =>
      input.pendingApprovals.some((approval) => approval.approvalId === approvalId),
    );
  const scopeStepUpHasOtherPendingWork =
    unresolvedAction ||
    input.pendingToolResultCount > 0 ||
    input.pendingApprovals.length > 0;
  const awaiting = input.pausedForScopeStepUp && input.suspendedScopeToolCallId
    ? {
        reason: "scope-step-up" as const,
        resumable:
          input.scopeStepUpResumable &&
          input.localStateCommitted &&
          !scopeStepUpHasOtherPendingWork,
        dispatch: scopeStepUpHasOtherPendingWork
          ? ("unknown" as const)
          : input.scopeStepUpDispatch,
      }
    : input.pendingToolResultCount > 0
      ? {
          reason: "tool-result" as const,
          resumable: false,
          dispatch: "unknown" as const,
        }
      : input.pendingApprovals.length > 0
        ? {
            reason: "approval" as const,
            resumable:
              input.localStateCommitted &&
              approvalSnapshotMatches &&
              !unresolvedAction,
            dispatch: unresolvedAction
              ? ("unknown" as const)
              : completedIds.size > 0
                ? ("confirmed" as const)
                : ("not-started" as const),
          }
        : input.sdkHasUnfinishedTurn || unresolvedAction
          ? {
              reason: "suspended" as const,
              resumable: false,
              dispatch: "unknown" as const,
            }
          : undefined;
  const dispatch = awaiting
    ? awaiting.dispatch
    : unresolvedAction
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

export function classifyStreamTurnResult(input: {
  completed: boolean;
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
        resumable: !unresolvedAction,
        dispatch: unresolvedAction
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
    failed: !input.completed && !input.cancelled && !awaiting,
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
  const state = result?.state === "awaiting"
    ? `awaiting ${result.reason}`
    : result?.state ?? "missing result";
  throw new Error(`${surface} turn is ${state}; refusing to start another prompt.`);
}
