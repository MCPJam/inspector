import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const deployment = vi.hoisted(() => ({ hosted: true }));
vi.mock("../../config.js", () => ({
  get HOSTED_MODE() {
    return deployment.hosted;
  },
}));
import { Hono } from "hono";
import type { Context } from "hono";

const mocks = vi.hoisted(() => ({ verify: vi.fn(), query: vi.fn() }));
vi.mock("../../services/authkit-jwt.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/authkit-jwt.js")>()),
  verifyAuthKitToken: mocks.verify,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth = vi.fn();
    query = mocks.query;
  },
}));

import { AuthKitVerificationError } from "../../services/authkit-jwt.js";
import {
  RevokedSessionCache,
  setRevokedSessionCacheForTests,
} from "../../services/revoked-session-cache.js";
import { grantBehind, releaseRunBearer } from "../../services/run-tokens.js";
import {
  getBackgroundGrantForRequest,
  getBackgroundRunBearerForRequest,
  getConvexBearerForApprovedAction,
} from "../v1-convex-token.js";
import { reviewerAuthorizerFor } from "../../routes/shared/reviewer-attempts.js";

const MINUTE = 60_000;
const backend = vi.fn();
let sid: string;
let sessionNumber = 0;

type Sent = { path: string; headers: Record<string, string>; body: any };
function sent(): Sent[] {
  return backend.mock.calls.map(([url, init]) => ({
    path: new URL(String(url)).pathname,
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }));
}

/** Runs `fn` inside a live request, as the routes do. */
async function inRequest<T>(
  fn: (c: Context) => Promise<T>,
  {
    token = "browser-token",
    seed,
  }: { token?: string; seed?: (c: Context) => void } = {},
) {
  let result: T | undefined;
  let error: unknown;
  const app = new Hono();
  app.get("/", async (c) => {
    c.set("authMethod", "authkit_jwt");
    seed?.(c);
    try {
      result = await fn(c);
    } catch (cause) {
      error = cause;
    }
    return c.json({ ok: !error });
  });
  await app.request("/", { headers: { Authorization: `Bearer ${token}` } });
  return { result, error };
}

