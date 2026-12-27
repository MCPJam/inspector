import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPLETED_TURN_RETRY_TTL_MS, HOSTED_PERSIST_RETRY_PREFIX } from "../../../shared/persist-receipt.js";
import { markRetainedTurnUnknownAfterPersistFailure } from "../completed-turn-finalization.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("markRetainedTurnUnknownAfterPersistFailure", () => {
  it("marks the local lease only after the local retry reports final failure", async () => {
    const markUnknown = vi.fn(async () => {});
    const onError = vi.fn();

    await markRetainedTurnUnknownAfterPersistFailure(
      { outcome: "failed", failureKind: "timeout" },
      markUnknown,
      onError,
    );

    expect(markUnknown).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("does not mark when the retry saved the turn", async () => {
    const markUnknown = vi.fn(async () => {});

    await markRetainedTurnUnknownAfterPersistFailure(
      { outcome: "saved", version: 2 },
      markUnknown,
      vi.fn(),
    );

    expect(markUnknown).not.toHaveBeenCalled();
  });

  it("preserves the hosted retry window before marking the lease unknown", async () => {
    vi.useFakeTimers();
    const markUnknown = vi.fn(async () => {});

    await markRetainedTurnUnknownAfterPersistFailure(
      {
        outcome: "failed",
        failureKind: "http_error",
        retryHandle: `${HOSTED_PERSIST_RETRY_PREFIX}ticket`,
      },
      markUnknown,
      vi.fn(),
    );

    expect(markUnknown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(COMPLETED_TURN_RETRY_TTL_MS - 1);
    expect(markUnknown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(markUnknown).toHaveBeenCalledOnce();
  });
});
