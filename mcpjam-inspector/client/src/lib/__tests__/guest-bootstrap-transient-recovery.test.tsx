import { checkProperty } from "@mcpjam/testing/property";
import { STARTUP_RECOVERY_DEADLINE_MS } from "@/shared/app-load-stall";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionRefreshStore } from "@/stores/session-refresh-store";
import { clearGuestSession, getGuestBearerToken } from "../guest-session";
import { useUnifiedConvexAuth } from "../unified-convex-auth";

const auth = vi.hoisted(() => ({
  isLoading: false,
  user: null as { id: string } | null,
  getAccessToken: vi.fn(),
}));
const reportCaught = vi.hoisted(() => vi.fn());
vi.mock("@workos-inc/authkit-react", () => ({ useAuth: () => auth }));
vi.mock("@/lib/error-reporting", () => ({ reportCaught }));

const session = () => ({
  guestId: "guest-recovered",
  token: "recovered-token",
  expiresAt: Date.now() + 3_600_000,
});
let visible = true;
let online = true;

async function exhaustedBootstrap(status = 503) {
  const fetch = vi.fn(async () => new Response(null, { status }));
  vi.stubGlobal("fetch", fetch);
  const hook = renderHook(() => useUnifiedConvexAuth());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(hook.result.current.isAuthenticated).toBe(false);
  return { ...hook, fetch };
}

function allowSession(fetch: ReturnType<typeof vi.fn>) {
  fetch.mockImplementation(async () => Response.json(session()));
}

