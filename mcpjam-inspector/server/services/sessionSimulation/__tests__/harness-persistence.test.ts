import { beforeEach, expect, it, vi } from "vitest";
import {
  failedHarnessPersist,
  hasConfirmedTraceReceipt,
  requirePersistedHarnessTurn,
} from "../harness-persistence.js";
import { releaseUncommittedHarnessLane } from "../../../utils/harness/harness-session-state.js";
import { logger } from "../../../utils/logger.js";

vi.mock("../../../utils/harness/harness-session-state.js", () => ({
  releaseUncommittedHarnessLane: vi.fn(),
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

it("retains the lane when the trace receipt is uncertain", async () => {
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
    projectId: "project",
    bearer: "test-bearer",
    turnError,
  })).rejects.toBe(turnError);
  expect(releaseUncommittedHarnessLane).not.toHaveBeenCalled();
});

it("releases the lane after a definite pre-commit rejection", async () => {
  await expect(requirePersistedHarnessTurn({
    outcome: { outcome: "failed", failureKind: "http_error", status: 400 },
    commit,
    projectId: "project",
    bearer: "test-bearer",
  })).rejects.toThrow();
  expect(releaseUncommittedHarnessLane).toHaveBeenCalledOnce();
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
