import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCompletedExecutionResult,
  storeCompletedExecutionResult,
} from "../completed-execution-results";

const result = {
  ownerSession: "result-cache-test-owner",
  response: {
    status: "failed" as const,
    error: "Tool failed",
    normalized: {} as never,
    durationMs: 1,
  },
  serverId: "server",
  toolName: "tool",
};

describe("completed execution result retention", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires entries lazily without creating retention timers", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    storeCompletedExecutionResult("result-cache-expired", result);
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(5 * 60 * 1000);

    expect(
      getCompletedExecutionResult("result-cache-expired", result.ownerSession),
    ).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("evicts oldest entries after the cache cap", () => {
    for (let index = 0; index < 101; index += 1) {
      storeCompletedExecutionResult(`result-cache-cap-${index}`, result);
    }

    expect(
      getCompletedExecutionResult("result-cache-cap-0", result.ownerSession),
    ).toBeNull();
    expect(
      getCompletedExecutionResult("result-cache-cap-100", result.ownerSession),
    ).toMatchObject({ response: { status: "failed" } });
  });
});
