import { describe, expect, it } from "vitest";
import {
  assertTurnFinished,
  buildTurnResult,
  classifyStreamTurnResult,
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
