import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { WebRouteError } from "../../routes/web/errors.js";
import { resetAuthKitJwksCacheForTests } from "../../services/authkit-jwt.js";
import {
  getBackgroundRunBearerForRequest,
  getConvexBearerForRequest,
  getDelegatedOrganizationId,
} from "../../utils/v1-convex-token.js";
import { handleReportsBearer, reportsRouteScope } from "../reports-bearer.js";

const issuer = "https://deep-vanilla-68-test.authkit.app",
  audience = "https://reports-staging.mcpjam.com/mcp";
const agentsIssuer = "https://balanced-cactus-76-agents.authkit.app";
const developmentAudience = "http://localhost:8789/mcp";
const project = "j".repeat(32),
  report = "k".repeat(32);
const path = `/api/v1/projects/${project}/reports/${report}/continue`;
const workosOrg = "org_fixture",
  organizationId = "organization-in-this-test",
  member = "user_fixture";
let signingKey: CryptoKey,
  keys: object,
  detached: (() => Promise<string>) | undefined;
let ttl = 60_000,
  responseScope: Record<string, unknown> = {},
  exchangeStatus = 200;
const exchanges: { body: Record<string, unknown>; headers: Headers }[] = [];
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  keys = {
    keys: [
      {
        ...(await exportJWK(pair.publicKey)),
        kid: "qa",
        alg: "RS256",
        use: "sig",
      },
    ],
  };
});
beforeEach(() => {
  exchanges.length = 0;
  ttl = 60_000;
  responseScope = {};
  exchangeStatus = 200;
  detached = undefined;
  resetAuthKitJwksCacheForTests();
  vi.stubEnv("WORKOS_CLIENT_ID", "client_01KTN2EWHHJCKRB8RSR307X4SG");
  vi.stubEnv("AUTHKIT_DOMAIN", new URL(issuer).hostname);
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-service-credential");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === issuer + "/oauth2/jwks" || url === agentsIssuer + "/oauth2/jwks") return Response.json(keys);
      if (url !== "https://backend.test/web/reports-delegated-token")
        throw new Error("Unexpected URL");
      const body = JSON.parse(String(init?.body));
      exchanges.push({ body, headers: new Headers(init?.headers) });
      return Response.json(
        {
          token: `bound-${exchanges.length}`,
          organizationId,
          projectId: body.projectId,
          reportId: body.reportId,
          expiresAt: Math.min(body.notAfter, Date.now() + ttl),
          ...responseScope,
        },
        { status: exchangeStatus },
      );
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
async function signed(
  aud: string | string[] = audience,
  sub = member,
  exp = Math.floor(Date.now() / 1000) + 120,
  iss = issuer,
) {
  return new SignJWT({ org_id: workosOrg, sid: "session_test" })
    .setProtectedHeader({ alg: "RS256", kid: "qa" })
    .setIssuer(iss)
    .setSubject(sub)
    .setAudience(aud)
    .setExpirationTime(exp)
    .sign(signingKey);
}
async function request(token: string, route = path, method = "POST") {
  const app = new Hono();
  app.onError((e, c) =>
    e instanceof WebRouteError
      ? c.json({ message: e.message }, e.status)
      : c.json({ message: "Unexpected error" }, 500),
  );
  app.use("*", async (c, next) => {
    const handled = await handleReportsBearer(
      c,
      next,
      c.req.header("Authorization")?.slice(7) ?? "",
    );
    if (handled === null) return c.json({ otherCredential: true });
    return handled;
  });
  app.all("*", async (c) => {
    detached = await getBackgroundRunBearerForRequest(c, project);
    return c.json({
      bearer: await getConvexBearerForRequest(c),
      organization: getDelegatedOrganizationId(c),
      method: c.get("authMethod"),
    });
  });
  return app.request(route, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
}
describe("Reports OAuth at the Inspector gateway", () => {
  it("accepts the development Reports resource only for the configured Jamroom tenant", async () => {
    vi.stubEnv("WORKOS_CLIENT_ID", "client_01M7GY3B5CJCB8VHR0K9MWTWJ2");
    const exp = Math.floor(Date.now() / 1000) + 120;
    const token = await signed(developmentAudience, member, exp, agentsIssuer);
    expect((await request(token)).status).toBe(401);
    vi.stubEnv("AUTHKIT_DOMAIN", new URL(agentsIssuer).hostname);
    for (const invalid of [
      await signed(audience, member, exp, agentsIssuer),
      await signed("https://reports.mcpjam.com/mcp", member, exp, agentsIssuer),
      await signed(developmentAudience, member, exp, issuer),
    ]) {
      expect((await request(invalid)).status).toBe(401);
    }
    expect(exchanges).toHaveLength(0);
    expect((await request(token)).status).toBe(200);
    expect(exchanges).toHaveLength(1);
  });
  it("uses a verified member and the exact report to obtain the server-side credential", async () => {
    const exp = Math.floor(Date.now() / 1000) + 120;
    const response = await request(await signed(audience, member, exp));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      bearer: "bound-1",
      organization: organizationId,
      method: "reports_oauth",
    });
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].body).toEqual({
      workosOrganizationId: workosOrg,
      projectId: project,
      reportId: report,
      notAfter: exp * 1000,
    });
    expect(exchanges[0].headers.get("x-mcpjam-acting-as")).toBe(member);
    expect(exchanges[0].headers.get("x-inspector-service-token")).toBe(
      "test-service-credential",
    );
    expect(exchanges[0].headers.has("authorization")).toBe(false);
  });
  it.each([
    ["GET", "/api/web/tools"],
    ["POST", "/api/v1/projects"],
    ["DELETE", path],
    ["POST", `/api/v1/projects/${project}/goals`],
  ])(
    "denies an unrelated %s route without exchanging",
    async (method, route) => {
      expect((await request(await signed(), route, method)).status).toBe(403);
      expect(exchanges).toHaveLength(0);
    },
  );
  it("rejects a different environment, mixed audiences, non-user subjects, expired tokens and other issuers", async () => {
    for (const token of [
      await signed("https://reports.mcpjam.com/mcp"),
      await signed([audience, "other"]),
      await signed(audience, "agent_reg_test"),
      await signed(audience, member, 1),
      await signed(
        audience,
        member,
        Math.floor(Date.now() / 1000) + 120,
        "https://other.test",
      ),
    ]) {
      expect((await request(token)).status).toBe(401);
    }
    expect(exchanges).toHaveLength(0);
  });
  it("rejects a different workspace, unavailable exchange, expanded scope or expanded lifetime", async () => {
    const token = await signed();
    expect((await request(token, path + "?organizationId=other")).status).toBe(
      403,
    );
    exchangeStatus = 403;
    expect((await request(token)).status).toBe(403);
    exchangeStatus = 200;
    responseScope = { reportId: "other" };
    expect((await request(token)).status).toBe(503);
    responseScope = { expiresAt: Date.now() + 3600_000 };
    expect((await request(token)).status).toBe(503);
    expect(detached).toBeUndefined();
  });
  it("renews an expired grant with the original scope and stops at the OAuth expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now(),
      exp = Math.floor(now / 1000) + 120;
    ttl = 5000;
    expect((await request(await signed(audience, member, exp))).status).toBe(
      200,
    );
    vi.setSystemTime(now + 6000);
    expect(await Promise.all([detached?.(), detached?.()])).toEqual([
      "bound-2",
      "bound-2",
    ]);
    expect(exchanges[1].body).toEqual(exchanges[0].body);
    vi.setSystemTime(exp * 1000);
    await expect(detached?.()).rejects.toThrow("expired");
    expect(exchanges).toHaveLength(2);
  });
  it("leaves the normal session credential to its existing verifier", async () => {
    expect(await (await request(await signed("client_test"))).json()).toEqual({
      otherCredential: true,
    });
    expect(exchanges).toHaveLength(0);
  });
  it("bounds the routes used by library, planning, exports, and event opt-in", () => {
    expect(reportsRouteScope("GET", "/api/v1/projects")).toEqual({});
    expect(reportsRouteScope("PATCH", "/api/v1/report-preferences")).toEqual(
      {},
    );
    for (const r of [
      "reports",
      "servers",
      "environments",
      "personas",
      "goals",
      "hosts",
    ])
      expect(
        reportsRouteScope("GET", `/api/v1/projects/${project}/${r}`),
      ).toEqual({ projectId: project });
    for (const r of [
      "export",
      "event-subscriptions",
      "event-subscriptions/unsubscribe",
    ])
      expect(reportsRouteScope("POST", path.replace("continue", r))).toEqual({
        projectId: project,
        reportId: report,
      });
  });
});
