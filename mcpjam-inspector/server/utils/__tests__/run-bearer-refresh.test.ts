import { afterEach, describe, expect, it, vi } from "vitest";
import { bearerNow, startRefreshingBearer } from "../run-bearer";

afterEach(() => {
  vi.useRealTimers();
});

describe("startRefreshingBearer", () => {
  it("swaps in a fresh token at once, then every interval, and tells listeners", async () => {
    vi.useFakeTimers();
    let issued = 0;
    const refresh = vi.fn(async () => `token-${++issued}`);
    const bearer = startRefreshingBearer({
      initial: "request-token",
      refresh,
      everyMs: 60_000,
    });
    const seen: string[] = [];
    bearer.onRenew((token) => seen.push(token));
    expect(bearerNow(bearer)).toBe("request-token");

    await vi.advanceTimersByTimeAsync(0);
    expect(bearerNow(bearer)).toBe("token-1");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bearerNow(bearer)).toBe("token-2");
    expect(seen).toEqual(["token-1", "token-2"]);
    bearer.stop();
  });

  it("keeps the current token when a refresh fails, and tries again", async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const refresh = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("mint failed"))
      .mockResolvedValueOnce("token-2");
    const bearer = startRefreshingBearer({
      initial: "request-token",
      refresh,
      everyMs: 60_000,
      onError,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(bearerNow(bearer)).toBe("request-token");
    expect(onError).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bearerNow(bearer)).toBe("token-2");
    bearer.stop();
  });

  it("stops refreshing once stopped", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn(async () => "fresh");
    const bearer = startRefreshingBearer({
      initial: "request-token",
      refresh,
      everyMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    bearer.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(refresh).toHaveBeenCalledOnce();
  });
});
