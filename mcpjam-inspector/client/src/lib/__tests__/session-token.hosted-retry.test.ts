/**
 * authFetch Hosted 401 Retry Tests
 *
 * Tests that authFetch automatically refreshes the guest token
 * and retries once when a 401 is received in hosted mode.
 */

import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { itWithClock } from "@/test/clock";
import { webPost } from "@/lib/apis/web/base";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/config", () => ({
  HOSTED_MODE: true,
}));

const { trackMock } = vi.hoisted(() => ({ trackMock: vi.fn() }));
vi.mock("@/lib/analytics", () => ({
  track: trackMock,
}));

vi.mock("@/lib/guest-session", () => ({
  getGuestBearerToken: vi.fn(),
  forceRefreshGuestSession: vi.fn(),
}));

vi.mock("@/lib/apis/web/context", async () => {
  const actual = await vi.importActual<typeof import("@/lib/apis/web/context")>(
    "@/lib/apis/web/context",
  );
  return {
    ...actual,
    getApiAuthorizationHeader: vi.fn(),
    resetTokenCache: vi.fn(),
    shouldRetryApiAuth401: vi.fn(),
  };
});

import { authFetch } from "../session-token";
import { forceRefreshGuestSession } from "@/lib/guest-session";
import {
  getApiAuthorizationHeader,
  resetTokenCache,
  shouldRetryApiAuth401,
} from "@/lib/apis/web/context";

