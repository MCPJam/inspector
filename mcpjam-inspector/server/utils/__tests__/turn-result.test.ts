import { describe, expect, it } from "vitest";
import {
  assertHarnessPromptAllowed,
  assertTurnFinished,
  buildTurnResult,
  classifyHarnessTurnResult,
  classifyStreamTurnResult,
  harnessTurnHasUncommittedAction,
  HarnessTurnEvidenceCollector,
  hasUnfinishedHarnessContinuation,
} from "../turn-result";

describe("buildTurnResult", () => {
  const terminal = {
    completed: false,
    failed: false,
    cancelled: false,
    backgroundDrainEnded: false,
    dispatch: "not-started" as const,
  };

  it("preserves the four terminal states and pending approval", () => {
    expect(buildTurnResult({ ...terminal, completed: true })).toEqual({
      state: "finished",
      dispatch: "not-started",
    });
    expect(buildTurnResult({ ...terminal, failed: true })).toEqual({
      state: "failed",
      dispatch: "not-started",
    });
    expect(buildTurnResult({ ...terminal, cancelled: true })).toEqual({
      state: "cancelled",
      dispatch: "not-started",
    });
    expect(
      buildTurnResult({
        ...terminal,
        awaiting: {
          reason: "approval",
          resumable: true,
        },
      }),
    ).toEqual({
      state: "awaiting",
      reason: "approval",
      resumable: true,
      dispatch: "not-started",
    });
  });

  it("fails closed when dispatch may have happened", () => {
    expect(
      buildTurnResult({
        ...terminal,
        awaiting: {
          reason: "tool-result",
          resumable: true,
          dispatch: "unknown",
        },
      }),
    ).toEqual({
      state: "awaiting",
      reason: "tool-result",
      resumable: false,
      dispatch: "unknown",
    });
  });

  it("preserves scope step-up as a separately resumable pause", () => {
    expect(
      buildTurnResult({
        ...terminal,
        awaiting: {
          reason: "scope-step-up",
          resumable: true,
          dispatch: "not-started",
        },
      }),
    ).toEqual({
      state: "awaiting",
      reason: "scope-step-up",
      resumable: true,
      dispatch: "not-started",
    });
  });

  it("keeps approval resumable unless another unresolved action makes dispatch uncertain", () => {
    const base = {
      completed: false,
      cancelled: false,
      awaitingApproval: true,
      awaitingScopeStepUp: false,
      scopeStepUpResumable: false,
      scopeStepUpDispatch: "not-started" as const,
      hasToolResult: false,
    };

    expect(
      classifyStreamTurnResult({ ...base, unresolvedToolCalls: false }),
    ).toEqual({
      state: "awaiting",
      reason: "approval",
      resumable: true,
      dispatch: "not-started",
    });
    expect(
      classifyStreamTurnResult({ ...base, unresolvedToolCalls: true }),
    ).toEqual({
      state: "awaiting",
      reason: "approval",
      resumable: false,
      dispatch: "unknown",
    });
    expect(
      classifyStreamTurnResult({
        ...base,
        awaitingScopeStepUp: true,
        unresolvedToolCalls: false,
      }),
    ).toMatchObject({ state: "awaiting", reason: "approval", resumable: false, dispatch: "unknown" });
  });

  it("keeps a delivered answer finished when Stop ends its background drain", () => {
    expect(
      buildTurnResult({
        ...terminal,
        cancelled: true,
        backgroundDrainEnded: true,
      }),
    ).toEqual({ state: "finished", dispatch: "not-started" });
  });

  it("preserves unknown dispatch when a tool returned an execution error", () => {
    expect(classifyStreamTurnResult({
      completed: true,
      cancelled: false,
      awaitingApproval: false,
      awaitingScopeStepUp: false,
      scopeStepUpResumable: false,
      scopeStepUpDispatch: "not-started",
      unresolvedToolCalls: false,
      hasToolResult: false,
      hasUncertainToolResult: true,
    })).toEqual({ state: "finished", dispatch: "unknown" });
  });

  it("blocks the next prompt unless the previous turn finished", () => {
    expect(() =>
      assertTurnFinished(
        buildTurnResult({
          ...terminal,
          awaiting: {
            reason: "tool-result",
            resumable: false,
            dispatch: "unknown",
          },
        }),
        "Eval",
      ),
    ).toThrow("Eval turn is awaiting tool-result");
  });
});

