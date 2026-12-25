import { authRefusalDiagnostics } from "../auth/auth-refusal-diagnostics";
import { guestTabRecovery } from "../auth/guest-tab-recovery";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
vi.mock("../error-reporting", () => ({ reportCaught: vi.fn() }));
import { reportCaught } from "../error-reporting";
import { traceConvexQueries } from "../trace-convex-queries";
import {
  resetSessionRevokedForTests,
  setSessionRevokedHandler,
} from "../auth/session-revoked";

const query = makeFunctionReference<"query">("scenarios:listScenarios");
const failure = new Error(
  "[CONVEX Q(scenarios:listScenarios)] [Request ID: abc123] Server Error",
);
function fixture() {
  let error: unknown;
  let result: unknown;
  const callbacks = new Set<() => void>();
  const unsubscribe = vi.fn();
  const watch = {
    localQueryResult: vi.fn(() => {
      if (error) throw error;
      return result;
    }),
    onUpdate: vi.fn((cb: () => void) => {
      callbacks.add(cb);
      return () => {
        callbacks.delete(cb);
        unsubscribe();
      };
    }),
    localQueryLogs: vi.fn(() => []),
    journal: vi.fn(() => undefined),
  };
  const original = vi.fn(() => watch);
  const client = { watchQuery: original } as unknown as ConvexReactClient;
  traceConvexQueries(client, "https://test.convex.cloud");
  return {
    client,
    original,
    watch,
    unsubscribe,
    set: (next: unknown, err?: unknown) => {
      result = next;
      error = err;
    },
    update: () => callbacks.forEach((cb) => cb()),
  };
}
describe("traced watches", () => {
  beforeEach(() => {
    vi.mocked(reportCaught).mockReset();
    resetSessionRevokedForTests();
    authRefusalDiagnostics.dispose();
    guestTabRecovery.setGuest(null);
  });
  it("still handles revocation when diagnostics throw", () => {
    const handler = vi.fn(); setSessionRevokedHandler(handler);
    const diagnostic = vi.spyOn(authRefusalDiagnostics, "record").mockImplementation(() => { throw Error("logging failed"); });
    const f = fixture();
    f.set(undefined, new ConvexError({ kind: "session_revoked", message: "Authentication required" }));
    f.client.watchQuery(query, {}).onUpdate(() => {});
    expect(handler).toHaveBeenCalledOnce();
    diagnostic.mockRestore();
  });
  it("does not sign WorkOS out for a stale guest watch", () => {
    guestTabRecovery.setGuest("old-guest");
    const handler = vi.fn(); setSessionRevokedHandler(handler);
    const f = fixture(); const watch = f.client.watchQuery(query, {});
    guestTabRecovery.setGuest(null);
    f.set(undefined, new ConvexError({ kind: "session_revoked", message: "Authentication required" }));
    watch.onUpdate(() => {});
    expect(handler).not.toHaveBeenCalled();
  });
  it("preserves args, options, results, other watch methods and cleanup", () => {
    const f = fixture();
    const args = { projectId: "do-not-log" };
    const options = {};
    const watch = f.client.watchQuery(query, args, options);
    expect(f.original).toHaveBeenCalledExactlyOnceWith(query, args, options);
    expect(watch.localQueryResult()).toBeUndefined();
    expect(watch.localQueryLogs).toBe(f.watch.localQueryLogs);
    expect(watch.journal).toBe(f.watch.journal);
    const cb = vi.fn();
    const stop = watch.onUpdate(cb);
    f.set([1]);
    f.update();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(watch.localQueryResult()).toEqual([1]);
    expect(reportCaught).not.toHaveBeenCalled();
    stop();
    f.update();
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(f.original).toHaveBeenCalledTimes(1);
  });
  it("reports failures even when the consumer never reads them", () => {
    const f = fixture();
    const cb = vi.fn();
    f.client.watchQuery(query, {}).onUpdate(cb);
    f.set(undefined, failure);
    f.update();
    expect(reportCaught).toHaveBeenCalledWith(
      expect.objectContaining({ message: failure.message }),
      {
        source: "convex_query_subscription",
        queryBackend: "test.convex.cloud",
      },
    );
    expect(cb).toHaveBeenCalledTimes(1);
  });
  it("reports a cached failure on subscription and preserves thrown error identity", () => {
    const f = fixture();
    f.set(undefined, failure);
    const watch = f.client.watchQuery(query, {});
    watch.onUpdate(() => {});
    expect(reportCaught).toHaveBeenCalledTimes(1);
    expect(() => watch.localQueryResult()).toThrow(failure);
    try {
      watch.localQueryResult();
    } catch (e) {
      expect(e).toBe(failure);
    }
  });
  it("deduplicates ID-less failures per watch until a successful read", () => {
    const f = fixture();
    const noId = new Error("[CONVEX Q(scenarios:listScenarios)] Server Error");
    f.set(undefined, noId);
    const watch = f.client.watchQuery(query, {});
    watch.onUpdate(() => {});
    f.update();
    expect(() => watch.localQueryResult()).toThrow(noId);
    expect(reportCaught).toHaveBeenCalledTimes(1);
    // Other watches report independently even when the safe message matches.
    f.client.watchQuery(query, {}).onUpdate(() => {});
    expect(reportCaught).toHaveBeenCalledTimes(2);
    f.set([]);
    expect(watch.localQueryResult()).toEqual([]);
    f.set(undefined, noId);
    expect(() => watch.localQueryResult()).toThrow(noId);
    expect(reportCaught).toHaveBeenCalledTimes(3);
  });
  it("resets after a successful update and reports changed request IDs", () => {
    const f = fixture();
    f.set(undefined, failure);
    f.client.watchQuery(query, {}).onUpdate(() => {});
    f.update();
    expect(reportCaught).toHaveBeenCalledTimes(1);
    f.set(undefined, new Error(failure.message.replace("abc123", "def456")));
    f.update();
    expect(reportCaught).toHaveBeenCalledTimes(2);
    f.set([]);
    f.update();
    f.set(undefined, failure);
    f.update();
    expect(reportCaught).toHaveBeenCalledTimes(3);
  });
  it("does not report authorization refusals", () => {
    const f = fixture();
    const refused = new ConvexError({ kind: "forbidden" });
    f.set(undefined, refused);
    const watch = f.client.watchQuery(query, {});
    watch.onUpdate(() => {});
    expect(() => watch.localQueryResult()).toThrow();
    expect(reportCaught).not.toHaveBeenCalled();
  });
  it.each([
    "ENV_NO_SERVERS",
    "ENV_SERVERS_UNRESOLVED",
    "ENV_MODEL_REQUIRED",
    "ENV_PLUGIN_UNAVAILABLE",
  ])("leaves %s refusals for the preflight UI without reporting", (code) => {
    const f = fixture();
    const refused = new ConvexError({
      code,
      message: "Check the environment before launching.",
      details: { environmentId: "env-a" },
    });
    f.set(undefined, refused);
    const watch = f.client.watchQuery(
      makeFunctionReference<"query">(
        "projectEnvironments:resolveEnvironmentForLaunch",
      ),
      {},
    );
    const callback = vi.fn();
    const stop = watch.onUpdate(callback);
    f.update();
    expect(callback).toHaveBeenCalledOnce();
    expect(() => watch.localQueryResult()).toThrow(refused);
    try {
      watch.localQueryResult();
    } catch (error) {
      expect(error).toBe(refused);
      expect(error).toHaveProperty("data.code", code);
    }
    expect(reportCaught).not.toHaveBeenCalled();

    f.set(undefined, failure);
    f.update();
    expect(reportCaught).toHaveBeenCalledOnce();
    stop();
    expect(f.unsubscribe).toHaveBeenCalledOnce();
  });
  it.each([
    new Error("ENV_NO_SERVERS"),
    new ConvexError("ENV_NO_SERVERS"),
    new ConvexError({ code: "INTERNAL_ERROR", message: "Resolution failed" }),
    new ConvexError({ code: "ENV_NO_SERVERS" }),
    new ConvexError({ code: "ENV_NO_SERVERS", message: "" }),
    new ConvexError({ code: 123, message: "Resolution failed" }),
  ])("still reports unexpected or malformed environment errors: %s", (error) => {
    const f = fixture();
    f.set(undefined, error);
    const watch = f.client.watchQuery(
      makeFunctionReference<"query">(
        "projectEnvironments:resolveEnvironmentForLaunch",
      ),
      {},
    );
    watch.onUpdate(() => {});
    expect(() => watch.localQueryResult()).toThrow(error);
    expect(reportCaught).toHaveBeenCalledOnce();
  });
  it("signs the tab out once, and reports nothing, when its session was signed out elsewhere", () => {
    const signOut = vi.fn();
    setSessionRevokedHandler(signOut);
    const revoked = new ConvexError({
      kind: "session_revoked",
      message: "Authentication required",
    });
    const f = fixture();
    f.set(undefined, revoked);
    const first = f.client.watchQuery(query, {});
    first.onUpdate(() => {});
    const second = f.client.watchQuery(query, { other: true });
    second.onUpdate(() => {});
    expect(() => first.localQueryResult()).toThrow(revoked);
    expect(reportCaught).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledOnce();
  });
  it("neither reports nor signs out a subscription re-run without identity", () => {
    // Auth is already on its way back; the readiness gate re-subscribes.
    const signOut = vi.fn();
    setSessionRevokedHandler(signOut);
    const unauthenticated = new ConvexError({
      kind: "unauthenticated",
      message: "Authentication required",
    });
    const f = fixture();
    f.set(undefined, unauthenticated);
    const watch = f.client.watchQuery(query, {});
    watch.onUpdate(() => {});
    expect(() => watch.localQueryResult()).toThrow(unauthenticated);
    expect(reportCaught).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });
  it("still reports a plain Server Error and does not sign out", () => {
    const signOut = vi.fn();
    setSessionRevokedHandler(signOut);
    const f = fixture();
    f.set(undefined, failure);
    f.client.watchQuery(query, {}).onUpdate(() => {});
    expect(reportCaught).toHaveBeenCalledOnce();
    expect(signOut).not.toHaveBeenCalled();
  });
  it("does not report a read outside the Free plan's history window", () => {
    const f = fixture();
    f.client.watchQuery(query).onUpdate(() => {});
    f.set(undefined, new ConvexError({ code: "HISTORY_ACCESS_LIMITED" }));
    f.update();
    expect(reportCaught).not.toHaveBeenCalled();
    f.set(
      undefined,
      new ConvexError({ context: { code: "HISTORY_ACCESS_LIMITED" } }),
    );
    f.update();
    expect(reportCaught).toHaveBeenCalledTimes(1);
  });

  it("does not report a run or suite the user deleted", () => {
    const f = fixture();
    const deleted = new ConvexError({
      code: "NOT_FOUND",
      reason: "eval_parent_deleted",
      message: "Suite run not found",
    });
    f.set(undefined, deleted);
    const watch = f.client.watchQuery(query, {});
    watch.onUpdate(() => {});
    expect(() => watch.localQueryResult()).toThrow();
    expect(reportCaught).not.toHaveBeenCalled();
  });
  it("isolates reporting failures without swallowing consumer exceptions", () => {
    const f = fixture();
    f.set(undefined, failure);
    vi.mocked(reportCaught).mockImplementation(() => {
      throw new Error("telemetry down");
    });
    const watch = f.client.watchQuery(query, {});
    const consumerError = new Error("consumer");
    expect(() =>
      watch.onUpdate(() => {
        throw consumerError;
      }),
    ).not.toThrow();
    expect(() => f.update()).toThrow(consumerError);
    expect(() => watch.localQueryResult()).toThrow(failure);
  });
  it("installs once and does not leak validation arguments", () => {
    const f = fixture();
    traceConvexQueries(f.client, "https://test.convex.cloud");
    f.set(undefined, new Error("Validation failed: SECRET"));
    f.client.watchQuery(query, { token: "SECRET" }).onUpdate(() => {});
    expect(reportCaught).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportCaught).mock.calls[0][0]).toMatchObject({
      message: "[CONVEX Q(scenarios:listScenarios)] Query failed",
    });
  });
});