describe("authFetch hosted 401 retry", () => {
  beforeEach(() => {
    vi.mocked(getApiAuthorizationHeader).mockReset();
    vi.mocked(resetTokenCache).mockReset();
    vi.mocked(forceRefreshGuestSession).mockReset();
    vi.mocked(shouldRetryApiAuth401).mockReturnValue(true);
    vi.mocked(global.fetch).mockReset();
    trackMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("redeems guest-permitted links with the guest bearer in one request", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValue(
      "Bearer guest-token",
    );
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          scenarioId: "guest-scenario",
          bootstrap: { requiresSignIn: false, allowGuestAccess: true },
        }),
      ),
    );
    const response = await authFetch("/api/web/scenarios/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenarioToken: "guest-link" }),
    });
    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledOnce();
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/web/scenarios/redeem",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer guest-token",
        }),
      }),
    );
    expect(forceRefreshGuestSession).not.toHaveBeenCalled();
  });

  it("retries scenario bootstrap once with a refreshed guest token after a 401", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValueOnce(
      "Bearer stale-token",
    );
    vi.mocked(forceRefreshGuestSession).mockResolvedValue("fresh-token");

    vi.mocked(global.fetch)
      .mockResolvedValueOnce({ status: 401, ok: false } as Response)
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        json: () => Promise.resolve({ success: true }),
      } as Response);

    const response = await authFetch("/api/web/scenarios/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "scenario-token" }),
    });

    expect(response.status).toBe(200);
    expect(resetTokenCache).toHaveBeenCalledTimes(1);
    expect(forceRefreshGuestSession).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch).toHaveBeenNthCalledWith(
      2,
      "/api/web/scenarios/bootstrap",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer fresh-token",
        }),
      }),
    );
    expect(trackMock).toHaveBeenCalledWith("guest_refresh_success", {
      location: "auth_fetch",
      surface: "scenario",
      auth_mode: "guest",
      status: "success",
    });
  });

  it("returns 401 if retry also fails (no infinite loop)", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValueOnce(
      "Bearer stale-token",
    );
    vi.mocked(forceRefreshGuestSession).mockResolvedValue("still-bad-token");

    vi.mocked(global.fetch)
      .mockResolvedValueOnce({ status: 401, ok: false } as Response)
      .mockResolvedValueOnce({ status: 401, ok: false } as Response);

    const response = await authFetch("/api/web/test");

    expect(response.status).toBe(401);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("does not retry when 401 is flagged X-MCP-Auth-Required: oauth", async () => {
    // Resolver throws 401 when an OAuth-required server has no stored token.
    // That's the upstream MCP server demanding the user complete its OAuth
    // flow — refreshing the guest session would just hit the same 401.
    vi.mocked(getApiAuthorizationHeader).mockResolvedValueOnce(
      "Bearer fine-token",
    );

    vi.mocked(global.fetch).mockResolvedValueOnce({
      status: 401,
      ok: false,
      headers: new Headers({ "X-MCP-Auth-Required": "oauth" }),
    } as unknown as Response);

    const response = await authFetch("/api/mcp/connect", { method: "POST" });

    expect(response.status).toBe(401);
    expect(resetTokenCache).not.toHaveBeenCalled();
    expect(forceRefreshGuestSession).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry on non-401 errors", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValue("Bearer some-token");

    vi.mocked(global.fetch).mockResolvedValueOnce({
      status: 500,
      ok: false,
    } as Response);

    const response = await authFetch("/api/web/test");

    expect(response.status).toBe(500);
    expect(resetTokenCache).not.toHaveBeenCalled();
    expect(forceRefreshGuestSession).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry when caller provided Authorization header", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValueOnce(
      "Bearer stale-token",
    );

    vi.mocked(global.fetch).mockResolvedValueOnce({
      status: 401,
      ok: false,
    } as Response);

    const response = await authFetch("/api/web/test", {
      headers: { Authorization: "Bearer caller-token" },
    });

    expect(response.status).toBe(401);
    expect(getApiAuthorizationHeader).not.toHaveBeenCalled();
    expect(resetTokenCache).not.toHaveBeenCalled();
    expect(forceRefreshGuestSession).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry when hosted auth is fully authenticated", async () => {
    vi.mocked(shouldRetryApiAuth401).mockReturnValue(false);
    vi.mocked(getApiAuthorizationHeader).mockResolvedValueOnce(
      "Bearer workos-token",
    );

    vi.mocked(global.fetch).mockResolvedValueOnce({
      status: 401,
      ok: false,
    } as Response);

    const response = await authFetch("/api/web/test");

    expect(response.status).toBe(401);
    expect(resetTokenCache).not.toHaveBeenCalled();
    expect(forceRefreshGuestSession).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("returns original 401 when forceRefresh returns null", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValueOnce(
      "Bearer stale-token",
    );
    vi.mocked(forceRefreshGuestSession).mockResolvedValue(null);

    vi.mocked(global.fetch).mockResolvedValueOnce({
      status: 401,
      ok: false,
    } as Response);

    const response = await authFetch("/api/web/scenarios/bootstrap");

    expect(response.status).toBe(401);
    expect(resetTokenCache).toHaveBeenCalledTimes(1);
    expect(forceRefreshGuestSession).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1); // no retry
    expect(trackMock).toHaveBeenCalledWith("guest_refresh_failure", {
      location: "auth_fetch",
      surface: "scenario",
      auth_mode: "guest",
      status: "failure",
      error_kind: "guest_refresh_unavailable",
    });
  });

  it("passes through successful responses without retry", async () => {
    vi.mocked(getApiAuthorizationHeader).mockResolvedValue("Bearer good-token");

    vi.mocked(global.fetch).mockResolvedValueOnce({
      status: 200,
      ok: true,
      json: () => Promise.resolve({ data: "ok" }),
    } as Response);

    const response = await authFetch("/api/web/test");

    expect(response.status).toBe(200);
    expect(resetTokenCache).not.toHaveBeenCalled();
    expect(forceRefreshGuestSession).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

itWithClock(
  "cancels only the caller waiting for a hosted bearer, including a retry",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const retry = draw.pick([false, true]);
        const outcome = draw.pick(["abort", "timeout", "ready", "success"]);
        const credential = deferred<string>();
        const credentials = vi.mocked(getApiAuthorizationHeader).mockReset();
        const send = vi.mocked(global.fetch).mockReset();
        const controller = new AbortController();
        const dispatch = vi.fn();
        if (retry) {
          credentials.mockResolvedValueOnce("Bearer first");
          send.mockResolvedValueOnce(
            Response.json(
              { code: "RATE_LIMITED" },
              { status: 429, headers: { "Retry-After": "0" } },
            ),
          );
        }
        credentials.mockReturnValueOnce(credential.promise);
        send.mockResolvedValueOnce(Response.json({ success: true }));
        const pending = webPost(
          "/api/web/servers/validate",
          {},
          {
            signal: controller.signal,
            onAttemptDispatch: dispatch,
          },
        );
        const settled = vi.fn();
        const observed = pending.then(settled, settled);
        await advance(10);
        expect(credentials).toHaveBeenCalledTimes(retry ? 2 : 1);
        const reason = new DOMException(
          "cancelled",
          outcome === "timeout" ? "TimeoutError" : "AbortError",
        );
        if (outcome === "ready") {
          // Header resolved, but authFetch has not resumed to send yet.
          credential.resolve("Bearer last");
          await Promise.resolve();
        }
        if (outcome !== "success") controller.abort(reason);
        await advance(0);
        const early = settled.mock.calls.length;
        if (outcome !== "ready") credential.resolve("Bearer last");
        await observed;
        const sent = outcome === "success";
        expect(send).toHaveBeenCalledTimes(Number(retry) + Number(sent));
        expect(early).toBe(sent ? 0 : 1);
        expect(settled).toHaveBeenCalledOnce();
        if (sent) {
          expect(settled).toHaveBeenCalledWith({ success: true });
          expect(send).toHaveBeenLastCalledWith(
            "/api/web/servers/validate",
            expect.objectContaining({
              headers: expect.objectContaining({
                Authorization: "Bearer last",
              }),
            }),
          );
        } else {
          expect(settled.mock.calls[0][0]).toBe(reason);
        }
        expect(dispatch.mock.calls.flat()).toEqual([
          ...(retry ? [false, true] : []),
          false,
          ...(sent ? [true] : []),
        ]);
        draw.saw(outcome);
        if (retry) draw.saw("retry");
      },
      { everyCase: true, maxCases: 8, maxMs: 1000 },
    );
    expect(cases).toBe(8);
    expect(saw).toEqual({
      abort: 2,
      timeout: 2,
      ready: 2,
      success: 2,
      retry: 4,
    });
  },
);

