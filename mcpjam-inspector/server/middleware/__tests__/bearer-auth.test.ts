/**
 * Bearer Auth Middleware Tests
 *
 * Focus: the `sk_` (WorkOS API key) branch — the security-critical new code.
 * Covers:
 *   - missing / wrong-format bearer → 401
 *   - `sk_` invalid → 401
 *   - `sk_` valid + bound → next() runs with identity AND org context set
 *   - `sk_` valid but NO org binding → 401 UNAUTHORIZED (details.reason ORPHANED_KEY)
 *   - binding lookup throws → 500
 *   - request-local memoization (validate called once per request)
 *   - per-key rate limit triggers 429 after burst
 *   - cross-key rate limit isolation
 *
 * WorkOS SDK, identity, and binding helpers are mocked at module level.
 */

import "../../test/support/legacy-api-key-backend.js";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Hono } from "hono";

// Mocks must be available to the `vi.mock` factories, which vitest hoists
// above the imports. `vi.hoisted` is the supported way to initialize the mock
// fns before those factories run (a plain `const fooMock = vi.fn()` lands in
// the temporal dead zone when the factory executes at import time).
const {
  validateApiKeyMock,
  resolveUserByExternalIdMock,
  lookupWorkosKeyBindingMock,
} = vi.hoisted(() => ({
  validateApiKeyMock: vi.fn(),
  resolveUserByExternalIdMock: vi.fn(),
  lookupWorkosKeyBindingMock: vi.fn(),
}));

vi.mock("../../services/workos-client.js", () => ({
  getWorkOSClient: () => ({
    apiKeys: { createValidation: validateApiKeyMock },
  }),
}));

vi.mock("../../services/identity.js", () => ({
  resolveUserByExternalId: resolveUserByExternalIdMock,
}));

vi.mock("../../services/workos-key-bindings.js", () => ({
  lookupWorkosKeyBinding: lookupWorkosKeyBindingMock,
}));

// Guest validation must always reject for these tests — only the sk_ branch is
// exercised. The real guest validator does network calls we don't want here.
vi.mock("../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: vi.fn(async () => ({
    valid: false,
    reason: "not_guest",
  })),
}));

import {
  bearerAuthMiddleware,
  resetWorkOSRateLimitForTests,
} from "../bearer-auth.js";
import { logger } from "../../utils/logger.js";

function createApp(): Hono {
  const app = new Hono();
  app.use("*", bearerAuthMiddleware);
  app.get("/test", (c) =>
    c.json({
      ok: true,
      authMethod: c.get("authMethod") ?? null,
      workosApiKeyId: c.get("workosApiKeyId") ?? null,
      workosUserId: c.get("workosUserId") ?? null,
      mcpjamUserId: c.get("mcpjamUserId") ?? null,
      mcpjamOrganizationId: c.get("mcpjamOrganizationId") ?? null,
    })
  );
  return app;
}

beforeEach(() => {
  validateApiKeyMock.mockReset();
  resolveUserByExternalIdMock.mockReset();
  lookupWorkosKeyBindingMock.mockReset();
  // Default: every valid key is bound to an org. Orphaned-key tests override.
  lookupWorkosKeyBindingMock.mockResolvedValue({
    mcpjamOrganizationId: "org_default",
  });
  resetWorkOSRateLimitForTests();
});

describe("bearerAuthMiddleware — header gate", () => {
  it("rejects requests without an Authorization header", async () => {
    const res = await createApp().request("/test");
    expect(res.status).toBe(401);
  });

  it("rejects requests where the header isn't Bearer-prefixed", async () => {
    const res = await createApp().request("/test", {
      headers: { authorization: "Basic abc" },
    });
    expect(res.status).toBe(401);
  });
});

