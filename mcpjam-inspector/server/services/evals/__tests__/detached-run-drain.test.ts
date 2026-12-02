import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { drain, clients } = vi.hoisted(() => ({
  drain: {
    current: undefined as
      undefined | import("../../lifecycle/drain.js").DrainCoordinator,
  },
  clients: {
    tokens: [] as string[],
    query: vi.fn(async () => ({ status: "running" })),
  },
}));

vi.mock("../../lifecycle/drain.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../lifecycle/drain.js")
  >("../../lifecycle/drain.js");
  return {
    ...actual,
    get serverDrain() {
      return drain.current;
    },
  };
});

vi.mock("../route-helpers.js", async (original) => {
  const actual = await original<typeof import("../route-helpers.js")>();
  return {
    ...actual,
    createConvexClient: (token: string) => {
      clients.tokens.push(token);
      return { query: clients.query };
    },
  };
});

import { createDrainCoordinator } from "../../lifecycle/drain.js";
import { detachPreparedEvalRun } from "../detached-run.js";
import { startRequestRunBearer } from "../request-run-bearer.js";
import { BEARER_REFUSED_PREFIX } from "../../../utils/run-bearer.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function detach(
  prepared: Parameters<typeof detachPreparedEvalRun>[0]["prepared"],
) {
  detachPreparedEvalRun({
    prepared,
    convexAuthToken: "token",
    logPrefix: "[test]",
    logContext: {},
  });
}

beforeEach(() => {
  drain.current = createDrainCoordinator();
  clients.tokens.length = 0;
  clients.query.mockResolvedValue({ status: "running" });
});

afterEach(() => vi.useRealTimers());

describe("detached eval runs and the shutdown drain", () => {
  it("registers a run from the moment it detaches until it settles", async () => {
    const run = deferred();
    detach({ suiteId: "suite", runId: "run", execute: () => run.promise });

    expect(drain.current?.counts()).toEqual({ eval_run: 1 });
    run.resolve();
    await vi.waitFor(() => expect(drain.current?.counts()).toEqual({}));
  });

  it.each(["pending", "running", "grading", "completed"])("does not register a second executor for a replay in %s", async (status) => {
    const execute = vi.fn(async () => {});
    detach({
      suiteId: "suite",
      runId: "run",
      execute,
      deduped: true,
      status,
    });

    expect(execute).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(drain.current?.counts()).toEqual({}));
  });

  it("finalizes with the last issued token after revocation and stops only after cleanup", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(7_000_000);
    const token = (expiresAt: number) => {
      const payload = Buffer.from(JSON.stringify({ exp: Math.floor(expiresAt / 1_000) })).toString("base64url");
      return `eyJhbGciOiJub25lIn0.${payload}.signature`;
    };
    const initial = token(Date.now() + 6_000);
    const renewed = token(Date.now() + 9_000);
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockResolvedValueOnce(`Bearer ${renewed}`)
      .mockRejectedValueOnce({ code: "SESSION_REVOKED" });
    const bearer = await startRequestRunBearer(getAuthorization);
    const stopped = deferred();
    const originalStop = bearer.stop.bind(bearer);
    const stop = vi.spyOn(bearer, "stop").mockImplementation(() => {
      originalStop();
      stopped.resolve();
    });
    const cleanupGate = deferred();
    const cleanupStarted = deferred();
    const order: string[] = [];
    const finalize = vi.fn(async () => {
      order.push("finalize");
      expect(bearer.last()).toBe(renewed);
    });
    detachPreparedEvalRun({
      prepared: {
        suiteId: "suite",
        runId: "run",
        execute: async () => {
          await vi.advanceTimersByTimeAsync(3_000);
          expect(bearer.current()).toBe(renewed);
          await vi.advanceTimersByTimeAsync(4_500);
          expect(() => bearer.current()).toThrow(`${BEARER_REFUSED_PREFIX}code_SESSION_REVOKED`);
          throw new Error("session revoked during run");
        },
        recorder: { finalize },
      },
      convexAuthToken: bearer,
      logPrefix: "[test]",
      logContext: {},
      cleanup: async () => {
        order.push("cleanup-start");
        cleanupStarted.resolve();
        await cleanupGate.promise;
        order.push("cleanup-finished");
      },
    });

    await cleanupStarted.promise;
    expect(clients.tokens).toEqual([renewed]);
    expect(finalize).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(order).toEqual(["finalize", "cleanup-start"]);
    cleanupGate.resolve();
    await stopped.promise;
    expect(stop).toHaveBeenCalledOnce();
    expect(order).toEqual(["finalize", "cleanup-start", "cleanup-finished"]);
    await Promise.resolve();
  });

  it("records a terminal refusal with the last credential when local revocation precedes the backend gate", async () => {
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor((Date.now() + 60_000) / 1_000) })).toString("base64url");
    const initial = `eyJhbGciOiJub25lIn0.${payload}.signature`;
    const getAuthorization = vi.fn()
      .mockResolvedValueOnce(`Bearer ${initial}`)
      .mockRejectedValueOnce({ code: "SESSION_REVOKED" });
    const authorizeBeforeDispatch = vi.fn(async () => {});
    const bearer = await startRequestRunBearer(getAuthorization, Date.now, authorizeBeforeDispatch);
    const finalize = vi.fn(async () => {});

    detachPreparedEvalRun({
      prepared: {
        suiteId: "suite",
        runId: "run",
        execute: async () => {
          await bearer.authorizeForDispatch({ runId: "run", iterationId: "iteration" });
        },
        recorder: { finalize },
      },
      convexAuthToken: bearer,
      logPrefix: "[test]",
      logContext: {},
    });

    await vi.waitFor(() => expect(finalize).toHaveBeenCalledOnce());
    expect(authorizeBeforeDispatch).toHaveBeenCalledWith(
      `Bearer ${initial}`,
      { runId: "run", iterationId: "iteration" },
    );
    expect(clients.tokens).toEqual([initial]);
    await vi.waitFor(() => expect(drain.current?.counts()).toEqual({}));
  });

  it("cleans up only an idempotent replay request without running or finalizing it", async () => {
    const cleanupGate = deferred();
    const cleanupStarted = deferred();
    const stopped = deferred();
    const execute = vi.fn(async () => {});
    const finalize = vi.fn(async () => {});
    const stop = vi.fn();
    const bearer = {
      current: () => "request-token",
      last: () => "request-token",
      onRenew: vi.fn(),
      stop: vi.fn(() => { stop(); stopped.resolve(); }),
    };
    detachPreparedEvalRun({
      prepared: {
        suiteId: "suite",
        runId: "existing-run",
        execute,
        recorder: { finalize },
        deduped: true,
        status: "running",
      },
      convexAuthToken: bearer,
      logPrefix: "[test]",
      logContext: {},
      cleanup: async () => {
        cleanupStarted.resolve();
        await cleanupGate.promise;
      },
    });

    await cleanupStarted.promise;
    expect(execute).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(drain.current?.counts()).toEqual({ eval_run: 1 });
    cleanupGate.resolve();
    await stopped.promise;
    await vi.waitFor(() => expect(drain.current?.counts()).toEqual({}));
  });
});
