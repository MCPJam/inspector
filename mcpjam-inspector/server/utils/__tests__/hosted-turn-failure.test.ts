import { describe, expect, it } from "vitest";
import type { PersistedTurnTrace } from "../chat-ingestion.js";
import { getHostedTurnFailure } from "../hosted-turn-failure.js";
import type { TurnResult } from "../turn-result.js";

describe("getHostedTurnFailure", () => {
  it("keeps a traced non-harness reply successful without an explicit disposition", () => {
    expect(
      getHostedTurnFailure({
        turnTrace: { spans: [] },
        newMessageCount: 1,
        requireTurnResult: false,
      }),
    ).toBeNull();
  });

  it("fails closed when a harness caller omits its disposition", () => {
    expect(
      getHostedTurnFailure({
        turnTrace: { spans: [] },
        newMessageCount: 1,
        requireTurnResult: true,
      }),
    ).toBe("turn result is missing");
  });

  it.each([
    [
      {
        state: "awaiting",
        reason: "approval",
        resumable: true,
        dispatch: "not-started",
      },
      "turn is awaiting approval (resumable; dispatch not-started)",
    ],
    [
      { state: "cancelled", dispatch: "unknown" },
      "turn is cancelled (dispatch unknown)",
    ],
  ] satisfies Array<[TurnResult, string]>) (
    "preserves a no-text %s disposition without a trace",
    (turnResult, expected) => {
      expect(
        getHostedTurnFailure({
          turnTrace: undefined,
          newMessageCount: 0,
          turnResult,
          requireTurnResult: true,
        }),
      ).toBe(expected);
    },
  );

  it("keeps provider failure details for a failed turn", () => {
    const turnTrace = {
      spans: [
        {
          id: "provider-step",
          name: "Provider returned 503",
          category: "llm",
          startMs: 0,
          endMs: 1,
          status: "error",
        },
      ],
    } satisfies Pick<PersistedTurnTrace, "spans">;

    expect(
      getHostedTurnFailure({
        turnTrace,
        newMessageCount: 1,
        turnResult: { state: "failed", dispatch: "unknown" },
        requireTurnResult: true,
      }),
    ).toBe("Backend step failed mid-turn: Provider returned 503");
  });

  it("keeps provider failure details for a no-text failed turn", () => {
    const turnTrace = {
      spans: [
        {
          id: "provider-step",
          name: "Provider timed out",
          category: "llm",
          startMs: 0,
          endMs: 1,
          status: "error",
        },
      ],
    } satisfies Pick<PersistedTurnTrace, "spans">;

    expect(
      getHostedTurnFailure({
        turnTrace,
        newMessageCount: 0,
        turnResult: { state: "failed", dispatch: "unknown" },
        requireTurnResult: true,
      }),
    ).toBe("Backend step failed mid-turn: Provider timed out");
  });

  it("accepts an explicit finished turn with content", () => {
    expect(
      getHostedTurnFailure({
        turnTrace: { spans: [] },
        newMessageCount: 1,
        turnResult: { state: "finished", dispatch: "confirmed" },
        requireTurnResult: true,
      }),
    ).toBeNull();
  });
});
