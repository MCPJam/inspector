/**
 * Guest Session Client Module Tests
 *
 * Cookie-backed guest sessions: the JWT lives only in module memory and
 * the persistent identity is the HttpOnly cookie owned by the backend.
 * Tests cover memory caching, credentials passthrough, lookup_only,
 * legacy localStorage migration (one-time), force refresh, and
 * deduplication.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const LEGACY_STORAGE_KEY = "mcpjam_guest_session_v1";

describe("guest-session module", () => {
  let guestSession: typeof import("../guest-session");

  beforeEach(async () => {
    vi.resetModules();
    vi.mocked(global.fetch).mockReset();
    localStorage.clear();
    vi.mocked(localStorage.getItem).mockClear();
    vi.mocked(localStorage.setItem).mockClear();
    vi.mocked(localStorage.removeItem).mockClear();
    guestSession = await import("../guest-session");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("getOrCreateGuestSession", () => {
    it("requests with credentials:include and lookup_or_create body", async () => {
      const mockSession = {
        guestId: "guest-1",
        token: "token-1",
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      };

      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve(mockSession),
      } as Response);

      const session = await guestSession.getOrCreateGuestSession();
      expect(session).toEqual(mockSession);
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/web/guest-session",
        expect.objectContaining({
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "lookup_or_create" }),
        }),
      );
    });

    it("never persists session to localStorage", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "g",
            token: "t",
            expiresAt: Date.now() + 60_000,
          }),
      } as Response);

      await guestSession.getOrCreateGuestSession();
      expect(localStorage.setItem).not.toHaveBeenCalled();
    });

    it("returns the in-memory session on subsequent calls without re-fetching", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "g",
            token: "memory-token",
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          }),
      } as Response);

      const a = await guestSession.getOrCreateGuestSession();
      const b = await guestSession.getOrCreateGuestSession();
      expect(a).toEqual(b);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("refetches when within 5-minute expiry buffer", async () => {
      const frozen = 1_700_000_000_000;
      vi.useFakeTimers({ now: frozen });

      vi.mocked(global.fetch)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              guestId: "g1",
              token: "almost-expired",
              expiresAt: frozen + 4 * 60 * 1000,
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              guestId: "g2",
              token: "fresh",
              expiresAt: frozen + 24 * 60 * 60 * 1000,
            }),
        } as Response);

      await guestSession.getOrCreateGuestSession();
      const second = await guestSession.getOrCreateGuestSession();
      expect(second?.token).toBe("fresh");
      expect(global.fetch).toHaveBeenCalledTimes(2);

      vi.useRealTimers();
    });

    it("returns null on non-ok response", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
      } as Response);

      const session = await guestSession.getOrCreateGuestSession();
      expect(session).toBeNull();
    });

    it("stops minting after a 429 refusal until retry-after elapses, and exposes the refusal", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: {
          get: (name: string) => (name === "retry-after" ? "600" : null),
        },
      } as unknown as Response);

      expect(guestSession.getGuestSessionRefusal()).toBeNull();
      const first = await guestSession.getOrCreateGuestSession();
      expect(first).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);

      const refusal = guestSession.getGuestSessionRefusal();
      expect(refusal).not.toBeNull();
      expect(refusal!.until).toBeGreaterThan(Date.now() + 500_000);
      expect(refusal!.reason).toBe("rate_limited");

      // Deterministic for the window: no second request.
      const second = await guestSession.getOrCreateGuestSession();
      expect(second).toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("records a guest-access-disabled 403 as a refusal and stops asking", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: { get: () => null },
        json: async () => ({
          code: "GUEST_ACCESS_DISABLED",
          message: "Guest access is off on this deployment. Sign in to continue.",
        }),
      } as unknown as Response);

      await expect(
        guestSession.getOrCreateGuestSessionOrThrow(),
      ).resolves.toBeNull();
      expect(guestSession.getGuestSessionRefusal()?.reason).toBe(
        "guest_access_disabled",
      );

      await expect(guestSession.forceRefreshGuestSessionOrThrow()).resolves.toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("recognises the refusal from its header without reading the body", async () => {
      const json = vi.fn(() => new Promise(() => {}));
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: {
          get: (name: string) =>
            name === "x-mcpjam-guest-refusal" ? "GUEST_ACCESS_DISABLED" : null,
        },
        json,
      } as unknown as Response);

      await expect(
        guestSession.getOrCreateGuestSessionOrThrow(),
      ).resolves.toBeNull();
      expect(guestSession.getGuestSessionRefusal()?.reason).toBe(
        "guest_access_disabled",
      );
      expect(json).not.toHaveBeenCalled();
    });

    it("still throws on a revoked-guest 403 so the ladder retries", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: { get: () => null },
        json: async () => ({ code: "FORBIDDEN", message: "Guest session revoked." }),
      } as unknown as Response);

      await expect(guestSession.getOrCreateGuestSessionOrThrow()).rejects.toThrow(
        /403/,
      );
      expect(guestSession.getGuestSessionRefusal()).toBeNull();
    });

    it("clears the refusal and notifies subscribers when retry-after elapses", async () => {
      vi.useFakeTimers();
      try {
        const listener = vi.fn();
        guestSession.subscribeGuestSessionChanges(listener);
        vi.mocked(global.fetch).mockResolvedValue({
          ok: false,
          status: 429,
          statusText: "Too Many Requests",
          headers: {
            get: (name: string) => (name === "retry-after" ? "5" : null),
          },
        } as unknown as Response);
        await guestSession.getOrCreateGuestSession();
        expect(guestSession.getGuestSessionRefusal()).not.toBeNull();
        const callsAfterRefusal = listener.mock.calls.length;

        vi.advanceTimersByTime(5_000);

        expect(guestSession.getGuestSessionRefusal()).toBeNull();
        expect(listener.mock.calls.length).toBeGreaterThan(callsAfterRefusal);
      } finally {
        vi.useRealTimers();
      }
    });

    it("notifies subscribers when a refusal is recorded", async () => {
      const listener = vi.fn();
      guestSession.subscribeGuestSessionChanges(listener);
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: { get: () => null },
      } as unknown as Response);
      await guestSession.getOrCreateGuestSession();
      expect(listener).toHaveBeenCalled();
    });

    it("returns null on network error", async () => {
      vi.mocked(global.fetch).mockRejectedValue(new Error("network"));
      const session = await guestSession.getOrCreateGuestSession();
      expect(session).toBeNull();
    });

    it("deduplicates concurrent calls", async () => {
      vi.mocked(global.fetch).mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  ok: true,
                  status: 200,
                  json: () =>
                    Promise.resolve({
                      guestId: "dedup",
                      token: "dedup-token",
                      expiresAt: Date.now() + 60_000,
                    }),
                } as Response),
              5,
            );
          }),
      );

      const [a, b, c] = await Promise.all([
        guestSession.getOrCreateGuestSession(),
        guestSession.getOrCreateGuestSession(),
        guestSession.getOrCreateGuestSession(),
      ]);
      expect(a).toEqual(b);
      expect(b).toEqual(c);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  // The auth retry ladder uses these so it can report WHY a mint failed. The
  // swallowing wrappers above must keep returning null for everyone else.
  describe("throwing variants", () => {
    const unavailable = {
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
    } as Response;
    const refused = (retryAfterSeconds: number) =>
      new Response(null, {
        status: 429,
        statusText: "Too Many Requests",
        headers: { "Retry-After": String(retryAfterSeconds) },
      });

    it("rejects with the real cause and status on a non-ok response", async () => {
      vi.mocked(global.fetch).mockResolvedValue(unavailable);

      const error = await guestSession
        .getOrCreateGuestSessionOrThrow()
        .catch((e: unknown) => e);
      expect((error as Error).message).toBe(
        "guest-session request failed: 503 Service Unavailable",
      );
      expect((error as { status?: number }).status).toBe(503);
    });

    it("rejects without a status on a network error, keeping what fetch threw as the cause", async () => {
      const thrown = new TypeError("offline");
      vi.mocked(global.fetch).mockRejectedValue(thrown);

      const error = await guestSession
        .getOrCreateGuestSessionOrThrow()
        .catch((e: unknown) => e);
      expect((error as Error).name).toBe("GuestSessionRequestError");
      expect((error as Error).message).toBe("offline");
      expect((error as { status?: number }).status).toBeUndefined();
      expect((error as Error).cause).toBe(thrown);
    });

    it("resolves null on a 429 refusal instead of throwing", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: {
          get: (name: string) => (name === "retry-after" ? "600" : null),
        },
      } as unknown as Response);

      await expect(
        guestSession.getOrCreateGuestSessionOrThrow(),
      ).resolves.toBeNull();
      expect(guestSession.getGuestSessionRefusal()).not.toBeNull();
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("force refresh resolves null on a 429 refusal and records it, like a mint", async () => {
      // A burst (several tabs falling back to guest at once, or a reconnect
      // storm) hits the per-IP limiter, and Convex's refetch goes through the
      // force-refresh path. A rethrown refusal would send the auth ladder into
      // the same 429 three more times and report it as a failure.
      vi.mocked(global.fetch).mockResolvedValue(refused(45));

      const before = Date.now();
      await expect(
        guestSession.forceRefreshGuestSessionOrThrow(),
      ).resolves.toBeNull();
      const refusal = guestSession.getGuestSessionRefusal();
      expect(refusal).not.toBeNull();
      expect(refusal!.until).toBeGreaterThanOrEqual(before + 45_000);
      expect(refusal!.until).toBeLessThan(before + 46_000);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it("force refresh does not request while a refusal stands", async () => {
      vi.mocked(global.fetch).mockResolvedValue(refused(45));
      await guestSession.getOrCreateGuestSessionOrThrow();
      vi.mocked(global.fetch).mockClear();

      await expect(
        guestSession.forceRefreshGuestSessionOrThrow(),
      ).resolves.toBeNull();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("force refresh rejects while its wrapper returns null", async () => {
      vi.mocked(global.fetch).mockResolvedValue(unavailable);

      const error = await guestSession
        .forceRefreshGuestSessionOrThrow()
        .catch((e: unknown) => e);
      expect((error as { status?: number }).status).toBe(503);
      await expect(guestSession.forceRefreshGuestSession()).resolves.toBeNull();
    });

    it("shares one failing request between a swallowing and a throwing caller", async () => {
      vi.mocked(global.fetch).mockResolvedValue(unavailable);

      const [swallowed, thrown] = await Promise.all([
        guestSession.getOrCreateGuestSession(),
        guestSession.getOrCreateGuestSessionOrThrow().catch((e: unknown) => e),
      ]);
      expect(swallowed).toBeNull();
      expect((thrown as { status?: number }).status).toBe(503);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    // On a self-hosted install the 503 is made by the local server, and its
    // body is the only place the reason for the failed relay shows up.
    describe("upstream failure details", () => {
      function unavailableWith(json: () => Promise<unknown>): Response {
        return { ...unavailable, json } as unknown as Response;
      }

      async function mintError() {
        return (await guestSession
          .getOrCreateGuestSessionOrThrow()
          .catch((e: unknown) => e)) as Error & {
          status?: number;
          upstreamFailure?: unknown;
        };
      }

      it("names the reason in the message and keeps the details", async () => {
        vi.mocked(global.fetch).mockResolvedValue(
          unavailableWith(async () => ({
            code: "INTERNAL_ERROR",
            details: { reason: "timeout" },
          })),
        );

        const error = await mintError();
        expect(error.message).toBe(
          "guest-session request failed: 503 Service Unavailable (timeout)",
        );
        expect(error.status).toBe(503);
        expect(error.upstreamFailure).toEqual({ reason: "timeout" });
      });

      it("adds the network code or upstream status to the reason", async () => {
        vi.mocked(global.fetch).mockResolvedValueOnce(
          unavailableWith(async () => ({
            details: { reason: "network", networkCode: "ENOTFOUND" },
          })),
        );
        expect((await mintError()).message).toBe(
          "guest-session request failed: 503 Service Unavailable (network ENOTFOUND)",
        );

        vi.mocked(global.fetch).mockResolvedValueOnce(
          unavailableWith(async () => ({
            details: { reason: "upstream_status", upstreamStatus: 522 },
          })),
        );
        expect((await mintError()).message).toBe(
          "guest-session request failed: 503 Service Unavailable (upstream_status 522)",
        );
      });

      it("keeps the plain message when the body has no usable details", async () => {
        const bodies: Array<() => Promise<unknown>> = [
          async () => ({ details: { reason: "made_up" } }),
          async () => ({ code: "INTERNAL_ERROR" }),
          () => Promise.reject(new SyntaxError("Unexpected token <")),
        ];
        for (const json of bodies) {
          vi.mocked(global.fetch).mockResolvedValueOnce(unavailableWith(json));
          const error = await mintError();
          expect(error.message).toBe(
            "guest-session request failed: 503 Service Unavailable",
          );
          expect(error.upstreamFailure).toBeUndefined();
        }
      });

      it("does not wait on a body that never arrives", async () => {
        vi.useFakeTimers();
        try {
          vi.mocked(global.fetch).mockResolvedValue(
            unavailableWith(() => new Promise(() => {})),
          );

          const pending = mintError();
          await vi.advanceTimersByTimeAsync(1000);
          const error = await pending;
          expect(error.message).toBe(
            "guest-session request failed: 503 Service Unavailable",
          );
          expect(error.upstreamFailure).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("401/403 refusal classification", () => {
      async function mintError() {
        return (await guestSession
          .getOrCreateGuestSessionOrThrow()
          .catch((e: unknown) => e)) as Error & {
          status?: number;
          refusalSource?: unknown;
        };
      }

      it("marks a local host-allowlist 403 as host_not_allowed", async () => {
        vi.mocked(global.fetch).mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: "Forbidden", code: "HOST_NOT_ALLOWED" }),
            { status: 403, statusText: "Forbidden" },
          ),
        );
        const error = await mintError();
        expect(error.status).toBe(403);
        expect(error.refusalSource).toBe("host_not_allowed");
      });

      it("marks a local origin-validation 403 as origin_not_allowed", async () => {
        vi.mocked(global.fetch).mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: "Forbidden", code: "ORIGIN_NOT_ALLOWED" }),
            { status: 403, statusText: "Forbidden" },
          ),
        );
        const error = await mintError();
        expect(error.status).toBe(403);
        expect(error.refusalSource).toBe("origin_not_allowed");
      });

      it("marks a revoked-guest 403 header as revoked", async () => {
        vi.mocked(global.fetch).mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              code: "FORBIDDEN",
              message: "Guest session revoked.",
            }),
            {
              status: 403,
              statusText: "Forbidden",
              headers: { "x-mcpjam-guest-refusal": "GUEST_SESSION_REVOKED" },
            },
          ),
        );
        const error = await mintError();
        expect(error.status).toBe(403);
        expect(error.refusalSource).toBe("revoked");
      });

      it("leaves bare 403 and bare 401 without a refusalSource", async () => {
        vi.mocked(global.fetch).mockResolvedValueOnce(
          new Response("<html>Forbidden by proxy</html>", {
            status: 403,
            statusText: "Forbidden",
          }),
        );
        const bare403 = await mintError();
        expect(bare403.status).toBe(403);
        expect(bare403.refusalSource).toBeUndefined();

        vi.mocked(global.fetch).mockResolvedValueOnce(
          new Response("Unauthorized", {
            status: 401,
            statusText: "Unauthorized",
          }),
        );
        const bare401 = await mintError();
        expect(bare401.status).toBe(401);
        expect(bare401.refusalSource).toBeUndefined();
      });
    });
  });

  describe("legacy migration", () => {
    it("forwards legacyToken from localStorage exactly once and deletes it after fetch", async () => {
      vi.mocked(localStorage.getItem).mockImplementation((key) =>
        key === LEGACY_STORAGE_KEY
          ? JSON.stringify({
              guestId: "legacy-id",
              token: "legacy-token",
              expiresAt: Date.now() - 1000,
            })
          : null,
      );

      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "legacy-id",
            token: "fresh",
            expiresAt: Date.now() + 60_000,
          }),
      } as Response);

      const a = await guestSession.getOrCreateGuestSession();
      expect(a?.token).toBe("fresh");
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/web/guest-session",
        expect.objectContaining({
          body: JSON.stringify({
            mode: "lookup_or_create",
            legacyToken: "legacy-token",
          }),
        }),
      );
      expect(localStorage.removeItem).toHaveBeenCalledWith(LEGACY_STORAGE_KEY);

      // Force a refetch to ensure legacy token isn't sent twice.
      vi.mocked(global.fetch).mockClear();
      await guestSession.forceRefreshGuestSession();
      const lastCall = vi.mocked(global.fetch).mock.calls.at(-1);
      expect(lastCall?.[1]?.body).toBe(
        JSON.stringify({ mode: "lookup_or_create" }),
      );
    });

    it("keeps legacy token when the migration fetch throws", async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(
        JSON.stringify({
          guestId: "legacy",
          token: "legacy-token",
          expiresAt: Date.now() - 1000,
        }),
      );
      vi.mocked(global.fetch).mockRejectedValue(new Error("offline"));

      await guestSession.getOrCreateGuestSession();
      expect(localStorage.removeItem).not.toHaveBeenCalledWith(
        LEGACY_STORAGE_KEY,
      );
    });

    it("keeps legacy token when the migration fetch returns 503", async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(
        JSON.stringify({
          guestId: "legacy",
          token: "legacy-token",
          expiresAt: Date.now() - 1000,
        }),
      );
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
      } as Response);

      await guestSession.getOrCreateGuestSession();
      expect(localStorage.removeItem).not.toHaveBeenCalledWith(
        LEGACY_STORAGE_KEY,
      );
    });

    it("keeps legacy token when the migration response body is malformed", async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(
        JSON.stringify({
          guestId: "legacy",
          token: "legacy-token",
          expiresAt: Date.now() - 1000,
        }),
      );
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ guestId: "legacy" }),
      } as Response);

      await guestSession.getOrCreateGuestSession();
      expect(localStorage.removeItem).not.toHaveBeenCalledWith(
        LEGACY_STORAGE_KEY,
      );
    });

    it("retries legacy migration after a transient failure and deletes after success", async () => {
      vi.mocked(localStorage.getItem).mockReturnValue(
        JSON.stringify({
          guestId: "legacy",
          token: "legacy-token",
          expiresAt: Date.now() - 1000,
        }),
      );
      vi.mocked(global.fetch)
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              guestId: "legacy",
              token: "fresh",
              expiresAt: Date.now() + 60_000,
            }),
        } as Response);

      const first = await guestSession.getOrCreateGuestSession();
      expect(first).toBeNull();
      expect(localStorage.removeItem).not.toHaveBeenCalledWith(
        LEGACY_STORAGE_KEY,
      );

      const second = await guestSession.getOrCreateGuestSession();
      expect(second?.token).toBe("fresh");
      expect(global.fetch).toHaveBeenCalledTimes(2);
      for (const call of vi.mocked(global.fetch).mock.calls) {
        expect(call[1]?.body).toBe(
          JSON.stringify({
            mode: "lookup_or_create",
            legacyToken: "legacy-token",
          }),
        );
      }
      expect(localStorage.removeItem).toHaveBeenCalledWith(LEGACY_STORAGE_KEY);
    });
  });

  describe("getExistingGuestBearerToken (lookup_only)", () => {
    it("sends mode:lookup_only and returns null on 204", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 204,
        statusText: "No Content",
      } as Response);

      const token = await guestSession.getExistingGuestBearerToken();
      expect(token).toBeNull();
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/web/guest-session",
        expect.objectContaining({
          credentials: "include",
          body: JSON.stringify({ mode: "lookup_only" }),
        }),
      );
    });

    it("returns existing cached token without re-fetching", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "g",
            token: "cached-token",
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          }),
      } as Response);

      await guestSession.getOrCreateGuestSession();
      vi.mocked(global.fetch).mockClear();

      const token = await guestSession.getExistingGuestBearerToken();
      expect(token).toBe("cached-token");
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });

  describe("revokeGuestSessionAndCookie", () => {
    // After a promotion, ensureUser has already revoked the guest's rows, so
    // the backend answers `revoked: false` while still expiring the cookie.
    it("reports success on a 2xx even when no row was left to revoke", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ revoked: false }),
      } as Response);

      await expect(guestSession.revokeGuestSessionAndCookie()).resolves.toBe(
        true,
      );
    });

    it("reports failure when the revoke request fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(global.fetch).mockRejectedValue(
        new TypeError("Failed to fetch"),
      );

      await expect(guestSession.revokeGuestSessionAndCookie()).resolves.toBe(
        false,
      );
    });
  });

  describe("clearGuestActivation", () => {
    it("clears only the marker of the given guest", () => {
      guestSession.markGuestActivated("guest-new");

      guestSession.clearGuestActivation("guest-old");
      expect(guestSession.getActivatedGuestId()).toBe("guest-new");

      guestSession.clearGuestActivation("guest-new");
      expect(guestSession.getActivatedGuestId()).toBeNull();
    });
  });

  describe("getExistingGuestId", () => {
    it("returns null when the server confirms there is no guest", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 204,
        statusText: "No Content",
      } as Response);

      await expect(guestSession.getExistingGuestId()).resolves.toBeNull();
    });

    it("returns null when the server names the cookie's guest as revoked", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: {
          get: (name: string) =>
            name === "x-mcpjam-guest-refusal" ? "GUEST_SESSION_REVOKED" : null,
        },
        json: async () => ({
          code: "FORBIDDEN",
          message: "Guest session revoked.",
        }),
      } as unknown as Response);

      await expect(guestSession.getExistingGuestId()).resolves.toBeNull();
    });

    // An edge or WAF 403 says nothing about the guest behind the cookie.
    it("throws on a 403 that does not name a revoke", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: { get: () => null },
        json: async () => ({}),
      } as unknown as Response);

      await expect(guestSession.getExistingGuestId()).rejects.toThrow(/403/);
    });

    it("returns null when guest access is turned off", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: {
          get: (name: string) =>
            name === "x-mcpjam-guest-refusal" ? "GUEST_ACCESS_DISABLED" : null,
        },
        json: async () => ({}),
      } as unknown as Response);

      await expect(guestSession.getExistingGuestId()).resolves.toBeNull();
    });

    it("throws on a server failure so callers can keep the activation marker", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        headers: { get: () => null },
        json: async () => ({}),
      } as unknown as Response);

      await expect(guestSession.getExistingGuestId()).rejects.toThrow(/503/);
    });

    it("throws on a failed lookup so callers can keep the activation marker", async () => {
      vi.mocked(global.fetch).mockRejectedValue(new TypeError("Failed to fetch"));

      await expect(guestSession.getExistingGuestId()).rejects.toThrow(
        "Failed to fetch",
      );
    });

    it("returns the guestId of the looked-up session", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "guest-1",
            token: "token-1",
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          }),
      } as Response);

      await expect(guestSession.getExistingGuestId()).resolves.toBe("guest-1");
    });
  });

  describe("forceRefreshGuestSession", () => {
    it("clears in-memory cache and re-requests with credentials", async () => {
      vi.mocked(global.fetch)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              guestId: "g",
              token: "stale",
              expiresAt: Date.now() + 24 * 60 * 60 * 1000,
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              guestId: "g",
              token: "fresh",
              expiresAt: Date.now() + 24 * 60 * 60 * 1000,
            }),
        } as Response);

      await guestSession.getOrCreateGuestSession();
      const refreshed = await guestSession.forceRefreshGuestSession();
      expect(refreshed).toBe("fresh");
      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(global.fetch).toHaveBeenLastCalledWith(
        "/api/web/guest-session",
        expect.objectContaining({ credentials: "include" }),
      );
    });

    it("dedupes concurrent force-refresh calls", async () => {
      vi.mocked(global.fetch).mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  ok: true,
                  status: 200,
                  json: () =>
                    Promise.resolve({
                      guestId: "g",
                      token: "fresh",
                      expiresAt: Date.now() + 60_000,
                    }),
                } as Response),
              5,
            ),
          ),
      );

      const [a, b] = await Promise.all([
        guestSession.forceRefreshGuestSession(),
        guestSession.forceRefreshGuestSession(),
      ]);
      expect(a).toBe("fresh");
      expect(b).toBe("fresh");
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("getCachedGuestId", () => {
    it("names a guest whose session is inside the expiry buffer until a clear", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "g",
            token: "t",
            expiresAt: Date.now() + 60_000,
          }),
      } as Response);

      await guestSession.getOrCreateGuestSession();
      expect(guestSession.getCachedGuestSession()).toBeNull();
      expect(guestSession.getCachedGuestId()).toBe("g");

      guestSession.clearGuestSession();
      expect(guestSession.getCachedGuestId()).toBeNull();
    });
  });

  describe("hasCachedGuestSession", () => {
    it("is true for a session cached without a guestId and false after a clear", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ token: "t", expiresAt: Date.now() + 60 * 60_000 }),
      } as Response);

      await guestSession.getOrCreateGuestSession();
      expect(guestSession.getCachedGuestId()).toBeNull();
      expect(guestSession.hasCachedGuestSession()).toBe(true);

      guestSession.clearGuestSession();
      expect(guestSession.hasCachedGuestSession()).toBe(false);
    });
  });

  describe("clearGuestSession", () => {
    it("drops only the in-memory cache, no localStorage call needed", async () => {
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "g",
            token: "memory",
            expiresAt: Date.now() + 60_000,
          }),
      } as Response);

      await guestSession.getOrCreateGuestSession();
      guestSession.clearGuestSession();
      expect(localStorage.removeItem).not.toHaveBeenCalledWith(
        LEGACY_STORAGE_KEY,
      );
    });
  });

  describe("generation guard", () => {
    it("does not resurrect cachedSession when a stale fetch resolves after clearGuestSession", async () => {
      let resolveFetch: (value: Response) => void = () => {};
      vi.mocked(global.fetch).mockImplementation(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );

      const pending = guestSession.getOrCreateGuestSession();
      // Clear before the in-flight request resolves.
      guestSession.clearGuestSession();
      // Now resolve the original request with what would have been a valid
      // session — the stale generation should prevent it from landing in
      // the cache.
      resolveFetch({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "stale",
            token: "stale-token",
            expiresAt: Date.now() + 60_000,
          }),
      } as Response);
      await pending;

      // Subsequent lookup must not return the resurrected stale token.
      vi.mocked(global.fetch).mockReset();
      vi.mocked(global.fetch).mockResolvedValue({
        ok: true,
        status: 204,
        statusText: "No Content",
      } as Response);
      const token = await guestSession.getExistingGuestBearerToken();
      expect(token).toBeNull();
    });

    it("does not resurrect cachedSession after forceRefreshGuestSession", async () => {
      // Prime an in-flight lookup_or_create whose response is delayed.
      let resolveStale: (value: Response) => void = () => {};
      vi.mocked(global.fetch).mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveStale = resolve;
          }),
      );
      const stalePending = guestSession.getOrCreateGuestSession();

      // Refresh fires a new fetch that resolves immediately with a fresh
      // token. The stale fetch is still pending.
      vi.mocked(global.fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "fresh",
            token: "fresh-token",
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          }),
      } as Response);
      const refreshed = await guestSession.forceRefreshGuestSession();
      expect(refreshed).toBe("fresh-token");

      // Now resolve the stale request — its session must not overwrite
      // the freshly refreshed cache.
      resolveStale({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            guestId: "stale",
            token: "stale-token",
            expiresAt: Date.now() + 60_000,
          }),
      } as Response);
      await stalePending;

      const token = await guestSession.getGuestBearerToken();
      expect(token).toBe("fresh-token");
    });
  });
});
