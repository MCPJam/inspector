import { beforeEach, expect, it, vi } from "vitest";
import {
  failedHarnessPersist,
  hasConfirmedTraceReceipt,
  requirePersistedHarnessTurn,
} from "../harness-persistence.js";
import { releaseUncommittedHarnessLane } from "../../../utils/harness/harness-session-state.js";
import { logger } from "../../../utils/logger.js";

const markUnknownMock = vi.hoisted(() => vi.fn());

vi.mock("../../../utils/harness/harness-session-state.js", () => ({
  releaseUncommittedHarnessLane: vi.fn(),
  markUncommittedHarnessLaneUnknown: (...args: unknown[]) => markUnknownMock(...args),
}));
vi.mock("../../../utils/logger.js", () => ({ logger: { error: vi.fn() } }));

const commit = {
  ownerType: "swarm-chat" as const,
  chatSessionId: "synth_run-1_host-1_0",
  leaseId: "lease-1",
  expectedStateVersion: 1,
  harnessId: "claude-code" as const,
  harnessSessionId: "hs-1",
  resumeState: {},
  computerId: "computer-1",
  runtimeFingerprint: "fp-1",
};
const UNCONFIRMED_RESULT =
  "Couldn't confirm this turn's result. Verify whether the original tool action completed before starting another run; another run could repeat that action.";
const UNSAVED_RESULT =
  "Couldn't save this turn's result. Verify whether the original tool action completed before starting another run; another run could repeat that action.";
beforeEach(() => vi.clearAllMocks());

it("requires a receipt before accepting a trace cache update", () => {
  expect(hasConfirmedTraceReceipt({ outcome: "saved", version: 1 })).toBe(false);
  expect(hasConfirmedTraceReceipt({
    outcome: "duplicate",
    version: 1,
    turnTraceReceipt: {
      chatSessionId: "session",
      sessionId: "doc",
      turnId: "turn",
      updateId: "update",
      previousUpdateId: null,
    },
  })).toBe(true);
});

it("marks an unsaved lane unknown without releasing while preserving the turn refusal", async () => {
  const turnError = Object.assign(new Error("rate limit"), {
    errorRefusal: { code: "rate_limit" },
  });
  await expect(requirePersistedHarnessTurn({
    outcome: {
      outcome: "failed",
      failureKind: "exception",
      commitDisposition: "unknown",
    },
    commit,
    requestId: "request-1",
    projectId: "project",
    bearer: "test-bearer",
    turnError,
  })).rejects.toBe(turnError);
  expect(markUnknownMock).toHaveBeenCalledOnce();
  expect(markUnknownMock).toHaveBeenCalledWith(expect.objectContaining({
    commit,
    requestId: "request-1",
    projectId: "project",
    bearer: "test-bearer",
  }));
  expect(releaseUncommittedHarnessLane).not.toHaveBeenCalled();
});

it("logs a thrown save with its original error and context", () => {
  const error = new Error("cannot serialize");
  expect(failedHarnessPersist(commit)(error)).toEqual({
    outcome: "failed", failureKind: "exception",
  });
  expect(logger.error).toHaveBeenCalledWith(
    "[sessionSimulation] harness turn persist threw", error,
    { chatSessionId: commit.chatSessionId },
  );
});

it("does not treat a duplicate receipt as proof that the sidecar committed", async () => {
  await expect(requirePersistedHarnessTurn({
    outcome: { outcome: "duplicate" },
    commit,
    requestId: "request-1",
    projectId: "project",
    bearer: "test-bearer",
  })).rejects.toMatchObject({
    message: UNCONFIRMED_RESULT,
    details: { reason: "harness_persistence_unknown" },
  });
  expect(markUnknownMock).toHaveBeenCalledOnce();
  expect(markUnknownMock).toHaveBeenCalledWith(expect.objectContaining({
    commit,
    requestId: "request-1",
  }));
  expect(releaseUncommittedHarnessLane).not.toHaveBeenCalled();
});

it("requires checking the original tool outcome after a save failure", async () => {
  await expect(requirePersistedHarnessTurn({
    outcome: { outcome: "failed", failureKind: "http_error", status: 503 },
    commit,
    requestId: "request-2",
    projectId: "project",
    bearer: "test-bearer",
  })).rejects.toMatchObject({
    message: UNSAVED_RESULT,
    details: { reason: "harness_persistence_failed" },
  });
  expect(markUnknownMock).toHaveBeenCalledOnce();
  expect(markUnknownMock).toHaveBeenCalledWith(expect.objectContaining({
    commit,
    requestId: "request-2",
  }));
  expect(releaseUncommittedHarnessLane).not.toHaveBeenCalled();
});

it("accepts a saved first write as proof of the atomic sidecar commit", async () => {
  await requirePersistedHarnessTurn({
    outcome: { outcome: "saved", version: 1 },
    commit,
    requestId: "request-1",
    projectId: "project",
    bearer: "test-bearer",
  });
  expect(markUnknownMock).not.toHaveBeenCalled();
  expect(releaseUncommittedHarnessLane).not.toHaveBeenCalled();
});