describe("harnessTurnHasUncommittedAction", () => {
  const baseEvidence = {
    pendingApprovals: [] as Array<{ approvalId: string; toolCallId?: string }>,
    pendingApprovalBindings: [] as Array<{ approvalId: string; toolCallId: string }>,
    pendingToolResultCount: 0,
    observedToolCallIds: [] as string[],
    completedToolCallIds: [] as string[],
    settledToolCallIds: [] as string[],
    notDispatchedToolCallIds: [] as string[],
    scopeStepUpContinuationPersisted: false,
    scopeStepUpDispatch: "not-started" as const,
    sdkHasUnfinishedTurn: false,
    localStateCommitted: false,
  };

  it("allows release when an approval binding proves the call is pre-dispatch", () => {
    expect(
      harnessTurnHasUncommittedAction({
        ...baseEvidence,
        pendingApprovalBindings: [{ approvalId: "approval-1", toolCallId: "call-1" }],
        observedToolCallIds: ["call-1"],
        sdkHasUnfinishedTurn: true,
      }),
    ).toBe(false);
  });

  it("retains a settled call without a successful result even when the SDK turn ended", () => {
    expect(
      harnessTurnHasUncommittedAction({
        ...baseEvidence,
        observedToolCallIds: ["call-1"],
        settledToolCallIds: ["call-1"],
      }),
    ).toBe(true);
  });
});

describe("classifyHarnessTurnResult", () => {
  const base = {
    evidence: {
      pendingApprovals: [] as Array<{ approvalId: string; toolCallId?: string }>,
      pendingApprovalBindings: [] as Array<{ approvalId: string; toolCallId: string }>,
      pendingToolResultCount: 0,
      observedToolCallIds: [] as string[],
      completedToolCallIds: [] as string[],
      settledToolCallIds: [] as string[],
      notDispatchedToolCallIds: [] as string[],
      scopeStepUpContinuationPersisted: false,
      scopeStepUpDispatch: "unknown" as const,
      sdkHasUnfinishedTurn: false,
      localStateCommitted: true,
    },
    completed: false,
    failed: false,
    cancelled: false,
    backgroundDrainEnded: false,
    pausedForScopeStepUp: false,
    scopeStepUpResumable: false,
  };

  it("requires exact pending approval and tool-call bindings", () => {
    const binding = { approvalId: "approval-1", toolCallId: "call-1" };
    const input = {
      ...base,
      evidence: {
        ...base.evidence,
        pendingApprovals: [binding],
        pendingApprovalBindings: [binding],
      },
    };
    expect(classifyHarnessTurnResult(input)).toEqual({
      state: "awaiting",
      reason: "approval",
      resumable: true,
      dispatch: "not-started",
    });
    expect(
      classifyHarnessTurnResult({
        ...input,
        evidence: {
          ...input.evidence,
          pendingApprovals: [binding, { approvalId: "approval-2", toolCallId: "call-2" }],
        },
      }),
    ).toMatchObject({ state: "awaiting", resumable: false });
    expect(
      classifyHarnessTurnResult({
        ...input,
        evidence: {
          ...input.evidence,
          pendingApprovals: [{ approvalId: "approval-1", toolCallId: "different-call" }],
        },
      }),
    ).toMatchObject({ state: "awaiting", resumable: false });
    expect(
      classifyHarnessTurnResult({
        ...input,
        evidence: {
          ...input.evidence,
          pendingApprovals: [binding, { approvalId: "approval-2", toolCallId: "call-2" }],
          pendingApprovalBindings: [binding, binding],
        },
      }),
    ).toMatchObject({ state: "awaiting", resumable: false });
  });

  it("does not use prior-turn results as current dispatch evidence", () => {
    expect(
      classifyHarnessTurnResult({
        ...base,
        evidence: {
          ...base.evidence,
          observedToolCallIds: ["current-call"],
          sdkHasUnfinishedTurn: true,
        },
      }),
    ).toEqual({
      state: "awaiting",
      reason: "suspended",
      resumable: false,
      dispatch: "unknown",
    });
  });

  it("does not confirm denied calls and fails closed without a captured snapshot", () => {
    expect(
      classifyHarnessTurnResult({
        ...base,
        evidence: {
          ...base.evidence,
          observedToolCallIds: ["denied-call"],
          notDispatchedToolCallIds: ["denied-call"],
        },
      }),
    ).toEqual({ state: "failed", dispatch: "not-started" });
    expect(
      classifyHarnessTurnResult({ ...base, evidence: undefined, completed: true }),
    ).toEqual({ state: "failed", dispatch: "unknown" });
  });

  it("requires persisted authority before reporting OAuth resumable", () => {
    expect(
      classifyHarnessTurnResult({
        ...base,
        pausedForScopeStepUp: true,
        scopeStepUpResumable: true,
        evidence: {
          ...base.evidence,
          scopeStepUpDispatch: "not-started",
          scopeStepUpContinuationPersisted: false,
          suspendedScopeToolCallId: "oauth-call",
        },
      }),
    ).toMatchObject({ state: "awaiting", reason: "scope-step-up", resumable: false });
    expect(
      classifyHarnessTurnResult({
        ...base,
        pausedForScopeStepUp: true,
        scopeStepUpResumable: true,
        evidence: {
          ...base.evidence,
          scopeStepUpContinuationPersisted: true,
          scopeStepUpDispatch: "not-started",
          suspendedScopeToolCallId: "oauth-call",
        },
      }),
    ).toMatchObject({ state: "awaiting", reason: "scope-step-up", resumable: true });
    expect(
      classifyHarnessTurnResult({
        ...base,
        pausedForScopeStepUp: true,
        scopeStepUpResumable: true,
        evidence: {
          ...base.evidence,
          scopeStepUpContinuationPersisted: true,
          scopeStepUpDispatch: "unknown",
          suspendedScopeToolCallId: "oauth-call",
        },
      }),
    ).toMatchObject({ state: "awaiting", reason: "scope-step-up", resumable: false });
  });

  it("settles handled errors without confirming external execution", () => {
    expect(
      classifyHarnessTurnResult({
        ...base,
        evidence: {
          ...base.evidence,
          observedToolCallIds: ["error-call"],
          settledToolCallIds: ["error-call"],
        },
        completed: true,
      }),
    ).toEqual({ state: "finished", dispatch: "unknown" });
    expect(
      classifyHarnessTurnResult({
        ...base,
        evidence: {
          ...base.evidence,
          observedToolCallIds: ["unanswered-call"],
        },
      }),
    ).toMatchObject({ state: "awaiting", reason: "suspended", resumable: false, dispatch: "unknown" });
  });
});