describe("bearerAuthMiddleware — sk_ keys on a self-hosted server", () => {
  it("answers hosted-only, not 'Invalid API key', when this server cannot validate keys", async () => {
    vi.stubEnv("WORKOS_API_KEY", "");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
    // What `getWorkOSClient()` does without the admin key.
    validateApiKeyMock.mockRejectedValueOnce(
      new Error("WORKOS_API_KEY is not set"),
    );
    try {
      const res = await createApp().request("/test", {
        headers: { authorization: "Bearer sk_self_hosted" },
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({
        code: "FEATURE_NOT_SUPPORTED",
        details: { reason: "FEATURE_REQUIRES_HOSTED" },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a validation failure a 401 when this server has its own WorkOS admin key", async () => {
    vi.stubEnv("WORKOS_API_KEY", "sk_admin");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
    // A WorkOS outage, not a missing configuration.
    validateApiKeyMock.mockRejectedValueOnce(new Error("WorkOS unavailable"));
    try {
      const res = await createApp().request("/test", {
        headers: { authorization: "Bearer sk_during_outage" },
      });
      expect(res.status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("answers hosted-only when the key validates but the user lookup needs the missing credential", async () => {
    vi.stubEnv("WORKOS_API_KEY", "sk_admin");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "key_1", owner: { id: "user_1" } },
    });
    const { ServiceCredentialUnavailableError } =
      await import("../../services/service-credential.js");
    resolveUserByExternalIdMock.mockRejectedValueOnce(
      new ServiceCredentialUnavailableError("Identity lookup"),
    );
    try {
      const res = await createApp().request("/test", {
        headers: { authorization: "Bearer sk_valid_key" },
      });
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({
        details: { reason: "FEATURE_REQUIRES_HOSTED" },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("bearerAuthMiddleware — sk_ WorkOS API key branch", () => {
  it("returns 401 when WorkOS marks the key as invalid", async () => {
    validateApiKeyMock.mockResolvedValueOnce({ apiKey: null });

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_invalid_value" },
    });

    expect(res.status).toBe(401);
    const body = (await res.json()) as { code?: string; message?: string };
    expect(body.code).toBe("UNAUTHORIZED");
    expect(body.message).toMatch(/Invalid API key/i);
    expect(validateApiKeyMock).toHaveBeenCalledTimes(1);
    expect(resolveUserByExternalIdMock).not.toHaveBeenCalled();
  });

  it("returns 401 when WorkOS validates but the MCPJam user is unknown", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_x", owner: { id: "user_x" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce(null);

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_valid_but_unknown" },
    });

    expect(res.status).toBe(401);
    const body = (await res.json()) as { message?: string };
    expect(body.message).toMatch(/Unknown user/i);
  });

  it("returns 403 without delegating when the key's owner is suspended", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_suspended", owner: { id: "user_suspended" } },
    });
    const { ErrorCode, WebRouteError } =
      await import("../../routes/web/errors.js");
    resolveUserByExternalIdMock.mockRejectedValueOnce(
      new WebRouteError(
        403,
        ErrorCode.FORBIDDEN,
        "This account is suspended. Contact support.",
        { reason: "ACCOUNT_SUSPENDED" },
      ),
    );

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_suspended_owner" },
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      code: "FORBIDDEN",
      message: "This account is suspended. Contact support.",
      details: { reason: "ACCOUNT_SUSPENDED" },
    });
    expect(lookupWorkosKeyBindingMock).not.toHaveBeenCalled();
  });

  it("sets identity AND org context and calls next() on a valid, bound sk_ key", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_42", owner: { id: "user_42" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({
      _id: "mcpjam_user_42",
    });
    lookupWorkosKeyBindingMock.mockResolvedValueOnce({
      mcpjamOrganizationId: "org_42",
    });

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_live_abc" },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.authMethod).toBe("workos_api_key");
    expect(body.workosApiKeyId).toBe("api_key_42");
    expect(body.workosUserId).toBe("user_42");
    expect(body.mcpjamUserId).toBe("mcpjam_user_42");
    // The org the key is bound to — what gets forwarded as
    // `x-mcpjam-acting-in-org`.
    expect(body.mcpjamOrganizationId).toBe("org_42");
    expect(lookupWorkosKeyBindingMock).toHaveBeenCalledWith("api_key_42");
  });

  it("puts the bound org on the request LOG context, not just the request vars", async () => {
    // `/api/v1/*` rows reached Axiom with no `orgId` at all, which structurally
    // disabled the error-class-spike monitor's "affects >= 3 organizations"
    // rule for the whole public API: the rule cannot fire on a field that is
    // never populated, so an error class spiking across every customer counted
    // as one org forever. This is the only place the API-key path knows the org.
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_log", owner: { id: "user_log" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({
      _id: "mcpjam_user_log",
    });
    const orgId = "orglog".padEnd(32, "0");
    lookupWorkosKeyBindingMock.mockResolvedValueOnce({
      mcpjamOrganizationId: orgId,
    });

    const app = new Hono();
    // Stand in for `requestLogContextMiddleware`, which seeds the context this
    // merges into — `setRequestLogContext` no-ops when there is none, so the
    // seed is what makes the assertion meaningful rather than vacuous.
    app.use("*", async (c, next) => {
      c.set("requestLogContext", {
        event: "http.request.completed",
        timestamp: new Date().toISOString(),
        environment: "test",
        release: null,
        component: "http",
        requestId: "req_log",
        route: "pending",
        method: "GET",
        authType: "unknown",
      } as never);
      await next();
    });
    app.use("*", bearerAuthMiddleware);
    app.get("/test", (c) =>
      c.json({
        orgId:
          (c.get("requestLogContext") as { orgId?: string })?.orgId ?? null,
      })
    );

    const res = await app.request("/test", {
      headers: { authorization: "Bearer sk_live_log" },
    });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { orgId: unknown }).orgId).toBe(orgId);
  });

  it("returns 401 UNAUTHORIZED with details.reason ORPHANED_KEY when the key has no org binding", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_orphan", owner: { id: "user_orphan" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({ _id: "mcpjam_user" });
    // 404 from the backend → null → orphaned.
    lookupWorkosKeyBindingMock.mockResolvedValueOnce(null);

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_orphan" },
    });

    expect(res.status).toBe(401);
    const body = (await res.json()) as {
      code?: string;
      message?: string;
      details?: { reason?: string };
    };
    // Stays within the v1 contract's error-code union; the orphaned-key
    // specifics live in the opaque `details` bag, not a new wire code.
    expect(body.code).toBe("UNAUTHORIZED");
    expect(body.details?.reason).toBe("ORPHANED_KEY");
    expect(body.message).toMatch(/not bound to an organization/i);
  });

  it("returns 401 with details.reason EXPIRED_KEY once the binding's expiry has passed", async () => {
    // WorkOS is given the same expiry and normally refuses the key first; this
    // is MCPJam's own record, so expiry holds even if WorkOS did not.
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_expired", owner: { id: "user_expired" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({ _id: "mcpjam_user" });
    lookupWorkosKeyBindingMock.mockResolvedValueOnce({
      mcpjamOrganizationId: "org_expired",
      expiresAt: Date.now() - 1_000,
    });

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_expired" },
    });

    expect(res.status).toBe(401);
    const body = (await res.json()) as {
      code?: string;
      message?: string;
      details?: { reason?: string };
    };
    expect(body.code).toBe("UNAUTHORIZED");
    expect(body.details?.reason).toBe("EXPIRED_KEY");
    expect(body.message).toMatch(/expired/i);
  });

  it("admits a key whose binding expiry is still ahead", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_fresh", owner: { id: "user_fresh" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({ _id: "mcpjam_user" });
    lookupWorkosKeyBindingMock.mockResolvedValueOnce({
      mcpjamOrganizationId: "org_fresh",
      expiresAt: Date.now() + 60_000,
    });

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_fresh" },
    });

    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { mcpjamOrganizationId: unknown })
        .mcpjamOrganizationId,
    ).toBe("org_fresh");
  });

  it("admits a key minted before expiry existed — no retroactive expiry", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_legacy", owner: { id: "user_legacy" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({ _id: "mcpjam_user" });
    lookupWorkosKeyBindingMock.mockResolvedValueOnce({
      mcpjamOrganizationId: "org_legacy",
      expiresAt: null,
    });

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_legacy" },
    });

    expect(res.status).toBe(200);
  });

  it("returns 500 when the org binding lookup throws", async () => {
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_err", owner: { id: "user_err" } },
    });
    resolveUserByExternalIdMock.mockResolvedValueOnce({ _id: "mcpjam_user" });
    lookupWorkosKeyBindingMock.mockRejectedValueOnce(new Error("backend down"));

    const res = await createApp().request("/test", {
      headers: { authorization: "Bearer sk_err" },
    });

    expect(res.status).toBe(500);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("INTERNAL_ERROR");
  });

  it("hands the user lookup's thrown Error to logger.error, not the context object", async () => {
    // Sentry captures logger.error's second argument. Passing the context
    // there captured a plain object as "Error: Error" with no throw-site stack
    // (INSPECTOR-HONO-3R).
    const errorLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    validateApiKeyMock.mockResolvedValueOnce({
      apiKey: { id: "api_key_lookup", owner: { id: "user_lookup" } },
    });
    const thrown = new Error("convex unreachable");
    resolveUserByExternalIdMock.mockRejectedValueOnce(thrown);

    try {
      const res = await createApp().request("/test", {
        headers: { authorization: "Bearer sk_lookup" },
      });

      expect(res.status).toBe(500);
      expect(errorLog).toHaveBeenCalledWith(
        "Failed to resolve MCPJam user from WorkOS externalId",
        thrown,
        { workosUserId: "user_lookup" },
      );
    } finally {
      errorLog.mockRestore();
    }
  });
});

