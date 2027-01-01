/**
 * A mock's authorization server on the hosted Inspector: the discovery
 * documents, the issuer endpoints passing through to the backend, the binding
 * cookie between authorize and consent, CORS, and the local Inspector's
 * refusal. The backend is a fetch that answers `/web/mock-auth/*` from a
 * table the test sets; every request it receives is kept.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const state = vi.hoisted(() => ({ hosted: true }));
vi.mock("../../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../config.js")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return state.hosted;
    },
  };
});
vi.mock("../../../middleware/bearer-auth.js", () => ({
  bearerAuthMiddleware: async (c: any, next: any) => {
    if (c.req.header("authorization") !== "Bearer jwt_ann") {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in" }, 401);
    }
    c.set("authMethod", "authkit_jwt");
    c.set("workosUserId", "ann");
    return next();
  },
}));
vi.mock("../auth.js", () => ({
  buildConvexAuthHeaders: (_c: unknown, bearer: string) => ({ Authorization: `Bearer ${bearer}` }),
  callerContextFromHono: (c: any) => ({ authMethod: c.get("authMethod"), workosUserId: c.get("workosUserId") }),
}));

import { resetMockDoorSourceLimitForTests, MOCK_DOOR_SOURCE_LIMIT } from "../../../middleware/mock-door-source-limit.js";
import { resetSignInDescriptorsForTests } from "../../../services/mock/sign-in-descriptor.js";
import { mountMockAuthEndpoints } from "../mock-auth.js";

const app = new Hono();
mountMockAuthEndpoints(app);
app.all("*", (c) => c.text("not a sign-in route", 418));

type Seen = { endpoint: string; headers: Record<string, string>; body: Record<string, any> };
let seen: Seen[];
let answers: Record<string, () => Response>;

const descriptor = {
  mockId: "m1",
  signIn: true,
  ask: "on-connect",
  challenge: "http",
  scopes: ["orders:read", "orders:write"],
  baseScopes: ["orders:read"],
  registration: { dynamic: true, clientIdMetadataDocuments: false, preregistered: false },
  tokens: { accessTokenSeconds: 3600, refreshTokens: true, refreshTokenDays: 30 },
};

beforeEach(() => {
  state.hosted = true;
  process.env.CONVEX_HTTP_URL = "https://backend.test";
  process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://app.test";
  seen = [];
  answers = {
    descriptor: () => Response.json(descriptor),
    register: () => Response.json({ client_id: "mcl_1", redirect_uris: ["https://client.test/cb"] }, { status: 201 }),
    authorize: () => Response.json({ status: "consent", requestId: "req1", bindingNonce: "nonce1", expiresAt: 1 }),
    "consent/read": () => Response.json({ client: { name: "Cursor" } }),
    "consent/decide": () => Response.json({ redirectTo: "https://client.test/cb?code=c1&state=s" }),
    token: () =>
      Response.json({ access_token: "at", token_type: "Bearer" }, { headers: { "cache-control": "no-store", pragma: "no-cache" } }),
    revoke: () => Response.json({}),
  };
  resetSignInDescriptorsForTests();
  resetMockDoorSourceLimitForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const endpoint = url.replace("https://backend.test/web/mock-auth/", "");
      seen.push({
        endpoint,
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: JSON.parse(String(init.body)),
      });
      return answers[endpoint]();
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MCPJAM_INSPECTOR_PUBLIC_URL;
});

const ISSUER = "/api/web/mock-auth/m1";
const form = (fields: Record<string, string>, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
  body: new URLSearchParams(fields).toString(),
});
const BINDING = /__Host-mcpjam-mock-auth-[0-9a-f]{16}=nonce1/;

/** Authorize, and the cookie it set, as the browser would send it back. */
async function authorize() {
  const response = await app.request(`${ISSUER}/authorize?client_id=mcl_1&state=s`);
  const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0];
  return { response, cookie };
}