describe("hasUnfinishedHarnessContinuation", () => {
  it("recognizes saved pending state without treating a finished session as pending", () => {
    expect(hasUnfinishedHarnessContinuation({ type: "continue-turn" })).toBe(true);
    expect(
      hasUnfinishedHarnessContinuation({
        type: "resume-session",
        continueFrom: { type: "continue-turn" },
      }),
    ).toBe(true);
    expect(hasUnfinishedHarnessContinuation({ type: "resume-session" })).toBe(false);
    expect(hasUnfinishedHarnessContinuation({ type: "future-continuation" })).toBe(true);
    expect(hasUnfinishedHarnessContinuation({ unsupported: true })).toBe(true);
  });
});

describe("assertHarnessPromptAllowed", () => {
  it("requires a matching approval resume or a fresh conversation for saved pauses", () => {
    const pausedState = { type: "continue-turn" };
    expect(() => assertHarnessPromptAllowed({ resumeState: pausedState }, false)).toThrow(
      "execution outcome may be unknown",
    );
    expect(() => assertHarnessPromptAllowed({ resumeState: { type: "future-continuation" } }, false)).toThrow(
      "execution outcome may be unknown",
    );
    expect(() => assertHarnessPromptAllowed({ awaitingApproval: true, resumeState: pausedState }, false)).toThrow(
      "matching approval",
    );
    expect(() => assertHarnessPromptAllowed({ awaitingApproval: true, resumeState: pausedState }, true)).not.toThrow();
  });
});

describe("HarnessTurnEvidenceCollector", () => {
  it("lets later execution evidence supersede an approval's pre-dispatch marker", () => {
    const collector = new HarnessTurnEvidenceCollector();
    const input = {
      observedToolCallIds: ["call-1"],
      pendingScopeChallenge: false,
      sdkHasUnfinishedTurn: true,
      localStateCommitted: false,
    };
    collector.recordApprovalBinding({ approvalId: "approval-1", toolCallId: "call-1" });
    collector.recordNotDispatchedToolCall("call-1");

    const beforeExecution = collector.capture(
      { pendingToolApprovals: [{ approvalId: "approval-1", toolCallId: "call-1" }] },
      input,
    );
    expect(harnessTurnHasUncommittedAction(beforeExecution)).toBe(false);

    expect(collector.recordToolExecution("call-1", false, false)).toBe(true);
    const afterExecution = collector.capture(
      { pendingToolApprovals: [], pendingToolResults: [] },
      input,
    );
    expect(afterExecution.notDispatchedToolCallIds).not.toContain("call-1");
    expect(harnessTurnHasUncommittedAction(afterExecution)).toBe(false);
    expect(harnessTurnHasUncommittedAction(afterExecution, [], true)).toBe(true);
  });

  it("keeps current-turn successes separate from denials, errors, and pending calls", () => {
    const collector = new HarnessTurnEvidenceCollector();
    collector.recordToolExecution("denied", true, false);
    collector.recordToolExecution("error", false, true);
    collector.recordToolExecution("success", false, false);
    collector.recordApprovalBinding({ approvalId: "approval", toolCallId: "approval-call" });
    const evidence = collector.capture(
      {
        pendingToolApprovals: [{ approvalId: "approval", toolCallId: "approval-call" }],
        pendingToolResults: [{}],
      },
      {
        observedToolCallIds: ["denied", "error", "success", "approval-call"],
        suspendedScopeToolCallId: "oauth-call",
        pendingScopeChallenge: true,
        sdkHasUnfinishedTurn: true,
        localStateCommitted: false,
      },
    );
    expect(evidence).toMatchObject({
      completedToolCallIds: ["success"],
      settledToolCallIds: ["denied", "error", "success"],
      notDispatchedToolCallIds: ["denied"],
      pendingApprovalBindings: [{ approvalId: "approval", toolCallId: "approval-call" }],
      pendingToolResultCount: 1,
      scopeStepUpDispatch: "not-started",
      localStateCommitted: false,
    });
  });
});