describe("bearerAuthMiddleware — per-key rate limit", () => {
  it("admits at least 10 burst requests for the same key, then rejects with 429", async () => {
    validateApiKeyMock.mockResolvedValue({
      apiKey: { id: "api_key_burst", owner: { id: "user_burst" } },
    });
    resolveUserByExternalIdMock.mockResolvedValue({ _id: "mcpjam_user_burst" });

    const app = createApp();
    const ok: number[] = [];
    let throttled = 0;
    let lastThrottledStatus = 0;
    for (let i = 0; i < 12; i++) {
      const res = await app.request("/test", {
        headers: { authorization: "Bearer sk_burst" },
      });
      if (res.status === 200) {
        ok.push(i);
      } else {
        throttled++;
        lastThrottledStatus = res.status;
      }
    }
    expect(ok.length).toBeGreaterThanOrEqual(10);
    expect(throttled).toBeGreaterThanOrEqual(1);
    expect(lastThrottledStatus).toBe(429);
  });

  it("names the key's owner for usage analytics on the 429 and the orphaned-key 401", async () => {
    // The request-log middleware reads `analyticsUserId` after the response;
    // these refusals return before `workosUserId` is set.
    validateApiKeyMock.mockResolvedValue({
      apiKey: { id: "api_key_counted", owner: { id: "user_counted" } },
    });
    resolveUserByExternalIdMock.mockResolvedValue({ _id: "mcpjam_user_counted" });
    const seen: Array<[number, unknown, unknown]> = [];
    const app = new Hono();
    app.use("*", async (c, next) => {
      await next();
      seen.push([c.res.status, c.get("analyticsUserId"), c.get("workosUserId")]);
    });
    app.use("*", bearerAuthMiddleware);
    app.get("/test", (c) => c.json({ ok: true }));

    for (let i = 0; i < 12; i++) {
      await app.request("/test", {
        headers: { authorization: "Bearer sk_counted" },
      });
    }
    lookupWorkosKeyBindingMock.mockResolvedValue(null);
    resetWorkOSRateLimitForTests();
    await app.request("/test", {
      headers: { authorization: "Bearer sk_counted" },
    });

    const refused = seen.filter(([status]) => status !== 200);
    expect(refused.map(([status]) => status)).toContain(429);
    expect(refused.at(-1)![0]).toBe(401);
    for (const [, analyticsUserId, workosUserId] of refused) {
      expect(analyticsUserId).toBe("user_counted");
      // Attribution only: the refused request is still unauthenticated.
      expect(workosUserId).toBeUndefined();
    }
  });

  it("isolates rate-limit buckets per WorkOS key id", async () => {
    // Bucket A — drain it
    validateApiKeyMock.mockImplementation(async ({ value }) => ({
      apiKey: {
        id: value === "sk_a" ? "api_key_a" : "api_key_b",
        owner: { id: value === "sk_a" ? "user_a" : "user_b" },
      },
    }));
    resolveUserByExternalIdMock.mockResolvedValue({ _id: "mcpjam_user" });

    const app = createApp();
    for (let i = 0; i < 11; i++) {
      await app.request("/test", {
        headers: { authorization: "Bearer sk_a" },
      });
    }
    // Now sk_b should still succeed (separate bucket)
    const res = await app.request("/test", {
      headers: { authorization: "Bearer sk_b" },
    });
    expect(res.status).toBe(200);
  });
});

