import "../../../test/support/legacy-api-key-backend.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

/**
 * GET /v1/me/features: which gated features are on for the caller. The
 * backend query is mocked; these tests pin the union, the delegated clamp, and
 * that guests are turned away before anything is read.
 */

const {
  validateGuestTokenMock,
  convexQueryMock,
  validateApiKeyMock,
  resolveUserByExternalIdMock,
  lookupWorkosKeyBindingMock,
} = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
  convexQueryMock: vi.fn(),
  validateApiKeyMock: vi.fn(),
  resolveUserByExternalIdMock: vi.fn(),
  lookupWorkosKeyBindingMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

// WorkOS API-key middleware seams — the `sk_` path only.
vi.mock("../../../services/workos-client.js", () => ({
  getWorkOSClient: () => ({
    apiKeys: { createValidation: validateApiKeyMock },
  }),
}));

vi.mock("../../../services/identity.js", () => ({
  resolveUserByExternalId: resolveUserByExternalIdMock,
}));

vi.mock("../../../services/workos-key-bindings.js", () => ({
  lookupWorkosKeyBinding: lookupWorkosKeyBindingMock,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
    };
  }),
}));

import v1Routes from "../index.js";

function makeApp(): Hono {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app;
}

function request(token: string): Promise<Response> {
  return Promise.resolve(
    makeApp().request("/api/v1/me/features", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    }),
  );
}

/** A delegated mint the `sk_` path can complete. */
function stubDelegatedMint(): void {
  process.env.INSPECTOR_SERVICE_TOKEN = "svc_token";
  validateApiKeyMock.mockResolvedValue({
    apiKey: { id: "key_1", owner: { id: "workos_user_1" } },
  });
  resolveUserByExternalIdMock.mockResolvedValue({ _id: "convex_user_1" });
  global.fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          ok: true,
          token: "delegated-jwt",
          expiresAt: Date.now() + 2 * 60 * 60 * 1000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  ) as typeof fetch;
}

describe("GET /v1/me/features", () => {
  const originalEnv = {
    CONVEX_URL: process.env.CONVEX_URL,
    CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL,
    INSPECTOR_SERVICE_TOKEN: process.env.INSPECTOR_SERVICE_TOKEN,
  };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_URL = "https://convex.example.com";
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value) process.env[key] = value;
      else delete process.env[key];
    }
  });

  it("lists each organization's features and their union", async () => {
    convexQueryMock.mockResolvedValue({
      organizations: [
        { organizationId: "org_a", enabled: ["mock-servers", "skills"] },
        { organizationId: "org_b", enabled: ["skills"] },
      ],
    });

    const res = await request("jwt-session-token");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: ["mock-servers", "skills"],
      organizations: [
        { organizationId: "org_a", enabled: ["mock-servers", "skills"] },
        { organizationId: "org_b", enabled: ["skills"] },
      ],
    });
  });

  it("clamps an org-scoped API key to its own organization", async () => {
    // The backend clamps too. This pins the Inspector's own clamp, so a
    // backend that skipped it still can't show a sibling organization's betas.
    convexQueryMock.mockResolvedValue({
      organizations: [
        { organizationId: "org_a", enabled: ["skills"] },
        { organizationId: "org_b", enabled: ["mock-servers"] },
      ],
    });
    stubDelegatedMint();
    lookupWorkosKeyBindingMock.mockResolvedValue({
      mcpjamOrganizationId: "org_a",
    });

    const res = await request("sk_live_secret");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      enabled: ["skills"],
      organizations: [{ organizationId: "org_a", enabled: ["skills"] }],
    });
  });

  it("drops malformed rows and keys, and reads a null answer as nothing on", async () => {
    convexQueryMock.mockResolvedValueOnce({
      organizations: [
        { organizationId: "org_a", enabled: ["skills", 7] },
        { organizationId: 9, enabled: ["mock-servers"] },
        null,
      ],
    });
    const res = await request("jwt-session-token");
    expect(await res.json()).toEqual({
      enabled: ["skills"],
      organizations: [{ organizationId: "org_a", enabled: ["skills"] }],
    });

    convexQueryMock.mockResolvedValueOnce(null);
    const empty = await request("jwt-session-token");
    expect(await empty.json()).toEqual({ enabled: [], organizations: [] });
  });

  it("does not leak the upstream error message when the query fails", async () => {
    convexQueryMock.mockRejectedValue(
      new Error(
        "CONVEX Q(featureAvailability:getMyFeatures): secret internals",
      ),
    );

    const res = await request("jwt-session-token");
    expect(res.status).toBeGreaterThanOrEqual(500);
    const raw = await res.text();
    expect(raw).not.toContain("secret internals");
  });

  it("rejects guests before reading anything", async () => {
    validateGuestTokenMock.mockResolvedValue({
      valid: true,
      guestId: "guest_1",
    });

    const res = await request("guest-token");
    expect(res.status).toBe(401);
    expect(convexQueryMock).not.toHaveBeenCalled();
  });
});