itWithClock(
  "stops one caller waiting on a shared guest refresh without cancelling its peer",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const outcome = draw.pick(["abort", "timeout", "ready", "complete"]);
        const token = draw.pick(["fresh", null]);
        const refresh = deferred<string | null>();
        const started = deferred<void>();
        const controller = new AbortController();
        const { signal } = controller;
        const add = vi.spyOn(signal, "addEventListener");
        const remove = vi.spyOn(signal, "removeEventListener");
        const credentials = vi.mocked(getApiAuthorizationHeader);
        credentials.mockReset().mockResolvedValue("Bearer first");
        vi.mocked(shouldRetryApiAuth401).mockReturnValue(true);
        const renew = vi.mocked(forceRefreshGuestSession);
        renew.mockReset().mockImplementation(() => {
          if (renew.mock.calls.length === 2) started.resolve();
          return refresh.promise;
        });
        const send = vi.mocked(global.fetch).mockReset();
        send.mockResolvedValueOnce(Response.json({}, { status: 401 }));
        send.mockResolvedValueOnce(Response.json({}, { status: 401 }));
        send.mockImplementation(async () => Response.json({ success: true }));
        const path = "/api/web/servers/validate";
        const settle = vi.fn();
        const request = authFetch(path, { signal }).then(settle, settle);
        const peer = authFetch(path);
        await started.promise;
        const reason = new DOMException(
          "cancelled",
          outcome === "timeout" ? "TimeoutError" : "AbortError",
        );
        if (outcome === "ready") {
          refresh.resolve(token);
          await Promise.resolve();
        }
        if (outcome !== "complete") controller.abort(reason);
        await advance(0);
        const early = settle.mock.calls.length;
        const removedBeforeRefresh = remove.mock.calls.length;
        if (outcome !== "ready") refresh.resolve(token);
        const [, other] = await Promise.all([request, peer]);
        expect(other.status).toBe(token ? 200 : 401);
        expect(settle).toHaveBeenCalledOnce();
        if (outcome === "complete") {
          expect(settle.mock.calls[0][0].status).toBe(other.status);
        } else {
          expect(early).toBe(1);
          expect(settle.mock.calls[0][0]).toBe(reason);
          expect(removedBeforeRefresh).toBe(add.mock.calls.length);
        }
        expect(send).toHaveBeenCalledTimes(
          2 + (token ? (outcome === "complete" ? 2 : 1) : 0),
        );
        expect(add.mock.calls.length).toBeGreaterThan(0);
        for (const [type, listener] of add.mock.calls) {
          if (type === "abort")
            expect(remove).toHaveBeenCalledWith("abort", listener);
        }
        add.mockRestore();
        remove.mockRestore();
        draw.saw(outcome);
        draw.saw(token ? "refreshed" : "refused");
      },
      { everyCase: true, maxCases: 8, maxMs: 1000 },
    );
    expect(cases).toBe(8);
    expect(saw).toEqual({
      abort: 2,
      timeout: 2,
      ready: 2,
      complete: 2,
      refreshed: 4,
      refused: 4,
    });
  },
);