function granted(token = "grant-token-1") {
  return Response.json({
    ok: true,
    token,
    expiresAt: Date.now() + 30 * MINUTE,
    grantId: "grant_1",
    budgetEndsAt: Date.now() + 12 * 60 * MINUTE,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  deployment.hosted = true;
  sid = `session-grant-${++sessionNumber}`;
  mocks.verify.mockResolvedValue({ sub: "user_workos_1", sid });
  mocks.query.mockResolvedValue([
    { _id: "project-1", organizationId: "project-org" },
  ]);
  backend.mockImplementation(async (url: string) =>
    new URL(url).pathname === "/web/token-exchange"
      ? granted()
      : Response.json({
          ok: true,
          token: "acting-as-token",
          expiresAt: Date.now() + 2 * 60 * MINUTE,
        }),
  );
  vi.stubGlobal("fetch", backend);
  vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");
  vi.stubEnv("CONVEX_HTTP_URL", "https://example.convex.site");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token-for-tests");
  vi.stubEnv("MCPJAM_TOKEN_EXCHANGE", "on");
});

afterEach(() => {
  setRevokedSessionCacheForTests(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("a run started from a browser session", () => {
  it("runs on a grant made from the session, not on acting-as, and ends it when released", async () => {
    const { result: getBearer, error } = await inRequest((c) =>
      getBackgroundRunBearerForRequest(c, "project-1", {
        run: { kind: "swarm_run", id: "launch-1" },
      }),
    );
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("grant-token-1");
    const [exchange] = sent();
    expect(exchange).toMatchObject({
      path: "/web/token-exchange",
      headers: { Authorization: "Bearer browser-token" },
      body: {
        subject_token_type: "session",
        background: {
          runKind: "swarm_run",
          runId: "launch-1",
          projectId: "project-1",
        },
      },
    });
    // A first-party session only: no MCP resource audience here.
    expect(mocks.verify).toHaveBeenCalledWith("browser-token");
    expect(sent().some((call) => call.headers["x-mcpjam-acting-as"])).toBe(
      false,
    );
    expect(mocks.query).not.toHaveBeenCalled();

    await releaseRunBearer(getBearer);
    expect(sent().at(-1)).toMatchObject({
      path: "/web/token-revoke-grant",
      headers: { Authorization: "Bearer grant-token-1" },
      body: { grantId: "grant_1" },
    });
  });

  it("keeps the per-use session check a delegated run has", async () => {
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
    const { result: getBearer } = await inRequest((c) =>
      getBackgroundRunBearerForRequest(c, "project-1", {
        requireFreshSessionOnUse: true,
        run: { kind: "chat_turn" },
      }),
    );
    expect(await getBearer!()).toBe("grant-token-1");
    cache.markRevokedLocally(sid);
    await expect(getBearer!()).rejects.toMatchObject({ status: 401 });
    await releaseRunBearer(getBearer);
  });

  it("delegates as before for a token minted for the MCP resource", async () => {
    mocks.verify.mockImplementation(async (_token, _deps, options) => {
      if (!options?.allowMcpResourceAudience)
        throw new AuthKitVerificationError("unexpected audience");
      return { sub: "user_workos_1", sid };
    });
    const { result: getBearer, error } = await inRequest((c) =>
      getBackgroundRunBearerForRequest(c, "project-1", {
        run: { kind: "swarm_run" },
      }),
    );
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("acting-as-token");
    expect(sent().map((call) => call.path)).not.toContain(
      "/web/token-exchange",
    );
    expect(grantBehind(getBearer)).toBeUndefined();
  });

  it.each([
    ["the switch is off", () => vi.stubEnv("MCPJAM_TOKEN_EXCHANGE", "off")],
    ["the run names no kind", () => {}],
  ])("delegates as before when %s", async (name, arrange) => {
    arrange();
    const { result: getBearer } = await inRequest((c) =>
      getBackgroundRunBearerForRequest(
        c,
        "project-1",
        name === "the switch is off" ? { run: { kind: "goal_run" } } : {},
      ),
    );
    expect(await getBearer!()).toBe("acting-as-token");
    expect(sent().map((call) => call.path)).not.toContain(
      "/web/token-exchange",
    );
  });

  it("delegates as before against a backend without grants", async () => {
    backend.mockImplementation(async (url: string) =>
      new URL(url).pathname === "/web/token-exchange"
        ? new Response("No matching routes found", { status: 404 })
        : Response.json({
            ok: true,
            token: "acting-as-token",
            expiresAt: Date.now() + 2 * 60 * MINUTE,
          }),
    );
    const { result: getBearer, error } = await inRequest((c) =>
      getBackgroundRunBearerForRequest(c, "project-1", {
        run: { kind: "swarm_run" },
      }),
    );
    expect(error).toBeUndefined();
    expect(await getBearer!()).toBe("acting-as-token");
  });

  it("passes the backend's refusal on, and starts nothing", async () => {
    backend.mockResolvedValue(
      Response.json(
        {
          ok: false,
          reason: "project_unavailable",
          error: "No access to this project.",
        },
        { status: 403 },
      ),
    );
    const { result, error } = await inRequest((c) =>
      getBackgroundRunBearerForRequest(c, "project-1", {
        run: { kind: "swarm_run" },
      }),
    );
    expect(result).toBeUndefined();
    expect(error).toMatchObject({
      status: 403,
      message: "No access to this project.",
    });
    expect(sent()).toHaveLength(1);
  });
});

describe("a reviewer attempt", () => {
  it.each([
    [
      "refuses",
      () => Response.json({ ok: false, error: "No access." }, { status: 403 }),
      403,
    ],
    ["fails", () => new Response("", { status: 500 }), 502],
  ])(
    "stops when the backend %s its grant, rather than using the request's bearer",
    async (_, answer, status) => {
      backend.mockImplementation(async () => answer());
      const { result, error } = await inRequest((c) =>
        reviewerAuthorizerFor(c, "browser-token", "project-1", "server-1"),
      );
      expect(result).toBeUndefined();
      expect(error).toMatchObject({ status });
    },
  );

  it("keeps the request's bearer, as before, when a backend without grants can't delegate", async () => {
    backend.mockImplementation(async () => new Response("", { status: 404 }));
    const { result, error } = await inRequest((c) =>
      reviewerAuthorizerFor(c, "browser-token", "project-1", "server-1"),
    );
    expect(error).toBeUndefined();
    expect(result).toBeTypeOf("function");
    expect(sent().map((call) => call.path)).toContain("/web/token-exchange");
  });
});

describe("a run started with an sk_ key", () => {
  const asKey = (c: Context) => {
    c.set("authMethod", "workos_api_key");
    c.set("workosUserId", "user_workos_1");
    c.set("mcpjamOrganizationId", "org_1");
  };

  it("runs on a grant made from the key itself", async () => {
    const { result: grant } = await inRequest(
      (c) => getBackgroundGrantForRequest(c, "project-1", { kind: "eval_run" }),
      { token: "sk_live_key_value", seed: asKey },
    );
    expect(grant?.current()).toBe("grant-token-1");
    expect(sent()[0]).toMatchObject({
      path: "/web/token-exchange",
      body: {
        subject_token_type: "api_key",
        subject_token: "sk_live_key_value",
        surface: "rest",
        background: { runKind: "eval_run", projectId: "project-1" },
      },
    });
    expect(sent()[0].headers).not.toHaveProperty("Authorization");
    await grant?.release();
  });

  it("gets no grant for an agent or a bot, whose exchanges come later", async () => {
    for (const authMethod of ["workos_agent", "slack_service"]) {
      const { result } = await inRequest(
        (c) =>
          getBackgroundGrantForRequest(c, "project-1", { kind: "goal_run" }),
        { seed: (c) => c.set("authMethod", authMethod) },
      );
      expect(result).toBeUndefined();
    }
    expect(backend).not.toHaveBeenCalled();
  });

  it("exchanges the key once, uncached, for an approved action", async () => {
    backend.mockImplementation(async () =>
      Response.json({
        ok: true,
        token: "action-token",
        expiresAt: Date.now() + MINUTE,
      }),
    );
    const { result } = await inRequest(
      (c) => getConvexBearerForApprovedAction(c, "action_1"),
      { token: "sk_live_key_value", seed: asKey },
    );
    expect(result).toBe("action-token");
    expect(sent()).toHaveLength(1);
    expect(sent()[0].body).toMatchObject({
      subject_token_type: "api_key",
      subject_token: "sk_live_key_value",
      attribution: { agentActionId: "action_1" },
    });
  });

  it("mints for an approved action as before against a backend without the exchange", async () => {
    backend.mockImplementation(async (url: string) =>
      new URL(url).pathname === "/web/token-exchange"
        ? new Response("", { status: 404 })
        : Response.json({
            ok: true,
            token: "acting-as-token",
            expiresAt: Date.now() + MINUTE,
          }),
    );
    const { result } = await inRequest(
      (c) => getConvexBearerForApprovedAction(c, "action_1"),
      { token: "sk_live_key_value", seed: asKey },
    );
    expect(result).toBe("acting-as-token");
    expect(sent().at(-1)?.headers).toMatchObject({
      "x-mcpjam-acting-as": "user_workos_1",
      "x-mcpjam-agent-action-id": "action_1",
    });
  });
});