describe("bearerAuthMiddleware — request-local memoization", () => {
  it("only invokes WorkOS validate + binding lookup once per request even when bearer-auth runs multiple times", async () => {
    validateApiKeyMock.mockResolvedValue({
      apiKey: { id: "api_key_memo", owner: { id: "user_memo" } },
    });
    resolveUserByExternalIdMock.mockResolvedValue({ _id: "mcpjam_user_memo" });
    lookupWorkosKeyBindingMock.mockResolvedValue({
      mcpjamOrganizationId: "org_memo",
    });

    // Simulate the real wiring: bearer-auth on a parent router AND on a
    // sub-router (as `/api/web/api-keys/*` does explicitly).
    const app = new Hono();
    app.use("*", bearerAuthMiddleware);
    app.use("*", bearerAuthMiddleware);
    app.get("/double", (c) => c.json({ ok: true }));

    const res = await app.request("/double", {
      headers: { authorization: "Bearer sk_memo" },
    });

    expect(res.status).toBe(200);
    expect(validateApiKeyMock).toHaveBeenCalledTimes(1);
    expect(lookupWorkosKeyBindingMock).toHaveBeenCalledTimes(1);
  });
  /**
   * `credentialPresented` is what lets the 4xx storm monitor tell a customer
   * outage apart from background noise. A scan walks the public API with no
   * `Authorization` header and produces hundreds of correct 401s; without this
   * label those are indistinguishable from 401s where somebody's key failed.
   */
  const seedLogContext = (app: Hono, sink: { ctx: unknown }) => {
    app.use("*", async (c, next) => {
      c.set("requestLogContext", {
        event: "http.request.completed",
        timestamp: new Date().toISOString(),
        environment: "test",
        release: null,
        component: "http",
        requestId: "req_cred",
        route: "pending",
        method: "GET",
        authType: "unknown",
      } as never);
      await next();
      // Runs AFTER the middleware short-circuits, which is the only way to
      // observe the context on a request that never reached a handler.
      sink.ctx = c.get("requestLogContext");
    });
  };

  it("labels a 401 with credentialPresented false when no bearer was sent", async () => {
    const sink: { ctx: unknown } = { ctx: null };
    const app = new Hono();
    seedLogContext(app, sink);
    app.use("*", bearerAuthMiddleware);
    app.get("/test", (c) => c.json({ ok: true }));

    const res = await app.request("/test");

    expect(res.status).toBe(401);
    expect((sink.ctx as { credentialPresented?: boolean }).credentialPresented).toBe(
      false
    );
  });

  it("labels a rejected credential with credentialPresented true", async () => {
    // An invalid key is a caller whose credential FAILED — the class the
    // monitor must keep counting, unlike the no-header case above.
    validateApiKeyMock.mockResolvedValueOnce({ apiKey: null });

    const sink: { ctx: unknown } = { ctx: null };
    const app = new Hono();
    seedLogContext(app, sink);
    app.use("*", bearerAuthMiddleware);
    app.get("/test", (c) => c.json({ ok: true }));

    const res = await app.request("/test", {
      headers: { authorization: "Bearer sk_bad" },
    });

    expect(res.status).toBe(401);
    expect((sink.ctx as { credentialPresented?: boolean }).credentialPresented).toBe(
      true
    );
  });
});
