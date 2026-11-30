import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import type { UnauthorizedRefreshHandler } from "@mcpjam/sdk";
import { setRequestLocal } from "../../../middleware/request-local.js";

type RecordedConfig = { onUnauthorized?: UnauthorizedRefreshHandler };

const managers = vi.hoisted(
  () => [] as Array<{ configs: Record<string, RecordedConfig> }>,
);
const mintXaa = vi.hoisted(() =>
  vi.fn(async (_args: { bearerToken: unknown }) => ({
    accessToken: "xaa-token",
  })),
);

vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));

vi.mock("@mcpjam/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mcpjam/sdk")>();
  class RecordingManager {
    configs: Record<string, RecordedConfig>;
    disconnectServer = vi.fn(async () => undefined);
    disconnectAllServers = vi.fn(async () => undefined);
    constructor(configs: Record<string, RecordedConfig>) {
      this.configs = configs;
      managers.push(this);
    }
  }
  return { ...actual, MCPClientManager: RecordingManager };
});

vi.mock("../../../services/xaa-mint.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../services/xaa-mint.js")>()),
  mintXaaAccessToken: mintXaa,
}));

import { createManualHostedConnection } from "../auth.js";

const CONVEX = "https://convex.test";
const T0 = Date.UTC(2026, 10, 30, 12);

let requests: Array<{ route: string; headers: Record<string, string> }>;

const OAUTH_SERVER = {
  serverConfig: {
    transportType: "http",
    url: "https://mcp.example.test/mcp",
    useOAuth: true,
    name: "Example",
  },
  oauthAccessToken: "old-token",
};
const XAA_SERVER = {
  serverConfig: {
    transportType: "http",
    url: "https://xaa.example.test/mcp",
    secretsBoundOrigin: "https://xaa.example.test",
    useOAuth: false,
    useXaa: true,
    authServerMode: "mcpjam",
    name: "Cross-app",
  },
};
let authorized: Record<string, unknown>;

function routeOf(input: string | URL | Request) {
  return String(input).slice(CONVEX.length);
}

/**
 * A manager kept past its request (a v1 eval run, a detached op) refreshes a
 * server's OAuth token, or re-mints its cross-app access token, on a 401. For an `sk_` key the backend exchanged
 * (`MCPJAM_TOKEN_EXCHANGE`), the request's bearer is a token of at most 10
 * minutes that can't be renewed, so the refresh must not send it after it
 * has run out.
 */
describe("createManualHostedConnection's 401 refresh, for an exchanged API key", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    managers.length = 0;
    requests = [];
    authorized = OAUTH_SERVER;
    mintXaa.mockClear();
    vi.stubEnv("CONVEX_HTTP_URL", CONVEX);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "svc");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const route = routeOf(input);
        requests.push({
          route,
          headers: { ...(init?.headers as Record<string, string>) },
        });
        if (route === "/web/delegated-token") {
          return Response.json({
            ok: true,
            token: "delegated-jwt",
            expiresAt: Date.now() + 2 * 60 * 60 * 1000,
          });
        }
        if (route === "/web/oauth/force-refresh") {
          return Response.json({ accessToken: "refreshed-token" });
        }
        if (route !== "/web/authorize-batch") {
          throw new Error(`Unexpected fetch ${route}`);
        }
        return Response.json({
          results: {
            srv_1: {
              ok: true,
              role: "member",
              accessLevel: "project_member",
              permissions: { chatOnly: false },
              ...authorized,
            },
          },
        });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** Connects as an exchanged key with 60 s left; returns the 401 handler. */
  async function connectAsExchangedKey(workosUserId: string) {
    const app = new Hono().post("/", async (c) => {
      c.set("authMethod", "workos_api_key");
      c.set("workosUserId", workosUserId);
      c.set("mcpjamOrganizationId", "org_1");
      setRequestLocal(c, "exchangedConvexBearer", {
        token: "exchanged-jwt",
        expiresAt: Date.now() + 60_000,
      });
      await createManualHostedConnection(
        c,
        { projectId: "project-1", serverId: "srv_1" },
        z.object({ projectId: z.string(), serverId: z.string() }),
      );
      return c.text("ok");
    });
    expect((await app.request("/", { method: "POST" })).status).toBe(200);
    expect(requests[0]).toMatchObject({
      route: "/web/authorize-batch",
      headers: { Authorization: "Bearer exchanged-jwt" },
    });
    const handler = managers[0]?.configs.srv_1?.onUnauthorized;
    if (!handler) throw new Error("No 401 handler for srv_1");
    // The request is long gone and its token has 15 s left.
    vi.setSystemTime(T0 + 45_000);
    return () =>
      handler({
        serverId: "srv_1",
        error: Object.assign(new Error("HTTP 401"), { statusCode: 401 }),
      });
  }

  it("sends a bearer that is valid when the refresh runs, for the same user and organization", async () => {
    const refresh = await connectAsExchangedKey("workos|manual-refresh");
    await expect(refresh()).resolves.toMatchObject({
      accessToken: "refreshed-token",
    });

    const forceRefresh = requests.find(
      (r) => r.route === "/web/oauth/force-refresh",
    );
    expect(forceRefresh?.headers.Authorization).toBe("Bearer delegated-jwt");
    const mint = requests.find((r) => r.route === "/web/delegated-token");
    expect(mint?.headers).toMatchObject({
      "x-mcpjam-acting-as": "workos|manual-refresh",
      "x-mcpjam-acting-in-org": "org_1",
    });
  });

  it("re-mints a cross-app access token with a bearer resolved when it runs", async () => {
    authorized = XAA_SERVER;
    const remint = await connectAsExchangedKey("workos|xaa-remint");
    expect(mintXaa.mock.calls[0]?.[0].bearerToken).toBe("exchanged-jwt");

    await expect(remint()).resolves.toMatchObject({ accessToken: "xaa-token" });
    expect(mintXaa.mock.calls[1]?.[0].bearerToken).toBe("delegated-jwt");
    const mint = requests.find((r) => r.route === "/web/delegated-token");
    expect(mint?.headers).toMatchObject({
      "x-mcpjam-acting-as": "workos|xaa-remint",
      "x-mcpjam-acting-in-org": "org_1",
    });
  });
});
