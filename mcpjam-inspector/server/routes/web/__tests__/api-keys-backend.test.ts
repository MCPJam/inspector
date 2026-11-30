import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebTestApp, expectJson } from "./helpers/test-app.js";
import {
  createWorkosKeyBinding,
  lookupWorkosKeyBinding,
} from "../../../services/workos-key-bindings.js";
import { resolveUserByExternalId } from "../../../services/identity.js";
import { resolveApiKeyReadiness } from "../../../services/organizations.js";
import { setRevokedSessionCacheForTests } from "../../../services/revoked-session-cache.js";

/**
 * The API keys screen forwarded to the backend's `/web/api-keys` routes,
 * which hold the WorkOS key: the caller's own keys, and the organization
 * views (mint eligibility, the inventory and an admin's revoke). The
 * in-Inspector path these replace is covered in `api-keys.test.ts`; here it
 * must only run when the switch is off or the backend lacks the routes.
 */

vi.mock("../../../services/authkit-jwt.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    verifyAuthKitToken: vi
      .fn()
      .mockResolvedValue({ sub: "user_session_1", orgId: undefined }),
  };
});

vi.mock("../../../services/workos-key-bindings.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    lookupWorkosKeyBinding: vi.fn().mockResolvedValue(null),
    createWorkosKeyBinding: vi.fn().mockResolvedValue(undefined),
    removeWorkosKeyBinding: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../../../services/organizations.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return { ...actual, resolveApiKeyReadiness: vi.fn() };
});

vi.mock("../../../services/identity.js", async (importOriginal) => {
  const actual = await importOriginal<object>();
  return {
    ...actual,
    resolveUserByExternalId: vi
      .fn()
      .mockResolvedValue({ _id: "mcpjam_user_1" }),
  };
});

const BACKEND = "https://backend.test";
const SESSION = "Bearer session-jwt";

type Call = {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
};

/**
 * Answers backend requests with `backend` and WorkOS requests with an empty
 * key list, recording every request in order.
 */
function stubNetwork(backend: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (new URL(url).origin === BACKEND) return backend();
      return Response.json({ data: [], list_metadata: { after: null } });
    }),
  );
  return calls;
}

const backendCalls = (calls: Call[]) =>
  calls.filter((call) => new URL(call.url).origin === BACKEND);
const describeCalls = (calls: Call[]) =>
  calls.map((call) => `${call.method} ${call.url}`);
const workosCalls = (calls: Call[]) =>
  calls.filter((call) => new URL(call.url).origin === "https://api.workos.com");

