import { afterEach, describe, expect, it, vi } from "vitest";
import { BEARER_REFUSED_PREFIX, bearerForDispatch, bearerTurnAuthorization, createSwitchableRunBearer } from "../../../utils/run-bearer.js";
import { startRequestRunBearer } from "../request-run-bearer.js";
import { ErrorCode, WebRouteError } from "../../../routes/web/errors.js";

function token(expiresAt: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expiresAt / 1_000) })).toString("base64url");
  return `eyJhbGciOiJub25lIn0.${payload}.signature`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("request-scoped eval run bearer", () => {
  it("renews before expiry between turns and exposes only the raw token", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const initial = token(Date.now() + 6_000);
    const renewed = token(Date.now() + 9_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockResolvedValueOnce(`Bearer ${renewed}`);
    const bearer = await startRequestRunBearer(getAuthorization);
    const onRenew = vi.fn();
    bearer.onRenew(onRenew);

    expect(bearer.current()).toBe(initial);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(getAuthorization).toHaveBeenCalledTimes(2);
    expect(bearer.current()).toBe(renewed);
    expect(onRenew).toHaveBeenCalledOnce();
    expect(onRenew).toHaveBeenCalledWith(renewed);

    bearer.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
  });

  it("keeps the launch bearer while a stale session list makes setup retryable", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_500_000);
    const initial = token(Date.now() + 6_000);
    const renewed = token(Date.now() + 9_000);
    const unavailable = new WebRouteError(
      503,
      ErrorCode.SERVER_UNREACHABLE,
      "Session check unavailable",
      { reason: "SESSION_CHECK_UNAVAILABLE" },
    );
    const getAuthorization = vi.fn()
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce(`Bearer ${renewed}`);

    const bearer = await startRequestRunBearer(
      getAuthorization,
      Date.now,
      undefined,
      `Bearer ${initial}`,
    );

    expect(bearer.current()).toBe(initial);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(bearer.current()).toBe(renewed);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    bearer.stop();
  });

  it("does not use the launch bearer for unrelated setup failures", async () => {
    const failure = new WebRouteError(503, ErrorCode.SERVER_UNREACHABLE, "Other failure");
    const getAuthorization = vi.fn().mockRejectedValue(failure);

    await expect(
      startRequestRunBearer(
        getAuthorization,
        Date.now,
        undefined,
        `Bearer ${token(Date.now() + 6_000)}`,
      ),
    ).rejects.toBe(failure);
  });

  it("refuses further work after scope renewal is denied but retains the last token for finalization", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const initial = token(Date.now() + 6_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockRejectedValueOnce({ status: 403 });
    const bearer = await startRequestRunBearer(getAuthorization);

    await vi.advanceTimersByTimeAsync(3_000);

    expect(() => bearer.current()).toThrow(`${BEARER_REFUSED_PREFIX}http_403`);
    expect(bearer.last()).toBe(initial);
    bearer.stop();
  });

  it.each([
    { error: { code: "SESSION_REVOKED" }, reason: "code_SESSION_REVOKED" },
    { error: { statusCode: 403 }, reason: "http_403" },
    { error: { response: { status: 401 } }, reason: "http_401" },
  ])("recognizes helper refusal shapes $reason", async ({ error, reason }) => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const initial = token(Date.now() + 6_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockRejectedValueOnce(error);
    const bearer = await startRequestRunBearer(getAuthorization);

    await vi.advanceTimersByTimeAsync(3_000);

    expect(() => bearer.current()).toThrow(`${BEARER_REFUSED_PREFIX}${reason}`);
    expect(bearer.last()).toBe(initial);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    bearer.stop();
  });

  it("does not publish a renewal that finishes after stop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(4_000_000);
    const initial = token(Date.now() + 6_000);
    const renewed = token(Date.now() + 9_000);
    let resolveRenewal!: (authorization: string) => void;
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRenewal = resolve; }));
    const bearer = await startRequestRunBearer(getAuthorization);
    const onRenew = vi.fn();

    bearer.onRenew(onRenew);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    bearer.stop();
    resolveRenewal(`Bearer ${renewed}`);
    await Promise.resolve();
    await Promise.resolve();

    expect(() => bearer.current()).toThrow(`${BEARER_REFUSED_PREFIX}stopped`);
    expect(bearer.last()).toBe(initial);
    expect(onRenew).not.toHaveBeenCalled();
  });

  it("does not treat a failing renewal listener as a transient mint failure", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
    const initial = token(Date.now() + 6_000);
    const renewed = token(Date.now() + 9_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockResolvedValueOnce(`Bearer ${renewed}`);
    const bearer = await startRequestRunBearer(getAuthorization);
    const listenerError = new Error("client auth update failed");
    bearer.onRenew(() => { throw listenerError; });

    await vi.advanceTimersByTimeAsync(3_000);

    expect(() => bearer.current()).toThrow(`${BEARER_REFUSED_PREFIX}listener_failed`);
    expect(bearer.last()).toBe(renewed);
    expect((() => { try { bearer.current(); } catch (error) { return error; } })()).toMatchObject({ cause: listenerError });
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    bearer.stop();
  });

  it("rechecks original authority before each turn and prevents the next dispatch after revocation", async () => {
    const initial = token(Date.now() + 60_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockRejectedValueOnce({ code: "SESSION_REVOKED" });
    const bearer = await startRequestRunBearer(getAuthorization);
    const turnAuthorization = bearerTurnAuthorization(bearer)!;
    const dispatch = vi.fn();

    await turnAuthorization.getAuthorization();
    dispatch();
    await expect(turnAuthorization.getAuthorization()).rejects.toThrow(
      `${BEARER_REFUSED_PREFIX}code_SESSION_REVOKED`,
    );
    expect(dispatch).toHaveBeenCalledOnce();
    expect(bearer.last()).toBe(initial);
    bearer.stop();
  });

  it("does not let one iteration's dispatch refusal poison a healthy sibling", async () => {
    const initial = token(Date.now() + 60_000);
    const authorizeBeforeDispatch = vi.fn(async (_authorization: string, scope: { iterationId: string }) => {
      if (scope.iterationId === "iteration-1") throw new Error("iteration refused");
    });
    const bearer = await startRequestRunBearer(
      vi.fn().mockResolvedValue(`Bearer ${initial}`),
      Date.now,
      authorizeBeforeDispatch,
    );

    await expect(bearer.authorizeForDispatch({ runId: "run-1", iterationId: "iteration-1" }))
      .rejects.toThrow();
    await expect(bearer.authorizeForDispatch({ runId: "run-1", iterationId: "iteration-2" }))
      .resolves.toBe(initial);
    bearer.stop();
  });

  it("uses the iteration scope for an unscoped turn authorization call", async () => {
    const initial = token(Date.now() + 60_000);
    const authorizeBeforeDispatch = vi.fn(async () => {});
    const bearer = await startRequestRunBearer(
      vi.fn().mockResolvedValue(`Bearer ${initial}`),
      Date.now,
      authorizeBeforeDispatch,
    );
    const scope = { runId: "run-1", iterationId: "iteration-2" };
    const turnAuthorization = bearerTurnAuthorization(bearer, scope)!;

    await turnAuthorization.getAuthorization();

    expect(authorizeBeforeDispatch).toHaveBeenCalledWith(`Bearer ${initial}`, scope);
    bearer.stop();
  });

  it("does not let an in-flight authorization bypass a concurrently latched refusal", async () => {
    const initial = token(Date.now() + 60_000);
    const renewed = token(Date.now() + 120_000);
    let completeEarlierMint: ((authorization: string) => void) | undefined;
    const earlierMint = new Promise<string>((resolve) => {
      completeEarlierMint = resolve;
    });
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockImplementationOnce(() => earlierMint)
      .mockRejectedValueOnce({ code: "SESSION_REVOKED" });
    const bearer = await startRequestRunBearer(getAuthorization);
    const onRenew = vi.fn();
    bearer.onRenew(onRenew);
    const turnAuthorization = bearerTurnAuthorization(bearer)!;

    const earlierDispatch = turnAuthorization.getAuthorization();
    await expect(turnAuthorization.getAuthorization()).rejects.toThrow(
      `${BEARER_REFUSED_PREFIX}code_SESSION_REVOKED`,
    );
    expect(completeEarlierMint).toBeDefined();
    completeEarlierMint!(`Bearer ${renewed}`);
    await expect(earlierDispatch).rejects.toThrow(
      `${BEARER_REFUSED_PREFIX}code_SESSION_REVOKED`,
    );

    expect(bearer.last()).toBe(initial);
    expect(onRenew).not.toHaveBeenCalled();
    expect(getAuthorization).toHaveBeenCalledTimes(3);
    bearer.stop();
  });

  it.each(["getAuthorization", "backend gate"] as const)(
    "records a concurrent session revocation after waiting on %s",
    async (waitPoint) => {
      vi.useFakeTimers();
      vi.setSystemTime(7_000_000);
      const initial = token(Date.now() + 6_000);
      let completeDispatchAuthorization!: (authorization: string) => void;
      let dispatchAuthorizationStarted!: () => void;
      const dispatchAuthorizationReady = new Promise<void>((resolve) => {
        dispatchAuthorizationStarted = resolve;
      });
      const getAuthorization = vi.fn()
        .mockResolvedValueOnce(`Bearer ${initial}`)
        .mockImplementationOnce(() => new Promise<string>((resolve) => {
          completeDispatchAuthorization = resolve;
          dispatchAuthorizationStarted();
        }))
        .mockRejectedValueOnce({ code: "SESSION_REVOKED" });
      const scope = { runId: "run-1", iterationId: "iteration-1" };
      let completeDispatchGate!: () => void;
      let dispatchGateStarted!: () => void;
      const dispatchGateReady = new Promise<void>((resolve) => {
        dispatchGateStarted = resolve;
      });
      let gateHeld = false;
      const authorizeBeforeDispatch = vi.fn(async (
        _authorization: string,
        receivedScope: typeof scope,
      ) => {
        expect(receivedScope).toEqual(scope);
        if (waitPoint === "backend gate" && !gateHeld) {
          gateHeld = true;
          dispatchGateStarted();
          await new Promise<void>((resolve) => {
            completeDispatchGate = resolve;
          });
        }
      });
      const bearer = await startRequestRunBearer(
        getAuthorization,
        Date.now,
        authorizeBeforeDispatch,
      );

      try {
        const dispatch = bearer.authorizeForDispatch(scope);
        await dispatchAuthorizationReady;
        if (waitPoint === "backend gate") {
          completeDispatchAuthorization(`Bearer ${initial}`);
          await dispatchGateReady;
        }

        await vi.advanceTimersByTimeAsync(3_000);
        expect(getAuthorization).toHaveBeenCalledTimes(3);
        if (waitPoint === "getAuthorization") {
          completeDispatchAuthorization(`Bearer ${initial}`);
        } else {
          completeDispatchGate();
        }

        await expect(dispatch).rejects.toThrow(
          `${BEARER_REFUSED_PREFIX}code_SESSION_REVOKED`,
        );
        expect(authorizeBeforeDispatch).toHaveBeenCalledTimes(
          waitPoint === "getAuthorization" ? 1 : 2,
        );
        expect(authorizeBeforeDispatch).toHaveBeenLastCalledWith(
          `Bearer ${initial}`,
          scope,
        );
      } finally {
        bearer.stop();
      }
    },
  );

  it("does not publish a timer renewal that resolves after dispatch refusal", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(6_000_000);
    const initial = token(Date.now() + 60_000);
    const renewed = token(Date.now() + 120_000);
    let completeRenewal!: (authorization: string) => void;
    const timerMint = new Promise<string>((resolve) => {
      completeRenewal = resolve;
    });
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockImplementationOnce(() => timerMint)
      .mockRejectedValueOnce({ code: "SESSION_REVOKED" });
    const bearer = await startRequestRunBearer(getAuthorization);
    const onRenew = vi.fn();
    bearer.onRenew(onRenew);
    const turnAuthorization = bearerTurnAuthorization(bearer)!;

    await vi.advanceTimersByTimeAsync(30_000);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    await expect(turnAuthorization.getAuthorization()).rejects.toThrow(
      `${BEARER_REFUSED_PREFIX}code_SESSION_REVOKED`,
    );
    completeRenewal(`Bearer ${renewed}`);
    await Promise.resolve();
    await Promise.resolve();

    expect(bearer.last()).toBe(initial);
    expect(onRenew).not.toHaveBeenCalled();
    bearer.stop();
  });

  it("caps transient retry delay and stops retrying before token expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(6_000_000);
    const initial = token(Date.now() + 120_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockRejectedValueOnce({ status: 503 });
    const bearer = await startRequestRunBearer(getAuthorization);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(getAuthorization).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(getAuthorization).toHaveBeenCalledTimes(3);

    bearer.stop();
  });

  it("switches manager consumers from launch auth to the scoped run bearer", async () => {
    const renewed = vi.fn();
    const stop = vi.fn();
    let publishRenewal: ((token: string) => void) | undefined;
    const scoped = {
      current: () => "run-token-1",
      last: () => "run-token-1",
      onRenew: (listener: (token: string) => void) => { publishRenewal = listener; },
      stop,
    };
    const managerBearer = createSwitchableRunBearer("caller-token");
    managerBearer.onRenew(renewed);

    expect(managerBearer.current()).toBe("caller-token");
    managerBearer.switchTo(scoped);
    expect(managerBearer.current()).toBe("run-token-1");
    expect(renewed).toHaveBeenCalledWith("run-token-1");
    publishRenewal?.("run-token-2");
    expect(renewed).toHaveBeenLastCalledWith("run-token-2");
    managerBearer.stop();
    expect(() => managerBearer.current()).toThrow(`${BEARER_REFUSED_PREFIX}stopped`);
    await expect(managerBearer.authorizeForDispatch()).rejects.toThrow(`${BEARER_REFUSED_PREFIX}stopped`);
    expect(stop).toHaveBeenCalledOnce();
    publishRenewal?.("late-token");
    expect(renewed).not.toHaveBeenCalledWith("late-token");
  });

  it("keeps raw manager/Convex auth separate from renewed HTTP turn headers", async () => {
    let publishRenewal: ((token: string) => void) | undefined;
    let rawConvexAuth = "";
    const managerBearer = createSwitchableRunBearer("caller-token");
    managerBearer.onRenew((token) => { rawConvexAuth = token; });
    managerBearer.switchTo({
      current: () => "run-token-1",
      authorizeForDispatch: async () => "run-token-2",
      last: () => "run-token-1",
      onRenew: (listener) => { publishRenewal = listener; },
      stop: vi.fn(),
    });
    publishRenewal?.("run-token-2");

    expect(rawConvexAuth).toBe("run-token-2");
    expect(await bearerForDispatch(managerBearer)).toBe("run-token-2");
    expect(await bearerTurnAuthorization(managerBearer)!.getAuthorization()).toBe(
      "Bearer run-token-2",
    );
    managerBearer.stop();
  });

  it("requires header-form authorization from the revalidation boundary", async () => {
    await expect(startRequestRunBearer(async () => "raw-token")).rejects.toThrow(
      "Background run authorization did not return a bearer token.",
    );
  });
});