describe("transient guest bootstrap recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "performance",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
    vi.spyOn(Math, "random").mockReturnValue(0);
    clearGuestSession();
    auth.user = null;
    auth.isLoading = false;
    visible = true;
    online = true;
    reportCaught.mockReset();
    useSessionRefreshStore.setState({
      status: "idle",
      kind: null,
      retryNonce: 0,
      queriesPaused: false,
      authConfirmed: false,
    });
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
      visible ? "visible" : "hidden",
    );
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });

  afterEach(async () => {
    cleanup();
    await vi.runOnlyPendingTimersAsync();
    clearGuestSession();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("retries a stalled guest request before the deadline and reports persistent timeouts", async () => {
    // Native AbortSignal.timeout runs outside Vitest's fake clock.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(
        () => controller.abort(new DOMException("", "TimeoutError")),
        ms,
      );
      return controller.signal;
    });
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const phase = draw.pick(["headers", "body"]);
        const callers = draw.pick([0, 1, 3]);
        const persistent = draw.pick([false, true]);
        draw.saw(phase);
        draw.saw(persistent ? "outage" : "recovered");
        draw.saw(`callers-${callers}`);
        clearGuestSession();
        reportCaught.mockClear();
        useSessionRefreshStore.getState().clear();
        let first = true;
        const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
          if (!first && !persistent) return Response.json(session());
          first = false;
          const stalled = new Promise<never>((_, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason),
            );
          });
          if (phase === "headers") return stalled;
          const response = new Response();
          vi.spyOn(response, "json").mockReturnValue(stalled);
          return response;
        });
        vi.stubGlobal("fetch", fetch);
        const { result, unmount } = renderHook(() => useUnifiedConvexAuth());
        try {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(10_000);
          });
          expect(result.current.isAuthenticated).toBe(false);
          const joined = Array.from({ length: callers }, () =>
            getGuestBearerToken(),
          );
          expect(fetch).toHaveBeenCalledTimes(1);
          await act(async () => {
            await vi.advanceTimersByTimeAsync(
              STARTUP_RECOVERY_DEADLINE_MS - 10_001,
            );
          });
          expect(fetch).toHaveBeenCalledTimes(2);
          expect(await Promise.all(joined)).toEqual(Array(callers).fill(null));
          if (persistent) {
            await act(async () => {
              await vi.advanceTimersByTimeAsync(40_000);
            });
            expect(fetch).toHaveBeenCalledTimes(4);
            expect(result.current.isAuthenticated).toBe(false);
            expect(useSessionRefreshStore.getState()).toMatchObject({
              status: "failed",
              kind: "transient",
            });
            expect(reportCaught).toHaveBeenCalledTimes(1);
          } else {
            expect(result.current.isAuthenticated).toBe(true);
            expect(await result.current.fetchAccessToken()).toBe(
              session().token,
            );
          }
        } finally {
          unmount();
        }
      },
      { everyCase: true, maxCases: 12 },
    );
    expect(cases).toBe(12);
    expect(saw).toEqual({
      headers: 6,
      body: 6,
      outage: 6,
      recovered: 6,
      "callers-0": 4,
      "callers-1": 4,
      "callers-3": 4,
    });
  });

  it("exposes Retry and recovers automatically without reloading", async () => {
    const { result, fetch } = await exhaustedBootstrap();
    expect(useSessionRefreshStore.getState()).toMatchObject({
      status: "failed",
      kind: "transient",
    });
    allowSession(fetch);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_999);
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(result.current.isAuthenticated).toBe(true);
    expect(useSessionRefreshStore.getState().status).toBe("idle");
  });

  it("makes connection and focus events share the timer's deadline", async () => {
    const { result, fetch } = await exhaustedBootstrap();
    allowSession(fetch);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event("focus"));
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(result.current.isAuthenticated).toBe(true);
    expect(useSessionRefreshStore.getState().retryNonce).toBe(1);
  });

  it.each(["hidden", "offline"])(
    "waits while %s and recovers when the app is available again",
    async (mode) => {
      const { result, fetch } = await exhaustedBootstrap();
      allowSession(fetch);
      visible = mode !== "hidden";
      online = mode !== "offline";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(fetch).toHaveBeenCalledTimes(4);
      visible = true;
      online = true;
      await act(async () => {
        window.dispatchEvent(new Event("online"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(result.current.isAuthenticated).toBe(true);
    },
  );

  it("queues manual Retry behind the same deadline without adding rounds", async () => {
    const { result, fetch } = await exhaustedBootstrap();
    allowSession(fetch);
    await act(async () => {
      useSessionRefreshStore.getState().retry();
    });
    expect(useSessionRefreshStore.getState().status).toBe("retrying");
    expect(fetch).toHaveBeenCalledTimes(4);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(59_999);
    });
    expect(fetch).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(result.current.isAuthenticated).toBe(true);
  });

  it("adopts a guest session obtained by a cloud action", async () => {
    const { result, fetch } = await exhaustedBootstrap();
    allowSession(fetch);
    await act(async () => {
      useSessionRefreshStore.getState().retry();
    });
    await act(async () => {
      expect(await getGuestBearerToken()).toBe("recovered-token");
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(result.current.isAuthenticated).toBe(true);
    expect(useSessionRefreshStore.getState().status).toBe("idle");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("adopts a recovered token for the same expired guest identity", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ...session(),
          token: "expired-token",
        }),
      ),
    );
    await getGuestBearerToken();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const { result, fetch } = await exhaustedBootstrap();
    allowSession(fetch);
    await act(async () => {
      expect(await getGuestBearerToken()).toBe("recovered-token");
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(result.current.isAuthenticated).toBe(true);
  });

  it("keeps a rate-limit refusal out of automatic recovery", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(null, {
          status: 429,
          headers: { "Retry-After": "600" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    renderHook(() => useUnifiedConvexAuth());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useSessionRefreshStore.getState().status).toBe("idle");
  });

  it.each([200, 204, 400, 401, 403, 404])(
    "keeps manual Retry without automatic recovery after %s",
    async (status) => {
      const { result, fetch } = await exhaustedBootstrap(status);
      expect(useSessionRefreshStore.getState()).toMatchObject({
        status: "failed",
        kind: "manual",
      });
      await act(async () => {
        window.dispatchEvent(new Event("online"));
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(fetch).toHaveBeenCalledTimes(4);
      allowSession(fetch);
      await act(async () => {
        useSessionRefreshStore.getState().retry();
      });
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(result.current.isAuthenticated).toBe(true);
      expect(useSessionRefreshStore.getState().status).toBe("idle");
    },
  );

  it("keeps Retry available if recovery reaches a non-transient rejection", async () => {
    const { fetch } = await exhaustedBootstrap();
    fetch.mockImplementation(async () => new Response(null, { status: 403 }));
    await act(async () => {
      useSessionRefreshStore.getState().retry();
      await vi.advanceTimersByTimeAsync(65_000);
    });
    expect(fetch).toHaveBeenCalledTimes(8);
    expect(useSessionRefreshStore.getState()).toMatchObject({
      status: "failed",
      kind: "manual",
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  it.each(["sign-in", "unmount"])(
    "stops recovery after %s",
    async (transition) => {
      const { fetch, rerender, unmount } = await exhaustedBootstrap();
      if (transition === "sign-in") {
        auth.user = { id: "user-1" };
        rerender();
      } else unmount();
      await act(async () => {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(fetch).toHaveBeenCalledTimes(4);
    },
  );

  it("keeps recovery available when telemetry throws", async () => {
    reportCaught.mockImplementation(() => {
      throw new Error("telemetry unavailable");
    });
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const { result, fetch } = await exhaustedBootstrap();
    allowSession(fetch);
    await act(async () => {
      useSessionRefreshStore.getState().retry();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(result.current.isAuthenticated).toBe(true);
  });

  it("backs off through 1, 2, 4, then repeated 5 minute waits and reports once", async () => {
    const { fetch } = await exhaustedBootstrap();
    for (const [index, wait] of [
      60_000, 120_000, 240_000, 300_000, 300_000, 300_000, 300_000, 300_000,
    ].entries()) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(wait - 1);
        window.dispatchEvent(new Event("focus"));
      });
      expect(fetch).toHaveBeenCalledTimes(4 * (index + 1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_001);
      });
      expect(fetch).toHaveBeenCalledTimes(4 * (index + 2));
    }
    expect(reportCaught).toHaveBeenCalledTimes(1);
  });

  it.each([0, 0.5, 1])(
    "adds one fixed jitter per failed round (%s)",
    async (random) => {
      vi.mocked(Math.random).mockReturnValue(random);
      const { result, fetch } = await exhaustedBootstrap();
      allowSession(fetch);
      await act(async () => {
        for (let i = 0; i < 3; i++) window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(30_000);
        window.dispatchEvent(new Event("focus"));
        await vi.advanceTimersByTimeAsync(30_000 + random * 15_000 - 1);
      });
      expect(fetch).toHaveBeenCalledTimes(4);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(result.current.isAuthenticated).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(5);
    },
  );

  it.each(["hidden", "offline"])(
    "holds queued manual Retry while %s",
    async (mode) => {
      const { result, fetch } = await exhaustedBootstrap();
      allowSession(fetch);
      visible = mode !== "hidden";
      online = mode !== "offline";
      await act(async () => {
        useSessionRefreshStore.getState().retry();
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(fetch).toHaveBeenCalledTimes(4);
      visible = online = true;
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(result.current.isAuthenticated).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(5);
    },
  );

  it.each(["sign-in", "unmount"])(
    "cancels a queued manual retry on %s",
    async (transition) => {
      const { fetch, rerender, unmount } = await exhaustedBootstrap();
      await act(async () => useSessionRefreshStore.getState().retry());
      if (transition === "sign-in") {
        auth.user = { id: "user-1" };
        rerender();
      } else unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
        window.dispatchEvent(new Event("online"));
      });
      expect(fetch).toHaveBeenCalledTimes(4);
    },
  );

  it("resets the wait and outage report after a cloud action recovers", async () => {
    const { fetch } = await exhaustedBootstrap();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_000);
    });
    expect(fetch).toHaveBeenCalledTimes(8);
    allowSession(fetch);
    await act(async () => {
      await getGuestBearerToken();
    });
    expect(reportCaught).toHaveBeenCalledTimes(1);
    fetch.mockImplementation(async () => new Response(null, { status: 503 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
      useSessionRefreshStore.getState().retry();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetch).toHaveBeenCalledTimes(13);
    expect(reportCaught).toHaveBeenCalledTimes(2);
    allowSession(fetch);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(14);
    expect(useSessionRefreshStore.getState().status).toBe("idle");
  });
});