function request(
  app: ReturnType<typeof createWebTestApp>["app"],
  method: "GET" | "POST" | "DELETE",
  path = "/api/web/api-keys",
  body?: unknown,
  authorization = SESSION,
) {
  return app.request(path, {
    method,
    headers: {
      Authorization: authorization,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

describe("API keys through the backend", () => {
  const { app } = createWebTestApp();

  beforeEach(() => {
    setRevokedSessionCacheForTests(null);
    vi.stubEnv("MCPJAM_API_KEYS_VIA_BACKEND", "true");
    vi.stubEnv("CONVEX_HTTP_URL", BACKEND);
    vi.stubEnv("WORKOS_API_KEY", "sk_test_admin");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-service-token");
    vi.mocked(createWorkosKeyBinding).mockClear();
    vi.mocked(lookupWorkosKeyBinding).mockReset().mockResolvedValue(null);
    vi.mocked(resolveUserByExternalId).mockClear();
    vi.mocked(resolveApiKeyReadiness).mockReset().mockResolvedValue({
      ready: true,
      workosOrganizationId: "org_workos_1",
      mintAllowed: true,
      mintMinimumRole: "admin",
    });
  });

  afterEach(() => {
    setRevokedSessionCacheForTests(undefined);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("mints with the caller's own bearer and answers with the backend's body", async () => {
    const created = {
      object: "api_key",
      id: "api_key_1",
      name: "CI key",
      value: "sk_test_created_once",
      expires_at: "2027-01-01T00:00:00.000Z",
    };
    const calls = stubNetwork(() => Response.json(created));

    const { status, data } = await expectJson(
      await request(app, "POST", undefined, {
        name: "CI key",
        organizationId: "org_convex_1",
        expiresInDays: 30,
      }),
    );

    expect(status).toBe(200);
    expect(data).toEqual(created);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe(`${BACKEND}/web/api-keys`);
    expect(call.method).toBe("POST");
    expect(call.headers.get("authorization")).toBe(SESSION);
    // The backend takes the user from the bearer; the Inspector names no one.
    expect(call.headers.get("x-inspector-service-token")).toBeNull();
    expect(call.headers.get("x-mcpjam-acting-as")).toBeNull();
    expect(call.body).toEqual({
      name: "CI key",
      organizationId: "org_convex_1",
      expiresInDays: 30,
    });
    expect(createWorkosKeyBinding).not.toHaveBeenCalled();
  });

  it("lists and revokes the caller's keys through the backend", async () => {
    const items = [{ id: "api_key_1", name: "a", organizationId: null }];
    const listCalls = stubNetwork(() => Response.json({ items }));
    const listed = await expectJson(await request(app, "GET"));
    expect(listed).toEqual({ status: 200, data: { items } });
    expect(listCalls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BACKEND}/web/api-keys`,
    ]);

    const revokeCalls = stubNetwork(() => Response.json({ ok: true }));
    const revoked = await expectJson(
      await request(app, "DELETE", "/api/web/api-keys/api_key%2F1"),
    );
    expect(revoked).toEqual({ status: 200, data: { ok: true } });
    expect(revokeCalls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `DELETE ${BACKEND}/web/api-keys?keyId=api_key%2F1`,
    ]);
    expect(revokeCalls[0].headers.get("authorization")).toBe(SESSION);
  });

  it("passes the backend's refusals through with their status, code and details", async () => {
    stubNetwork(() =>
      Response.json(
        { code: "CONFLICT", message: "Already bound (API key not created)" },
        { status: 409 },
      ),
    );
    const conflict = await expectJson(
      await request(app, "POST", undefined, {
        name: "x",
        organizationId: "org_convex_1",
      }),
    );
    // The route's error mapper decorates it as it does every refusal here.
    expect(conflict.status).toBe(409);
    expect(conflict.data).toMatchObject({
      code: "CONFLICT",
      message: "Already bound (API key not created)",
    });

    stubNetwork(() =>
      Response.json(
        { code: "RATE_LIMITED", message: "Slow down" },
        { status: 429 },
      ),
    );
    const limited = await expectJson(await request(app, "GET"));
    expect(limited.status).toBe(429);
    expect(limited.data).toMatchObject({
      code: "RATE_LIMITED",
      message: "Slow down",
    });

    const errors = [{ field: "name", code: "name is invalid" }];
    stubNetwork(() =>
      Response.json(
        {
          code: "INTERNAL_ERROR",
          message: "Validation failed",
          details: { workosErrors: errors },
        },
        { status: 500 },
      ),
    );
    const failed = await expectJson(
      await request(app, "POST", undefined, {
        name: "x",
        organizationId: "org_convex_1",
      }),
    );
    expect(failed.status).toBe(500);
    expect(failed.data).toMatchObject({
      code: "INTERNAL_ERROR",
      details: { workosErrors: errors },
    });
  });

  it("takes the backend's 404 on a key that isn't the caller's own as final", async () => {
    // The backend has already tried the organization admin path for it.
    const calls = stubNetwork(() =>
      Response.json(
        { code: "NOT_FOUND", message: "API key not found" },
        { status: 404 },
      ),
    );

    const { status, data } = await expectJson(
      await request(app, "DELETE", "/api/web/api-keys/api_key_theirs"),
    );

    expect(status).toBe(404);
    expect(data).toMatchObject({
      code: "NOT_FOUND",
      message: "API key not found",
    });
    expect(lookupWorkosKeyBinding).not.toHaveBeenCalled();
    expect(describeCalls(calls)).toEqual([
      `DELETE ${BACKEND}/web/api-keys?keyId=api_key_theirs`,
    ]);
  });

  it("uses the in-Inspector path when the backend lacks the routes", async () => {
    const calls = stubNetwork(
      () =>
        new Response("No HttpAction routed for /web/api-keys", {
          status: 404,
        }),
    );

    const { status, data } = await expectJson(await request(app, "GET"));

    expect(status).toBe(200);
    expect(data).toEqual({ items: [] });
    expect(backendCalls(calls)).toHaveLength(1);
    expect(workosCalls(calls)).toHaveLength(1);
    expect(workosCalls(calls)[0].headers.get("authorization")).toBe(
      "Bearer sk_test_admin",
    );
  });

  it("never mints in the Inspector after a 404 that isn't Convex's missing route", async () => {
    // A proxy's page or JSON, which can come after the backend has minted.
    for (const notFound of [
      () => new Response("<html>404 Not Found</html>", { status: 404 }),
      () => Response.json({ error: "Not Found" }, { status: 404 }),
    ]) {
      const calls = stubNetwork(notFound);
      const minted = await expectJson(
        await request(app, "POST", undefined, {
          name: "x",
          organizationId: "org_convex_1",
        }),
      );
      expect(minted.status).toBe(502);
      expect(minted.data).toMatchObject({ code: "SERVER_UNREACHABLE" });
      expect(workosCalls(calls)).toEqual([]);
    }
    expect(createWorkosKeyBinding).not.toHaveBeenCalled();
  });

  it("keeps the backend's success status", async () => {
    stubNetwork(() => Response.json({ id: "api_key_1" }, { status: 201 }));
    const created = await request(app, "POST", undefined, {
      name: "x",
      organizationId: "org_convex_1",
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: "api_key_1" });
  });

  it("uses the in-Inspector path while the switch is off", async () => {
    vi.stubEnv("MCPJAM_API_KEYS_VIA_BACKEND", "");
    const calls = stubNetwork(() => Response.json({ items: ["unexpected"] }));

    const { status, data } = await expectJson(await request(app, "GET"));

    expect(status).toBe(200);
    expect(data).toEqual({ items: [] });
    expect(backendCalls(calls)).toEqual([]);
  });

  it("never falls back after the backend was reached, so a mint can't run twice", async () => {
    const unreachable = stubNetwork(() => {
      throw new TypeError("fetch failed");
    });
    const failed = await expectJson(
      await request(app, "POST", undefined, {
        name: "x",
        organizationId: "org_convex_1",
      }),
    );
    expect(failed.status).toBe(502);
    expect(failed.data).toMatchObject({ code: "SERVER_UNREACHABLE" });
    expect(workosCalls(unreachable)).toEqual([]);

    const broken = stubNetwork(
      () => new Response("upstream error", { status: 503 }),
    );
    const garbled = await expectJson(
      await request(app, "POST", undefined, {
        name: "x",
        organizationId: "org_convex_1",
      }),
    );
    expect(garbled.status).toBe(502);
    expect(workosCalls(broken)).toEqual([]);
    expect(createWorkosKeyBinding).not.toHaveBeenCalled();
  });

  it("still refuses API keys and malformed bodies before the backend", async () => {
    const calls = stubNetwork(() => Response.json({ items: [] }));

    const key = await request(
      app,
      "GET",
      undefined,
      undefined,
      "Bearer sk_live_123",
    );
    expect(key.status).toBe(403);

    const invalid = await request(app, "POST", undefined, {
      name: "",
      organizationId: "org_convex_1",
    });
    expect(invalid.status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe("Organization API key views through the backend", () => {
  const { app } = createWebTestApp();

  beforeEach(() => {
    setRevokedSessionCacheForTests(null);
    vi.stubEnv("MCPJAM_API_KEYS_VIA_BACKEND", "true");
    vi.stubEnv("CONVEX_HTTP_URL", BACKEND);
    vi.stubEnv("WORKOS_API_KEY", "sk_test_admin");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-service-token");
    vi.mocked(lookupWorkosKeyBinding).mockReset().mockResolvedValue(null);
    vi.mocked(resolveUserByExternalId).mockClear();
    vi.mocked(resolveApiKeyReadiness).mockReset().mockResolvedValue({
      ready: true,
      workosOrganizationId: "org_workos_1",
      mintAllowed: false,
      mintMinimumRole: "admin",
    });
  });

  afterEach(() => {
    setRevokedSessionCacheForTests(undefined);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** The caller's own bearer, and nothing that names a user for it. */
  function expectOwnBearerOnly(calls: Call[]) {
    for (const call of calls) {
      expect(call.headers.get("authorization")).toBe(SESSION);
      expect(call.headers.get("x-inspector-service-token")).toBeNull();
      expect(call.headers.get("x-mcpjam-acting-as")).toBeNull();
    }
  }

  it("asks the backend whether the caller may create keys in an organization", async () => {
    const eligibility = { mintAllowed: false, mintMinimumRole: "admin" };
    const calls = stubNetwork(() => Response.json(eligibility));

    const answer = await expectJson(
      await request(
        app,
        "GET",
        "/api/web/api-keys/mint-eligibility?organizationId=org%2F1",
      ),
    );

    expect(answer).toEqual({ status: 200, data: eligibility });
    expect(describeCalls(calls)).toEqual([
      `GET ${BACKEND}/web/api-keys/mint-eligibility?organizationId=org%2F1`,
    ]);
    expectOwnBearerOnly(calls);
    // Nothing on the service credential: no readiness read, no user lookup.
    expect(resolveApiKeyReadiness).not.toHaveBeenCalled();
    expect(resolveUserByExternalId).not.toHaveBeenCalled();
  });

  it("gets the organization's inventory from the backend at both of its paths", async () => {
    const inventory = {
      items: [{ id: "api_key_1", organizationId: "org_1", owner: null }],
      truncated: false,
    };
    for (const path of [
      "/api/web/api-keys/organization/org_1",
      "/api/web/api-keys?organizationId=org_1",
    ]) {
      const calls = stubNetwork(() => Response.json(inventory));

      const answer = await expectJson(await request(app, "GET", path));

      expect(answer, path).toEqual({ status: 200, data: inventory });
      expect(describeCalls(calls), path).toEqual([
        `GET ${BACKEND}/web/api-keys/organization?organizationId=org_1`,
      ]);
      expectOwnBearerOnly(calls);
    }
    expect(resolveUserByExternalId).not.toHaveBeenCalled();
    expect(lookupWorkosKeyBinding).not.toHaveBeenCalled();
  });

  it("revokes an organization's key through the backend", async () => {
    const calls = stubNetwork(() =>
      Response.json({ ok: true, alreadyRevoked: false }),
    );

    const answer = await expectJson(
      await request(
        app,
        "DELETE",
        "/api/web/api-keys/organization/org_1/key_1",
      ),
    );

    expect(answer).toEqual({
      status: 200,
      data: { ok: true, alreadyRevoked: false },
    });
    expect(describeCalls(calls)).toEqual([
      `DELETE ${BACKEND}/web/api-keys/organization?organizationId=org_1&keyId=key_1`,
    ]);
    expectOwnBearerOnly(calls);
    expect(workosCalls(calls)).toEqual([]);
  });

  it("passes the backend's refusals through", async () => {
    stubNetwork(() =>
      Response.json(
        {
          code: "FORBIDDEN",
          message: "Only organization owners and admins can view API keys.",
        },
        { status: 403 },
      ),
    );
    const refused = await expectJson(
      await request(app, "GET", "/api/web/api-keys/organization/org_1"),
    );
    expect(refused.status).toBe(403);
    expect(refused.data).toMatchObject({
      code: "FORBIDDEN",
      message: "Only organization owners and admins can view API keys.",
    });

    const calls = stubNetwork(() =>
      Response.json(
        { code: "NOT_FOUND", message: "API key not found" },
        { status: 404 },
      ),
    );
    const missing = await expectJson(
      await request(
        app,
        "DELETE",
        "/api/web/api-keys/organization/org_1/key_1",
      ),
    );
    expect(missing.status).toBe(404);
    expect(workosCalls(calls)).toEqual([]);
  });

  it("uses the in-Inspector path when the backend lacks the organization routes", async () => {
    const calls = stubNetwork(
      () =>
        new Response(
          "No HttpAction routed for /web/api-keys/mint-eligibility",
          { status: 404 },
        ),
    );

    const answer = await expectJson(
      await request(
        app,
        "GET",
        "/api/web/api-keys/mint-eligibility?organizationId=org_1",
      ),
    );

    expect(answer).toEqual({
      status: 200,
      data: { mintAllowed: false, mintMinimumRole: "admin" },
    });
    expect(backendCalls(calls)).toHaveLength(1);
    expect(resolveApiKeyReadiness).toHaveBeenCalledWith(
      "org_1",
      "mcpjam_user_1",
    );
  });

  it("uses the in-Inspector path while the switch is off", async () => {
    vi.stubEnv("MCPJAM_API_KEYS_VIA_BACKEND", "");
    const calls = stubNetwork(() => Response.json({ unexpected: true }));

    const answer = await expectJson(
      await request(
        app,
        "GET",
        "/api/web/api-keys/mint-eligibility?organizationId=org_1",
      ),
    );

    expect(answer.status).toBe(200);
    expect(backendCalls(calls)).toEqual([]);
    expect(resolveApiKeyReadiness).toHaveBeenCalled();
  });

  it("refuses a blank organization id before the backend", async () => {
    const calls = stubNetwork(() => Response.json({ unexpected: true }));
    for (const path of [
      "/api/web/api-keys/mint-eligibility?organizationId=%20",
      "/api/web/api-keys?organizationId=",
    ]) {
      const response = await request(app, "GET", path);
      expect(response.status, path).toBe(400);
    }
    expect(calls).toEqual([]);
  });
});
