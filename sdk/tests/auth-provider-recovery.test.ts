import {
  attachAuthChallenge,
  extractAuthChallenge,
} from "../src/mcp-client-manager/errors.js";
import { describe, expect, it, vi } from "vitest";
import {
  declineIfGiven,
  isDeclinedRefresh,
  recoverAuthProviderSession,
  runOperationWithAuthRecovery,
} from "../src/mcp-client-manager/auth-provider-recovery.js";
import { isolateAuthChallenge } from "../src/mcp-client-manager/auth-challenge-isolation.js";

describe("auth provider session recovery", () => {
  it.each([{ status: 404 }, { code: 404 }, { data: { status: 404 } }])(
    "initializes again before retrying an identity-bound session (%j)",
    async (error) => {
      const order: string[] = [];
      const result = await recoverAuthProviderSession({
        error,
        challenged: true,
        reset: async () => {
          order.push("initialize next session");
        },
        retry: async () => {
          order.push("retry");
          return "result";
        },
      });
      expect(order).toEqual(["initialize next session", "retry"]);
      expect(result).toEqual({ recovered: true, result: "result" });
    }
  );
  it("does not replay an ordinary missing tool", async () => {
    const retry = vi.fn();
    const reset = vi.fn();
    expect(
      await recoverAuthProviderSession({
        error: { status: 404 },
        challenged: false,
        retry,
        reset,
      })
    ).toEqual({ recovered: false });
    expect(retry).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });
  it("discards an anonymous session after a redirect without replaying", async () => {
    const reset = vi.fn(async () => {});
    const retry = vi.fn();
    expect(
      await recoverAuthProviderSession({
        error: Object.assign(new Error("Sign in"), {
          name: "UnauthorizedError",
        }),
        challenged: true,
        reset,
        retry,
      })
    ).toEqual({ recovered: false });
    expect(reset).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });
  it("serializes the same operation and releases a failed call", async () => {
    const manager = {};
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    const first = isolateAuthChallenge(manager, "same", async () => {
      order.push("first");
      await gate;
      throw new Error("401");
    });
    const rejected = expect(first).rejects.toThrow("401");
    const second = isolateAuthChallenge(manager, "same", async () => {
      order.push("second");
    });
    await isolateAuthChallenge(manager, "other", async () => {
      order.push("other");
    });
    expect(order).toEqual(["first", "other"]);
    release();
    await rejected;
    await second;
    expect(order).toEqual(["first", "other", "second"]);
  });
});

describe("refresh error provenance", () => {
  it("keeps the call challenge when refresh throws another error", async () => {
    const original = new Error("HTTP 401");
    const refreshError = new Error("refresh failed");
    const challenge = {
      source: "http_401" as const,
      requiredScope: "read",
      facets: {
        challengeHeader: "bearer" as const,
        hasScope: true,
        hasResourceMetadata: false,
        hasErrorParams: false,
      },
    };
    await expect(
      runOperationWithAuthRecovery({
        run: async () => {
          throw original;
        },
        usesAuthProvider: false,
        attach: (error) => attachAuthChallenge(error, challenge),
        hasChallenge: () => true,
        reset: async () => {},
        refresh: async () => {
          throw refreshError;
        },
      })
    ).rejects.toBe(refreshError);
    expect(refreshError.cause).toBe(original);
    expect(extractAuthChallenge(refreshError)).toEqual(challenge);
  });
  it("does not loop when the new session refuses the call", async () => {
    const run = vi.fn().mockRejectedValue({ status: 404 });
    const reset = vi.fn(async () => {});
    const refresh = vi.fn();
    await expect(
      runOperationWithAuthRecovery({
        run,
        usesAuthProvider: true,
        attach: () => {},
        hasChallenge: () => true,
        reset,
        refresh,
      })
    ).rejects.toEqual({ status: 404 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(reset).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });
});

it("aborts a queued call without releasing the following call early", async () => {
  const manager = {};
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = isolateAuthChallenge(manager, "server", () => gate);
  const controller = new AbortController();
  const run = vi.fn();
  const middle = isolateAuthChallenge(
    manager,
    "server",
    run,
    controller.signal
  );
  const rejected = expect(middle).rejects.toThrow();
  const lastRun = vi.fn();
  const last = isolateAuthChallenge(manager, "server", lastRun);
  controller.abort();
  await rejected;
  expect(run).not.toHaveBeenCalled();
  expect(lastRun).not.toHaveBeenCalled();
  release();
  await first;
  await last;
  expect(lastRun).toHaveBeenCalledOnce();
});

describe("a declined refresh", () => {
  it("marks only the error the handler was given, and rethrows each", () => {
    const given = new Error("401");
    const other = new Error("refresh endpoint down");
    expect(() => declineIfGiven(given)(other)).toThrow(other);
    expect(isDeclinedRefresh(other)).toBe(false);
    expect(isDeclinedRefresh(given)).toBe(false);
    expect(() => declineIfGiven(given)(given)).toThrow(given);
    expect(isDeclinedRefresh(given)).toBe(true);
  });

  it("marks no value that is not an object", () => {
    for (const given of ["401", 401, undefined, null]) {
      let thrown: unknown = "nothing thrown";
      try {
        declineIfGiven(given)(given);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(given);
      expect(isDeclinedRefresh(given)).toBe(false);
    }
  });
});
