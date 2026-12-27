import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  onTestFinished,
  vi,
} from "vitest";
import { Hono } from "hono";
import { generateKeyPairSync, sign } from "node:crypto";
import { stagingBuild } from "../../../utils/staging-guest.js";
import guestSession from "../guest-session.js";
import { resetGuestAuthorityForTests } from "../../../utils/guest-authority.js";

// Pass-through semantics on a deployment reached by its own hostname. A
// loopback Inspector keeps guests in namespace-scoped cookies instead; that is
// `guest-session.scoped-cookies.test.ts`.
const HOSTED = "https://app.mcpjam.com";

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_CONVEX_HTTP_URL = process.env.CONVEX_HTTP_URL;
const ORIGINAL_REMOTE_URL = process.env.MCPJAM_GUEST_SESSION_URL;
const ORIGINAL_SHARED_SECRET = process.env.MCPJAM_GUEST_SESSION_SHARED_SECRET;
const ORIGINAL_HOSTED_MODE = process.env.VITE_MCPJAM_HOSTED_MODE;
const ORIGINAL_FETCH = global.fetch;

const SAMPLE_COOKIE =
  "__Host-mcpjam_guest_session=cookie-set-by-convex; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000";

function createTestApp(): Hono {
  const app = new Hono();
  app.route("/guest-session", guestSession);
  return app;
}

