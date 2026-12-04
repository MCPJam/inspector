const deployment = vi.hoisted(() => ({ hosted: true }));
vi.mock("../../config.js", () => ({ get HOSTED_MODE() { return deployment.hosted; } }));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Context } from "hono";
import { setRequestLocal } from "../../middleware/request-local.js";
import { SignJWT, generateKeyPair } from "jose";

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  realVerify:
    null as unknown as typeof import("../../services/authkit-jwt.js").verifyAuthKitToken,
  query: vi.fn(),
  setAuth: vi.fn(),
}));
vi.mock("../../services/authkit-jwt.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../services/authkit-jwt.js")
  >();
  mocks.realVerify = actual.verifyAuthKitToken;
  return { ...actual, verifyAuthKitToken: mocks.verify };
});
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth = mocks.setAuth;
    query = mocks.query;
  },
}));

import {
  AuthKitVerificationError,
  type AuthKitVerifyDeps,
} from "../../services/authkit-jwt.js";
import { getBackgroundRunBearerForRequest } from "../v1-convex-token.js";
import {
  RevokedSessionCache,
  setRevokedSessionCacheForTests,
} from "../../services/revoked-session-cache.js";

const mint = vi.fn();
let userNumber = 0;
let subject: string;

async function authorize(
  seed?: (c: Context) => void,
  token = "browser-token",
  requireFreshSessionOnUse = false,
  allowOriginalBearerOnMintFailure = false,
  retryWhenSessionListUnavailable = false,
) {
  let getBearer: (() => Promise<string>) | undefined;
  let error: unknown;
  const app = new Hono();
  app.get("/", async (c) => {
    seed?.(c);
    try {
      getBearer = await getBackgroundRunBearerForRequest(c, "project-1", {
        requireFreshSessionOnUse,
        allowOriginalBearerOnMintFailure,
        retryWhenSessionListUnavailable,
      });
    } catch (cause) {
      error = cause;
    }
    return c.json({ ok: !error });
  });
  await app.request("/", {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { getBearer, error };
}

beforeEach(() => {
  vi.clearAllMocks();
  deployment.hosted = true;
  subject = `user-background-${++userNumber}`;
  mocks.verify.mockResolvedValue({
    sub: subject,
    orgId: "unrelated-active-org",
  });
  mocks.query.mockResolvedValue([
    { _id: "project-1", organizationId: "project-org" },
  ]);
  mint.mockImplementation(async () =>
    Response.json({
      ok: true,
      token: `execution-token-${mint.mock.calls.length}`,
      expiresAt: Date.now() + 2 * 60 * 60 * 1000,
    }),
  );
  vi.stubGlobal("fetch", mint);
  vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token");
});
afterEach(() => {
  setRevokedSessionCacheForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("browser authorization for detached runs", () => {
  it("reuses only the same request's authorized project and bearer", async () => {
    const { error, getBearer } = await authorize((c) => {
      setRequestLocal(c, "authorizedProject", {
        projectId: "project-1", organizationId: "verified-project-org", bearer: "browser-token",
      });
    });
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("execution-token-1");
    expect(mocks.verify).toHaveBeenCalledOnce();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mint.mock.calls[0][1].headers).toMatchObject({
      "x-mcpjam-acting-in-org": "verified-project-org",
    });

    const next = await authorize();
    expect(next.error).toBeUndefined();
    expect(mocks.query).toHaveBeenCalledOnce();
  });

  it.each([
    { projectId: "other-project", bearer: "browser-token" },
    { projectId: "project-1", bearer: "other-token" },
  ])("looks up the original bearer when cached authorization differs: %j", async (binding) => {
    const { error } = await authorize((c) => {
      setRequestLocal(c, "authorizedProject", {
        ...binding, organizationId: "wrong-org",
      });
    });
    expect(error).toBeUndefined();
    expect(mocks.setAuth).toHaveBeenCalledWith("browser-token");
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mint.mock.calls[0][1].headers).toMatchObject({
      "x-mcpjam-acting-in-org": "project-org",
    });
  });

  it("refuses revoked sessions even with request-owned project authorization", async () => {
    const cache = new RevokedSessionCache({ fetchPage: () => new Promise(() => {}) });
    cache.markRevokedLocally("revoked-cached-session");
    setRevokedSessionCacheForTests(cache);
    mocks.verify.mockResolvedValueOnce({ sub: subject, sid: "revoked-cached-session" });
    const { error } = await authorize((c) => {
      setRequestLocal(c, "authorizedProject", {
        projectId: "project-1", organizationId: "verified-project-org", bearer: "browser-token",
      });
    });
    expect(error).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  });

  it("accepts a real MCP resource token for a detached run", async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const issuer = "https://login.mcpjam.com";
    const clientId = "client_01K4C1TVPBE7JTBFQJF9SDW9P9";
    const resource = "https://mcp.mcpjam.com/mcp";
    const token = await new SignJWT({ sid: "session-mcp-run", org_id: "org_1" })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setSubject(subject)
      .setAudience(resource)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    const verifyDeps: AuthKitVerifyDeps = {
      clientId,
      resolveKey: (candidate) => (candidate === issuer ? publicKey : null),
    };
    mocks.verify.mockImplementation((bearer, _deps, options) =>
      mocks.realVerify(bearer, verifyDeps, options),
    );

    const { getBearer, error } = await authorize(undefined, token);

    expect(error).toBeUndefined();
    expect(getBearer).toBeDefined();
    expect(mocks.verify).toHaveBeenCalledWith(token, undefined, {
      allowMcpResourceAudience: true,
    });
    expect(mocks.setAuth).toHaveBeenCalledWith(token);
    expect(mint.mock.calls[0][1].headers).toMatchObject({
      "x-mcpjam-acting-as": subject,
      "x-mcpjam-acting-in-org": "project-org",
    });
  });

  it("uses the verified user and authorized project's organization, then renews without the browser", async () => {
    vi.useFakeTimers();
    const { getBearer, error } = await authorize((c) => {
      c.set("workosUserId", "untrusted-context-user");
      c.set("mcpjamOrganizationId", "untrusted-context-org");
    });
    expect(error).toBeUndefined();
    expect(mocks.verify).toHaveBeenCalledWith("browser-token", undefined, {
      allowMcpResourceAudience: true,
    });
    expect(mocks.setAuth).toHaveBeenCalledWith("browser-token");
    expect(mint.mock.calls[0][1].headers).toMatchObject({
      "x-mcpjam-acting-as": subject,
      "x-mcpjam-acting-in-org": "project-org",
    });
    expect(await getBearer!()).toBe("execution-token-1");
    expect(mint).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 111 * 60 * 1000);
    expect(await getBearer!()).toBe("execution-token-2");
    expect(mint).toHaveBeenCalledTimes(2);
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid browser token before project lookup or delegation", async () => {
    mocks.verify.mockRejectedValueOnce(
      new AuthKitVerificationError("bad signature"),
    );
    const { error, getBearer } = await authorize();
    expect(error).toMatchObject({ status: 401 });
    expect(getBearer).toBeUndefined();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  });

  it("refuses a revoked session before project lookup or delegation", async () => {
    const list = new RevokedSessionCache({
      fetchPage: () => new Promise(() => {}),
    });
    list.markRevokedLocally("session-revoked");
    setRevokedSessionCacheForTests(list);
    mocks.verify.mockResolvedValueOnce({
      sub: subject,
      sid: "session-revoked",
    });

    const { error, getBearer } = await authorize();

    expect(error).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
    expect(getBearer).toBeUndefined();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  });

  it("leaves the session check to Convex while the revoked-session list is loading", async () => {
    // The project lookup runs under the caller's own bearer, and Convex checks
    // the session itself, so an incomplete list is no reason to refuse here.
    setRevokedSessionCacheForTests(
      new RevokedSessionCache({ fetchPage: () => new Promise(() => {}) }),
    );
    mocks.verify.mockResolvedValueOnce({ sub: subject, sid: "session-live" });

    const { error } = await authorize();

    expect(error).toBeUndefined();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("does not mint for a project the original bearer cannot access", async () => {
    mocks.query.mockResolvedValueOnce([
      { _id: "other-project", organizationId: "project-org" },
    ]);
    const { error, getBearer } = await authorize();
    expect(error).toMatchObject({ status: 403 });
    expect(getBearer).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it("uses a freshly verified original bearer only for opted-in transient mint failures", async () => {
    const cache = new RevokedSessionCache({ fetchPage: async () => ({ sessions: [], cursor: null, isDone: true, watermark: Date.now() }) });
    await cache.scan();
    setRevokedSessionCacheForTests(cache);
    mocks.verify.mockResolvedValue({ sub: subject, sid: "live-session" });
    mint.mockRejectedValue(new TypeError("network unavailable"));
    const { error, getBearer } = await authorize(undefined, "browser-token", true, true);
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("browser-token");
    mocks.verify.mockRejectedValueOnce(new AuthKitVerificationError("expired"));
    await expect(getBearer!()).rejects.toThrow();
    cache.markRevokedLocally("live-session");
    await expect(getBearer!()).rejects.toMatchObject({ code: "SESSION_REVOKED" });
  });
  it("does not use the fallback for revoked sessions or rejected delegation", async () => {
    const cache = new RevokedSessionCache({ fetchPage: async () => ({ sessions: [], cursor: null, isDone: true, watermark: Date.now() }) });
    await cache.scan();
    setRevokedSessionCacheForTests(cache);
    mocks.verify.mockResolvedValue({ sub: subject, sid: "live-session" });
    mint.mockResolvedValue(Response.json({ ok: false }, { status: 403 }));
    const denied = await authorize(undefined, "browser-token", true, true);
    expect(denied.error).toMatchObject({ status: 403 });
    expect(denied.getBearer).toBeUndefined();
  });
  it("keeps the renewal when the revocation list is stale, and mints once it is current", async () => {
    // A loading list is not fresh. Without the retry, setup throws and the
    // caller never gets a closure, so a long run stays on the browser token
    // after the list recovers.
    setRevokedSessionCacheForTests(
      new RevokedSessionCache({ fetchPage: () => new Promise(() => {}) }),
    );
    mocks.verify.mockResolvedValue({ sub: subject, sid: "live-session" });

    const stuck = await authorize(undefined, "browser-token", true);
    expect(stuck.error).toMatchObject({
      status: 503,
      details: { reason: "SESSION_CHECK_UNAVAILABLE" },
    });
    expect(stuck.getBearer).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();

    const deferred = await authorize(undefined, "browser-token", true, false, true);
    expect(deferred.error).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
    await expect(deferred.getBearer!()).rejects.toMatchObject({ status: 503 });

    const fresh = new RevokedSessionCache({
      fetchPage: async () => ({
        sessions: [],
        cursor: null,
        isDone: true,
        watermark: Date.now(),
      }),
    });
    await fresh.scan();
    setRevokedSessionCacheForTests(fresh);
    expect(await deferred.getBearer!()).toBe("execution-token-1");
  });

  it("still refuses a revoked session at setup when a stale list would be retried", async () => {
    const cache = new RevokedSessionCache({ fetchPage: () => new Promise(() => {}) });
    cache.markRevokedLocally("revoked-session");
    setRevokedSessionCacheForTests(cache);
    mocks.verify.mockResolvedValueOnce({ sub: subject, sid: "revoked-session" });

    const { error, getBearer } = await authorize(undefined, "browser-token", true, false, true);

    expect(error).toMatchObject({ status: 401, code: "SESSION_REVOKED" });
    expect(getBearer).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it("does not defer a token that names no session", async () => {
    const cache = new RevokedSessionCache({
      fetchPage: async () => ({
        sessions: [],
        cursor: null,
        isDone: true,
        watermark: Date.now(),
      }),
    });
    await cache.scan();
    setRevokedSessionCacheForTests(cache);
    mocks.verify.mockResolvedValueOnce({ sub: subject });

    const { error, getBearer } = await authorize(undefined, "browser-token", true, false, true);

    expect(error).toMatchObject({ status: 401 });
    expect(getBearer).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it("fails authorization immediately if the backend refuses delegation", async () => {
    mint.mockResolvedValueOnce(Response.json({ ok: false }, { status: 403 }));
    const { error, getBearer } = await authorize();
    expect(error).toMatchObject({ status: 403 });
    expect(getBearer).toBeUndefined();
  });

  it("keeps guests on their original credential without elevation", async () => {
    const { getBearer, error } = await authorize((c) =>
      c.set("guestId", "guest-1"),
    );
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("browser-token");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mint).not.toHaveBeenCalled();
  });

  it("preserves existing API-key delegation", async () => {
    const { getBearer, error } = await authorize((c) => {
      c.set("authMethod", "workos_api_key");
      c.set("workosUserId", subject);
      c.set("mcpjamOrganizationId", "key-org");
    });
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("execution-token-1");
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mint.mock.calls[0][1].headers).toMatchObject({
      "x-mcpjam-acting-in-org": "key-org",
    });
  });
});

it("uses the member bearer on a native install without a service token, and stops on expiry", async () => {
  deployment.hosted = false;
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "");
  const { getBearer, error } = await authorize();
  expect(error).toBeUndefined();
  expect(await getBearer!()).toBe("browser-token");
  expect(mint).not.toHaveBeenCalled();
  mocks.verify.mockRejectedValueOnce(new AuthKitVerificationError("expired"));
  await expect(getBearer!()).rejects.toThrow("expired");
});


it("saves with hosted delegation after the verified original JWT expires, but refuses its revoked session", async () => {
  vi.useFakeTimers();
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const issuer = "https://login.mcpjam.com";
  const clientId = "client_01K4C1TVPBE7JTBFQJF9SDW9P9";
  const original = await new SignJWT({ sid: "persist-session" }).setProtectedHeader({ alg: "RS256" }).setIssuer(issuer).setSubject(subject).setAudience(clientId).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const deps: AuthKitVerifyDeps = { clientId, resolveKey: (candidate) => candidate === issuer ? publicKey : null };
  mocks.verify.mockImplementation((token, _deps, options) => mocks.realVerify(token, deps, options));
  const cache = new RevokedSessionCache({ fetchPage: async () => ({ sessions: [], cursor: null, isDone: true, watermark: Date.now() }) });
  await cache.scan();
  setRevokedSessionCacheForTests(cache);
  const { getBearer, error } = await authorize(undefined, original, true);
  expect(error).toBeUndefined();
  vi.setSystemTime(Date.now() + 6 * 60_000);
  await cache.scan();
  await expect(mocks.realVerify(original, deps)).rejects.toThrow();
  expect(await getBearer!()).toBe("execution-token-1");
  expect(mocks.verify).toHaveBeenCalledOnce();
  const ingest = vi.fn(async (_url: unknown, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer execution-token-1");
    return Response.json({ version: 2 });
  });
  vi.stubGlobal("fetch", ingest);
  const { persistChatSessionToConvex } = await import("../chat-ingestion.js");
  expect(await persistChatSessionToConvex({ chatSessionId: "chat", projectId: "project-1", modelId: "model", modelSource: "mcpjam", origin: "playground", startedAt: Date.now(), authHeader: `Bearer ${await getBearer!()}` })).toMatchObject({ outcome: "saved", version: 2 });
  expect(ingest).toHaveBeenCalledOnce();
  cache.markRevokedLocally("persist-session");
  await expect(getBearer!()).rejects.toMatchObject({ code: "SESSION_REVOKED" });
  expect(mint).toHaveBeenCalledOnce();
});
