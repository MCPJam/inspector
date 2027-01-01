import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { ConvexError } from "convex/values";

import { useScenarioTurnRating } from "../useScenarioTurnRating";

const mockSubmitScore = vi.fn();
const mockUseQuery = vi.fn();

vi.mock("convex/react", () => ({
  useMutation: (name: string) => {
    if (name === "sessionScores:submitScore") return mockSubmitScore;
    throw new Error(`Unexpected mutation: ${name}`);
  },
  useQuery: (name: string, args: unknown) => mockUseQuery(name, args),
}));

const CHAT_SESSION_ID = "chat-session-1";
const TURN_ID = "turn-abc";

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function staleError() {
  return new ConvexError({
    code: "scenario_access_stale",
    message: "stale",
    currentAccessVersion: 2,
  });
}

describe("useScenarioTurnRating", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseQuery.mockReturnValue(undefined);
    mockSubmitScore.mockResolvedValue({ status: "ok" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("submits without a promptIndex — the server derives it from the turn trace", async () => {
    const { result } = renderHook(() =>
      useScenarioTurnRating({
        enabled: true,
        scenarioId: "cbx_1",
        accessVersion: 1,
      })
    );

    act(() => {
      result.current.submit({
        chatSessionId: CHAT_SESSION_ID,
        turnId: TURN_ID,
        value: 4,
      });
    });
    await flushMicrotasks();

    expect(mockSubmitScore).toHaveBeenCalledWith({
      scenarioId: "cbx_1",
      accessVersion: 1,
      chatSessionId: CHAT_SESSION_ID,
      turnId: TURN_ID,
      key: "user_rating",
      value: 4,
    });
    expect(result.current.getState(CHAT_SESSION_ID, TURN_ID)).toMatchObject({
      value: 4,
      status: "submitted",
    });
  });

  it("rehydrates stored stars once the session is observed", async () => {
    mockUseQuery.mockReturnValue([
      { turnId: TURN_ID, value: 3, comment: "meh" },
    ]);

    const { result } = renderHook(() =>
      useScenarioTurnRating({
        enabled: true,
        scenarioId: "cbx_1",
        accessVersion: 1,
      })
    );

    // The query is skipped until the widget reports which session is on
    // screen — the id is minted inside ChatTabV2, not passed down.
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      "sessionScores:listMySessionScores",
      "skip"
    );

    act(() => {
      result.current.observeChatSession(CHAT_SESSION_ID);
    });

    expect(mockUseQuery).toHaveBeenLastCalledWith(
      "sessionScores:listMySessionScores",
      { scenarioId: "cbx_1", accessVersion: 1, chatSessionId: CHAT_SESSION_ID }
    );
    expect(result.current.getState(CHAT_SESSION_ID, TURN_ID)).toEqual({
      value: 3,
      comment: "meh",
      status: "submitted",
    });
  });

  it("survives StrictMode's mount → cleanup → mount cycle", async () => {
    // A cleanup-only `unmountedRef` write latches true on the synthetic
    // teardown and never clears, silently disabling every unmount guard — in
    // development only, which is the worst place for it to hide.
    vi.useFakeTimers();
    mockSubmitScore.mockRejectedValue(staleError());
    const onStaleHostedAccess = vi.fn();

    const { result } = renderHook(
      () =>
        useScenarioTurnRating({
          enabled: true,
          scenarioId: "cbx_1",
          accessVersion: 1,
          onStaleHostedAccess,
        }),
      { wrapper: StrictMode }
    );

    act(() => {
      result.current.submit({
        chatSessionId: CHAT_SESSION_ID,
        turnId: TURN_ID,
        value: 1,
      });
    });
    await flushMicrotasks();

    // Recovery still runs: the direct ask fires, and the backoff re-arms.
    expect(onStaleHostedAccess).toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    await flushMicrotasks();
    expect(onStaleHostedAccess.mock.calls.length).toBeGreaterThan(1);
  });

  it("does nothing when the surface is disabled", async () => {
    const { result } = renderHook(() =>
      useScenarioTurnRating({ enabled: false, scenarioId: "cbx_1" })
    );

    act(() => {
      result.current.submit({
        chatSessionId: CHAT_SESSION_ID,
        turnId: TURN_ID,
        value: 4,
      });
    });
    await flushMicrotasks();

    expect(mockSubmitScore).not.toHaveBeenCalled();
  });

  describe("score key follows the scenario's widget style", () => {
    it("writes user_thumb when the scenario picked thumbs", async () => {
      const { result } = renderHook(() =>
        useScenarioTurnRating({
          enabled: true,
          scenarioId: "cbx_1",
          accessVersion: 1,
          scoreKey: "user_thumb",
        })
      );

      act(() => {
        result.current.submit({
          chatSessionId: CHAT_SESSION_ID,
          turnId: TURN_ID,
          value: 0,
        });
      });
      await flushMicrotasks();

      expect(mockSubmitScore).toHaveBeenCalledWith({
        scenarioId: "cbx_1",
        accessVersion: 1,
        chatSessionId: CHAT_SESSION_ID,
        turnId: TURN_ID,
        key: "user_thumb",
        value: 0,
      });
      // A thumbs-down is a rated turn, not an unrated one.
      expect(result.current.getState(CHAT_SESSION_ID, TURN_ID)).toMatchObject({
        value: 0,
        status: "submitted",
      });
    });

    it("defaults to user_rating when no style was configured", async () => {
      const { result } = renderHook(() =>
        useScenarioTurnRating({
          enabled: true,
          scenarioId: "cbx_1",
          accessVersion: 1,
        })
      );

      act(() => {
        result.current.submit({
          chatSessionId: CHAT_SESSION_ID,
          turnId: TURN_ID,
          value: 4,
        });
      });
      await flushMicrotasks();

      expect(mockSubmitScore).toHaveBeenCalledWith(
        expect.objectContaining({ key: "user_rating" })
      );
    });

    it("a keyless rehydration row is read as stars", async () => {
      // Rows projected by a backend that predates the key field.
      mockUseQuery.mockReturnValue([{ turnId: TURN_ID, value: 3 }]);

      const { result } = renderHook(() =>
        useScenarioTurnRating({
          enabled: true,
          scenarioId: "cbx_1",
          accessVersion: 1,
          scoreKey: "user_rating",
        })
      );

      act(() => {
        result.current.observeChatSession(CHAT_SESSION_ID);
      });

      expect(result.current.getState(CHAT_SESSION_ID, TURN_ID)).toMatchObject({
        value: 3,
        status: "submitted",
      });
    });
  });
});