describe("the discovery documents", () => {
  it("serves protected resource metadata for the mock's address, open to any origin", async () => {
    const response = await app.request("/.well-known/oauth-protected-resource/api/web/mock-mcp/m1", {
      headers: { origin: "https://claude.ai" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({
      resource: "https://app.test/api/web/mock-mcp/m1",
      authorization_servers: ["https://app.test/api/web/mock-auth/m1"],
      scopes_supported: ["orders:read", "orders:write"],
      bearer_methods_supported: ["header"],
    });
    expect(seen.map((s) => s.body)).toEqual([{ mockId: "m1" }]);
  });

  it("serves authorization server metadata with the revocation endpoint", async () => {
    const response = await app.request("/.well-known/oauth-authorization-server/api/web/mock-auth/m1");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.issuer).toBe("https://app.test/api/web/mock-auth/m1");
    expect(body.revocation_endpoint).toBe("https://app.test/api/web/mock-auth/m1/revoke");
    expect(body.registration_endpoint).toBe("https://app.test/api/web/mock-auth/m1/register");
    expect(body.client_id_metadata_document_supported).toBeUndefined();
  });

  it("serves each document only where the mock's metadata faults put it", async () => {
    const at = async (path: string) => (await app.request(`/.well-known/${path}`)).status;
    const prm = "oauth-protected-resource/api/web/mock-mcp/m1";
    const as = "oauth-authorization-server/api/web/mock-auth/m1";
    answers.descriptor = () => Response.json({ ...descriptor, faults: ["metadata-only-in-header", "authorization-server-moved"] });
    expect([await at(prm), await at(`${prm}?via=challenge`), await at(as), await at(`${as}/moved`)]).toEqual([404, 200, 404, 200]);
    const moved = (await (await app.request(`/.well-known/${as}/moved`)).json()) as { issuer: string };
    expect(moved.issuer).toBe("https://app.test/api/web/mock-auth/m1/moved");
    resetSignInDescriptorsForTests();
    answers.descriptor = () => Response.json({ ...descriptor, faults: ["no-resource-metadata"] });
    expect([await at(prm), await at(as), await at(`${as}/moved`)]).toEqual([404, 200, 404]);
  });

  it("answers 404 for a mock without sign-in, or with the flag off", async () => {
    answers.descriptor = () => Response.json({ mockId: "m1", signIn: false });
    const response = await app.request("/.well-known/oauth-protected-resource/api/web/mock-mcp/m1");
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toBe("not_found");
  });
});

describe("CORS", () => {
  it("answers a preflight for the token endpoint from any origin", async () => {
    const response = await app.request(`${ISSUER}/token`, {
      method: "OPTIONS",
      headers: {
        origin: "https://chatgpt.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toContain("POST");
    expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
    expect(seen).toHaveLength(0);
  });

  it("is not offered on consent, which only MCPJam's own page calls", async () => {
    const response = await app.request(`${ISSUER}/consent?request=req1`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.test", "access-control-request-method": "POST" },
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("registration", () => {
  it("passes the client's metadata through and relays the backend's answer", async () => {
    const response = await app.request(`${ISSUER}/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://chatgpt.com" },
      body: JSON.stringify({ redirect_uris: ["https://client.test/cb"], client_name: "Cursor" }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(seen[0]).toMatchObject({
      endpoint: "register",
      body: { mockId: "m1", metadata: { redirect_uris: ["https://client.test/cb"], client_name: "Cursor" } },
    });
  });

  it("relays a 404 when the flag is off for the mock's creator", async () => {
    answers.register = () =>
      Response.json({ error: "not_found", error_description: "No mock at this address asks for sign-in." }, { status: 404 });
    const response = await app.request(`${ISSUER}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(404);
  });
});

describe("authorize", () => {
  it("binds the browser with a __Host- cookie and sends it to the consent page", async () => {
    const { response } = await authorize();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/mock-consent?mock=m1&request=req1");
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(BINDING);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(seen[0].body).toEqual({ mockId: "m1", params: { client_id: "mcl_1", state: "s" } });
  });

  it("sends a parameter given twice as a list, for the backend to refuse", async () => {
    await app.request(`${ISSUER}/authorize?client_id=a&client_id=b`);
    expect(seen[0].body.params).toEqual({ client_id: ["a", "b"] });
  });

  it("redirects an error the backend sends back to the client", async () => {
    answers.authorize = () =>
      Response.json({ status: "redirect", location: "https://client.test/cb?error=invalid_scope&state=s" });
    const response = await app.request(`${ISSUER}/authorize?client_id=mcl_1`);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://client.test/cb?error=invalid_scope&state=s");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("never redirects on a redirect URI mismatch", async () => {
    answers.authorize = () =>
      Response.json(
        { status: "error", error: "invalid_redirect_uri", error_description: "The redirect URI isn't registered for this client." },
        { status: 400 },
      );
    const response = await app.request(`${ISSUER}/authorize?client_id=mcl_1&redirect_uri=https://evil.test/cb`);
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toContain("The redirect URI isn't registered for this client.");
  });
});

describe("consent", () => {
  it("reads the request with the person's bearer and the cookie's nonce", async () => {
    const { cookie } = await authorize();
    const response = await app.request(`${ISSUER}/consent?request=req1`, {
      headers: { authorization: "Bearer jwt_ann", cookie },
    });
    expect(response.status).toBe(200);
    const read = seen.find((s) => s.endpoint === "consent/read");
    expect(read?.body).toEqual({ mockId: "m1", requestId: "req1", bindingNonce: "nonce1" });
    expect(read?.headers.authorization).toBe("Bearer jwt_ann");
  });

  it("says another browser started the flow when the cookie is missing, without asking the backend", async () => {
    const response = await app.request(`${ISSUER}/consent?request=req1`, {
      headers: { authorization: "Bearer jwt_ann" },
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { details: { reason: string } }).details.reason).toBe("browser_mismatch");
    expect(seen).toHaveLength(0);
  });

  it("refuses a request with no MCPJam sign-in", async () => {
    const { cookie } = await authorize();
    const response = await app.request(`${ISSUER}/consent?request=req1`, { headers: { cookie } });
    expect(response.status).toBe(401);
  });

  it("posts the decision and returns where to send the browser, then clears the cookie", async () => {
    const { cookie } = await authorize();
    const response = await app.request(`${ISSUER}/consent`, {
      method: "POST",
      headers: { authorization: "Bearer jwt_ann", cookie, "content-type": "application/json" },
      body: JSON.stringify({ request: "req1", decision: "allow", identity: "test-user", realAccountId: "conn1" }),
    });
    expect(await response.json()).toEqual({ redirectTo: "https://client.test/cb?code=c1&state=s" });
    expect(response.headers.get("set-cookie")).toMatch(/^__Host-mcpjam-mock-auth-[0-9a-f]{16}=; Max-Age=0/);
    expect(seen.find((s) => s.endpoint === "consent/decide")?.body).toEqual({
      mockId: "m1",
      requestId: "req1",
      bindingNonce: "nonce1",
      decision: "allow",
      identity: "test-user",
      realAccountId: "conn1",
    });
  });
});

describe("token and revoke", () => {
  it("passes the form and the client's Basic credentials through, and keeps no-store", async () => {
    const response = await app.request(
      `${ISSUER}/token`,
      form({ grant_type: "authorization_code", code: "c1", code_verifier: "v" }, { authorization: "Basic Y2w6c2VjcmV0" }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("pragma")).toBe("no-cache");
    expect(seen.find((s) => s.endpoint === "token")).toMatchObject({
      endpoint: "token",
      body: {
        mockId: "m1",
        params: { grant_type: "authorization_code", code: "c1", code_verifier: "v" },
        authorization: "Basic Y2w6c2VjcmV0",
      },
    });
  });

  it("holds the token answer 20 seconds while slow-token is on, and never revocation", async () => {
    answers.descriptor = () => Response.json({ ...descriptor, faults: ["slow-token"] });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const pending = app.request(`${ISSUER}/token`, form({ grant_type: "refresh_token", refresh_token: "r" }));
      await vi.advanceTimersByTimeAsync(19_999);
      expect(seen.map((s) => s.endpoint)).toEqual(["descriptor"]);
      await vi.advanceTimersByTimeAsync(1);
      expect((await pending).status).toBe(200);
      expect((await app.request(`${ISSUER}/revoke`, form({ token: "r" }))).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a body that is not a form", async () => {
    const response = await app.request(`${ISSUER}/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it("relays the backend's 404 for the token endpoint when the flag is off", async () => {
    answers.token = () => Response.json({ error: "not_found" }, { status: 404 });
    expect((await app.request(`${ISSUER}/token`, form({ grant_type: "refresh_token" }))).status).toBe(404);
  });

  it("passes revocation through", async () => {
    const response = await app.request(`${ISSUER}/revoke`, form({ token: "rt" }));
    expect(response.status).toBe(200);
    expect(seen[0]).toMatchObject({ endpoint: "revoke", body: { mockId: "m1", params: { token: "rt" } } });
  });

  it("answers 503 when the backend cannot be reached", async () => {
    answers.token = () => {
      throw new TypeError("fetch failed");
    };
    const response = await app.request(`${ISSUER}/token`, form({ grant_type: "refresh_token" }));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toBe("temporarily_unavailable");
  });
});

describe("limits and the local Inspector", () => {
  it("holds one source to the door's per-source limit", async () => {
    const from = (address: string) =>
      app.request(`${ISSUER}/revoke`, form({ token: "rt" }, { "cf-connecting-ip": address }));
    for (let i = 0; i < MOCK_DOOR_SOURCE_LIMIT; i += 1) await from("203.0.113.7");
    const limited = await from("203.0.113.7");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await from("198.51.100.9")).status).toBe(200);
  }, 30_000);

  it("names the hosted address on a local Inspector and asks the backend nothing", async () => {
    state.hosted = false;
    const response = await app.request("/.well-known/oauth-protected-resource/api/web/mock-mcp/m1");
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error_description: string };
    expect(body.error_description).toContain("https://app.mcpjam.com/api/web/mock-mcp/m1");
    expect(seen).toHaveLength(0);
  });

  it("leaves every other path to the app", async () => {
    expect((await app.request("/api/web/mock-auth/m1/other")).status).toBe(418);
    expect((await app.request("/api/web/mock-mcp/m1")).status).toBe(418);
  });
});