describe("POST /guest-session", () => {
  let app: Hono;
  let sessionCounter: number;

  beforeEach(() => {
    vi.restoreAllMocks();
    sessionCounter = 0;
    process.env.NODE_ENV = "test";
    process.env.CONVEX_HTTP_URL = "https://test-deployment.convex.site";
    delete process.env.MCPJAM_GUEST_SESSION_URL;
    delete process.env.VITE_MCPJAM_HOSTED_MODE;
    process.env.MCPJAM_GUEST_SESSION_SHARED_SECRET =
      "test-guest-session-secret";
    resetGuestAuthorityForTests();
    global.fetch = vi.fn().mockImplementation(async () => {
      sessionCounter += 1;
      return new Response(
        JSON.stringify({
          guestId: `00000000-0000-4000-8000-${String(sessionCounter).padStart(12, "0")}`,
          token: `header-${sessionCounter}.payload-${sessionCounter}.signature-${sessionCounter}`,
          expiresAt: Date.now() + 60_000 + sessionCounter,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": SAMPLE_COOKIE,
          },
        },
      );
    }) as typeof fetch;
    app = createTestApp();
  });

  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    if (ORIGINAL_CONVEX_HTTP_URL === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = ORIGINAL_CONVEX_HTTP_URL;
    }
    if (ORIGINAL_REMOTE_URL === undefined) {
      delete process.env.MCPJAM_GUEST_SESSION_URL;
    } else {
      process.env.MCPJAM_GUEST_SESSION_URL = ORIGINAL_REMOTE_URL;
    }
    if (ORIGINAL_HOSTED_MODE === undefined) {
      delete process.env.VITE_MCPJAM_HOSTED_MODE;
    } else {
      process.env.VITE_MCPJAM_HOSTED_MODE = ORIGINAL_HOSTED_MODE;
    }
    if (ORIGINAL_SHARED_SECRET === undefined) {
      delete process.env.MCPJAM_GUEST_SESSION_SHARED_SECRET;
    } else {
      process.env.MCPJAM_GUEST_SESSION_SHARED_SECRET = ORIGINAL_SHARED_SECRET;
    }
    global.fetch = ORIGINAL_FETCH;
    resetGuestAuthorityForTests();
  });

  describe("token issuance", () => {
    it("returns 200 with guestId, token, and expiresAt", async () => {
      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.10" },
      });

      expect(res.status).toBe(200);

      const data = await res.json();
      expect(data.guestId).toBeDefined();
      expect(typeof data.guestId).toBe("string");
      expect(data.token).toBeDefined();
      expect(typeof data.token).toBe("string");
      expect(data.expiresAt).toBeDefined();
      expect(typeof data.expiresAt).toBe("number");
    });

    it("returns a UUID guestId", async () => {
      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.10" },
      });
      const data = await res.json();

      expect(data.guestId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it("returns a three-part JWT token (header.payload.signature)", async () => {
      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.11" },
      });
      const data = await res.json();

      const parts = data.token.split(".");
      expect(parts.length).toBe(3);
    });
  });

  it("isolates only signed staging setups and keeps IP accounting", async () => {
    const url = "https://staging.mcpjam.com";
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const sha = "a".repeat(40);
    const proof = (id: string, timestamp = Date.now(), build = sha) => {
      const payload = `${id}:1:${timestamp}`;
      return (
        payload +
        ":" +
        sign(
          null,
          Buffer.from(`staging-guest:${build}:${payload}`),
          privateKey,
        ).toString("base64url")
      );
    };
    const post = (value?: string) =>
      app.request(url + "/guest-session", {
        method: "POST",
        headers: {
          "x-real-ip": "192.0.2.53",
          "x-mcpjam-staging-attempt": "forged",
          ...(value ? { "x-mcpjam-staging-proof": value } : {}),
        },
      });
    onTestFinished(() => {
      Object.assign(stagingBuild, { sha: "", verifier: "" });
      vi.unstubAllEnvs();
    });
    vi.stubEnv("VITE_ENVIRONMENT", "staging");
    vi.stubEnv("MCPJAM_INSPECTOR_PUBLIC_URL", url);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-inspector-service");
    vi.stubEnv("GUEST_SESSION_HASH_PEPPER", "test-pepper-for-staging");
    expect((await post(proof("1"))).status).toBe(403);
    stagingBuild.sha = sha;
    stagingBuild.verifier = publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64");
    for (const env of ["production", "preview", "development"]) {
      vi.stubEnv("VITE_ENVIRONMENT", env);
      expect((await post(proof("1"))).status).toBe(403);
    }
    vi.stubEnv("VITE_ENVIRONMENT", "staging");
    for (const invalid of [
      "forged",
      proof("1").replace(/^1/, "9"),
      proof("1", Date.now() - 130000),
      proof("1", Date.now(), "old"),
    ]) {
      expect((await post(invalid)).status).toBe(403);
    }
    expect(global.fetch).not.toHaveBeenCalled();
    const upstream = vi.mocked(global.fetch);
    for (let i = 0; i < 10; i++) expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(429);
    const normal = new Headers(upstream.mock.calls[0][1]?.headers);
    expect(normal.has("x-mcpjam-staging-attempt")).toBe(false);
    expect(normal.has("x-mcpjam-guest-ip-hash")).toBe(true);
    expect((await post(proof("9"))).status).toBe(503);
    upstream.mockImplementation(async (_, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.has("x-mcpjam-staging-proof")).toBe(false);
      expect(headers.get("x-mcpjam-guest-ip-hash")).toBe(
        normal.get("x-mcpjam-guest-ip-hash"),
      );
      return Response.json(
        { token: "test", expiresAt: Date.now() + 60000 },
        {
          headers: {
            "x-mcpjam-staging-attempt":
              headers.get("x-mcpjam-staging-attempt") ?? "",
            "Set-Cookie": SAMPLE_COOKIE,
          },
        },
      );
    });
    const responses = await Promise.all(
      ["10", "11"].map((id) => post(proof(id))),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(
      responses.map((r) => r.headers.get("x-mcpjam-staging-attempt")),
    ).toEqual(["10:1", "11:1"]);
    expect(responses[0].headers.get("set-cookie")).toContain(
      "cookie-set-by-convex",
    );

    vi.stubEnv("GUEST_SESSION_HASH_PEPPER", "");
    vi.stubEnv("MCPJAM_EDGE_SECRET", "");
    vi.stubEnv("MCPJAM_EDGE_SECRET_PREVIOUS", "");
    upstream.mockImplementation(async (_, init) => {
      const headers = new Headers(init?.headers);
      const attempt = headers.get("x-mcpjam-staging-attempt");
      if (
        !attempt ||
        headers.get("x-inspector-service-token") !== "test-inspector-service"
      )
        return new Response(null, { status: 403 });
      return Response.json(
        { token: "test", expiresAt: Date.now() + 60000 },
        { headers: { "x-mcpjam-staging-attempt": attempt } },
      );
    });
    expect((await post(proof("12"))).status).toBe(200);
    const withoutIp = new Headers(upstream.mock.lastCall?.[1]?.headers);
    expect(withoutIp.has("x-mcpjam-guest-ip-hash")).toBe(false);
    expect(upstream.mock.lastCall?.[1]?.redirect).toBe("error");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
    expect((await post(proof("13"))).status).toBe(503);
  });

  it("returns 429 with Retry-After and RATE_LIMITED when the upstream refuses creation (per-IP cap)", async () => {
    vi.mocked(global.fetch).mockImplementationOnce(
      async () =>
        new Response(
          JSON.stringify({
            error: "Too many guest sessions from this network",
          }),
          {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "retry-after": "3600",
            },
          },
        ),
    );

    // Distinct IP so this request does not spend the shared local window
    // the later 503/limit tests rely on.
    const res = await app.request("/guest-session", {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.9" },
    });

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("3600");
    const body = await res.json();
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.message).toMatch(/Sign in to continue/);
  });

  it("forwards Set-Cookie from Convex to the browser", async () => {
    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain(
      "__Host-mcpjam_guest_session=cookie-set-by-convex",
    );
  });

  it("passes the authority's cookie through unchanged on a deployed origin", async () => {
    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
    });
    expect(res.status).toBe(200);

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(
      "__Host-mcpjam_guest_session=cookie-set-by-convex",
    );
    expect(setCookie).not.toMatch(/(?:^|,\s*)mcpjam_guest_session=/);
  });

  it("forwards browser Cookie/User-Agent but not spoofable IP headers upstream", async () => {
    await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
      headers: {
        cookie: "__Host-mcpjam_guest_session=raw-cookie-id",
        "user-agent": "BrowserAgent/1.0",
        "x-forwarded-for": "203.0.113.7",
        "x-real-ip": "203.0.113.7",
      },
    });

    const upstreamCall = vi.mocked(global.fetch).mock.calls[0]!;
    expect(upstreamCall[0]).toBe(
      "https://test-deployment.convex.site/guest/session",
    );
    const init = upstreamCall[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["Cookie"]).toBe("__Host-mcpjam_guest_session=raw-cookie-id");
    expect(headers["User-Agent"]).toBe("BrowserAgent/1.0");
    expect(headers["X-Forwarded-For"]).toBeUndefined();
    expect(headers["X-Real-IP"]).toBeUndefined();
  });

  it("forwards only the guest-session cookie upstream, not other origin cookies", async () => {
    await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
      headers: {
        "x-forwarded-for": "10.0.99.1",
        cookie:
          "session=secret-app-session; csrf=abc123; __Host-mcpjam_guest_session=raw-cookie-id; other=keep",
      },
    });

    const upstreamCall = vi.mocked(global.fetch).mock.calls[0]!;
    const init = upstreamCall[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["Cookie"]).toBe("__Host-mcpjam_guest_session=raw-cookie-id");
    expect(headers["Cookie"]).not.toContain("session=secret-app-session");
    expect(headers["Cookie"]).not.toContain("csrf=abc123");
    expect(headers["Cookie"]).not.toContain("other=keep");
  });

  it("omits Cookie header upstream when guest-session cookie is absent", async () => {
    await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
      headers: {
        "x-forwarded-for": "10.0.99.2",
        cookie: "session=secret-app-session; csrf=abc123",
      },
    });

    const upstreamCall = vi.mocked(global.fetch).mock.calls[0]!;
    const init = upstreamCall[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["Cookie"]).toBeUndefined();
  });

  it("forwards mode and legacyToken from request body to upstream", async () => {
    await app.request("/guest-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mode: "lookup_only",
        legacyToken: "old-jwt",
      }),
    });

    const upstreamCall = vi.mocked(global.fetch).mock.calls[0]!;
    const init = upstreamCall[1] as RequestInit;
    expect(init.body).toBe(
      JSON.stringify({ mode: "lookup_only", legacyToken: "old-jwt" }),
    );
  });

  it("returns 204 when upstream lookup_only finds no session", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 })) as typeof fetch;

    const res = await app.request("/guest-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "lookup_only" }),
    });
    expect(res.status).toBe(204);
  });

  // The browser reads a 204 as "no guest" and drops the guest's promotion
  // marker, so a 404 that may be a misrouted upstream must not become one.
  it("answers an upstream 404 on lookup_only as a failure, not a 204", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 404 })) as typeof fetch;

    const res = await app.request("/guest-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "lookup_only" }),
    });

    expect(res.status).toBe(503);
    const body = (await res.json()) as { details?: Record<string, unknown> };
    expect(body.details).toMatchObject({
      reason: "upstream_status",
      upstreamStatus: 404,
    });
  });

  it("returns 403 with passthrough Set-Cookie when upstream revokes", async () => {
    const expiredCookie =
      "__Host-mcpjam_guest_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0";
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "FORBIDDEN", message: "Guest session revoked" }),
        {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": expiredCookie,
          },
        },
      ),
    ) as typeof fetch;

    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(res.headers.get("x-mcpjam-guest-refusal")).toBe(
      "GUEST_SESSION_REVOKED",
    );
    const data = await res.json();
    expect(data.code).toBe("FORBIDDEN");
  });

  it("answers a suspended guest account as a revoke", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
          JSON.stringify({ code: "account_suspended", message: "Suspended" }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    ) as typeof fetch;

    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.98.1" },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("x-mcpjam-guest-refusal")).toBe(
      "GUEST_SESSION_REVOKED",
    );
  });

  // A hosted Inspector authority's revoke body ends in a period, so the
  // header is the only thing that names it.
  it("relays a revoke a hosted Inspector authority names in its header", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "FORBIDDEN",
          message: "Guest session revoked.",
        }),
        {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "x-mcpjam-guest-refusal": "GUEST_SESSION_REVOKED",
          },
        },
      ),
    ) as typeof fetch;

    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.98.3" },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("x-mcpjam-guest-refusal")).toBe(
      "GUEST_SESSION_REVOKED",
    );
  });

  it("answers a hosted revoke body without the header as a 503", async () => {
    const body = { code: "FORBIDDEN", message: "Guest session revoked." };
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
    ) as typeof fetch;

    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.98.4" },
    });
    expect(res.status).toBe(503);
  });

  // The browser treats a revoke as final and drops the guest's promotion
  // marker; a 403 that says nothing about the guest must not look like one.
  it.each(["lookup_only", "lookup_or_create"])(
    "keeps an unknown 403 retryable for %s",
    async (mode) => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "Forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      ) as typeof fetch;

      const res = await app.request(`${HOSTED}/guest-session`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.98.2",
        },
        body: JSON.stringify({ mode }),
      });
      expect(res.status).toBe(503);
      expect(res.headers.get("x-mcpjam-guest-refusal")).toBeNull();
      const body = (await res.json()) as { details?: Record<string, unknown> };
      expect(body.details).toMatchObject({
        reason: "upstream_status",
        upstreamStatus: 403,
      });
    },
  );

  it.each([
    [
      "a deployment with guest access off",
      { error: "Guest access is off. Sign in to continue." },
    ],
    [
      "the backend's non-production lockdown",
      { error: "Guest access is disabled in non-production environments" },
    ],
    [
      "a hosted Inspector authority relaying it",
      { code: "GUEST_ACCESS_DISABLED", message: "Guest access is off." },
    ],
  ])(
    "returns GUEST_ACCESS_DISABLED, not a revoke, for %s",
    async (_label, upstreamBody) => {
      global.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(upstreamBody), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      ) as typeof fetch;

      const res = await app.request(`${HOSTED}/guest-session`, {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.98.3" },
        body: JSON.stringify({ mode: "lookup_or_create" }),
      });
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.code).toBe("GUEST_ACCESS_DISABLED");
      expect(data.message).not.toMatch(/revoked/i);
      expect(res.headers.get("x-mcpjam-guest-refusal")).toBe(
        "GUEST_ACCESS_DISABLED",
      );
    },
  );

  it("answers a 403 whose body stalls without waiting for the fetch timeout", async () => {
    const stalled = new ReadableStream({ start() {} });
    global.fetch = vi.fn().mockResolvedValue(
      new Response(stalled, {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
    ) as typeof fetch;

    const started = Date.now();
    const res = await app.request(`${HOSTED}/guest-session`, {
      method: "POST",
    });
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  describe("HTTP method handling", () => {
    it("returns 404 for GET requests", async () => {
      const res = await app.request("/guest-session");
      expect(res.status).toBe(404);
    });

    it("returns 404 for PUT requests", async () => {
      const res = await app.request("/guest-session", { method: "PUT" });
      expect(res.status).toBe(404);
    });

    it("returns 404 for DELETE requests", async () => {
      const res = await app.request("/guest-session", { method: "DELETE" });
      expect(res.status).toBe(404);
    });
  });

  describe("remote guest session mode", () => {
    it("relays through hosted Inspector in local production", async () => {
      process.env.NODE_ENV = "production";
      delete process.env.VITE_MCPJAM_HOSTED_MODE;
      delete process.env.MCPJAM_GUEST_SESSION_SHARED_SECRET;
      // Assert the REAL default authority (the test setup points it at an
      // unresolvable origin so no test mints a production guest by accident).
      const savedOrigin = process.env.MCPJAM_GUEST_AUTHORITY_ORIGIN;
      delete process.env.MCPJAM_GUEST_AUTHORITY_ORIGIN;
      onTestFinished(() => {
        if (savedOrigin !== undefined) {
          process.env.MCPJAM_GUEST_AUTHORITY_ORIGIN = savedOrigin;
        }
      });
      resetGuestAuthorityForTests();
      global.fetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            guestId: "guest-remote",
            token: "remote-token",
            expiresAt: 123456789,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ) as typeof fetch;

      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.10" },
      });
      const data = await res.json();

      expect(res.status).toBe(200);
      expect(data).toEqual({
        guestId: "guest-remote",
        token: "remote-token",
        expiresAt: 123456789,
      });
      expect(global.fetch).toHaveBeenCalledWith(
        "https://app.mcpjam.com/api/web/guest-session",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
          }),
          signal: expect.anything(),
        }),
      );
    });

    it("returns 503 when the Convex guest session cannot be fetched", async () => {
      global.fetch = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ error: "nope" }), { status: 503 }),
        ) as typeof fetch;

      const res = await app.request("/guest-session", { method: "POST" });

      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.code).toBe("INTERNAL_ERROR");
    });
  });

  describe("IP-based rate limiting", () => {
    it("allows up to 10 requests per IP", async () => {
      for (let i = 0; i < 10; i++) {
        const res = await app.request("/guest-session", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.1" },
        });
        expect(res.status).toBe(200);
      }
    });

    it("returns 429 after 10 requests from the same IP", async () => {
      for (let i = 0; i < 10; i++) {
        await app.request("/guest-session", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.2" },
        });
      }

      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.0.2" },
      });

      expect(res.status).toBe(429);
      const data = await res.json();
      expect(data.code).toBe("RATE_LIMITED");
    });

    it("tells the client when the per-minute window reopens", async () => {
      // Without Retry-After the client falls back to the daily cap's ten
      // minutes and holds the guest off that long over a one-minute burst.
      for (let i = 0; i < 10; i++) {
        await app.request("/guest-session", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.20" },
        });
      }

      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.0.20" },
      });

      expect(res.status).toBe(429);
      const retryAfter = Number(res.headers.get("retry-after"));
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(60);
    });

    it("rate limits are per-IP", async () => {
      for (let i = 0; i < 10; i++) {
        await app.request("/guest-session", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.3" },
        });
      }

      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.0.4" },
      });
      expect(res.status).toBe(200);
    });

    it("uses first IP from x-forwarded-for when multiple present", async () => {
      for (let i = 0; i < 10; i++) {
        await app.request("/guest-session", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.5, 10.0.0.6, 10.0.0.7" },
        });
      }

      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.0.5" },
      });
      expect(res.status).toBe(429);

      const res2 = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.0.6" },
      });
      expect(res2.status).toBe(200);
    });

    it("falls back to x-real-ip when x-forwarded-for is absent", async () => {
      for (let i = 0; i < 10; i++) {
        await app.request("/guest-session", {
          method: "POST",
          headers: { "x-real-ip": "10.0.0.8" },
        });
      }

      const res = await app.request("/guest-session", {
        method: "POST",
        headers: { "x-real-ip": "10.0.0.8" },
      });
      expect(res.status).toBe(429);
    });

    it("fails closed in production when no client IP header is available", async () => {
      process.env.NODE_ENV = "production";

      const res = await app.request("/guest-session", { method: "POST" });

      expect(res.status).toBe(429);
      const data = await res.json();
      expect(data.code).toBe("RATE_LIMITED");
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });
});
