/**
 * The hosted end of the shared sign-in proxy, and a real MCP client talking
 * through both ends to a real MCP server. The shared token is added here and
 * is on nothing the local app sends or gets back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { MCPClientManager, type HttpServerConfig } from "@mcpjam/sdk";
import {
  SHARED_SIGN_IN_PROXY_HEADER,
  SHARED_SIGN_IN_PROXY_PATH,
  sharedSignInProxyPath,
} from "../../../../shared/shared-sign-in-proxy.js";
import { startTicketHttp } from "../../mcp/__tests__/helpers/ticket-server.js";
import { pointAtSharedProxy } from "../../../utils/shared-sign-in-proxy.js";
import { BlockedEgressTargetError } from "../../../utils/hosted-egress-guard.js";
import { ErrorCode, WebRouteError } from "../errors.js";
import sharedSignInProxy, {
  resetSharedSignInProxy,
} from "../shared-sign-in-proxy.js";

const state = vi.hoisted(() => ({
  hosted: true,
  createAuthorizedManager: vi.fn(),
  report: vi.fn(),
}));
vi.mock("../../../utils/route-error-report.js", async (original) => ({
  ...(await original<typeof import("../../../utils/route-error-report.js")>()),
  reportRouteFailure: state.report,
}));
vi.mock("../../../config.js", async (original) => ({
  ...(await original<typeof import("../../../config.js")>()),
  get HOSTED_MODE() {
    return state.hosted;
  },
}));
vi.mock("../../../middleware/bearer-auth.js", () => ({
  bearerAuthMiddleware: async (
    c: {
      req: { header: (name: string) => string | undefined };
      json: Function;
    },
    next: () => Promise<void>,
  ) =>
    c.req.header("authorization")
      ? next()
      : c.json({ code: "UNAUTHORIZED", message: "Bearer token required" }, 401),
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-bearer",
}));
vi.mock("../auth.js", () => ({
  callerContextFromHono: () => ({
    authMethod: "authkit_jwt",
    workosUserId: "member",
  }),
  createAuthorizedManager: state.createAuthorizedManager,
}));

const SHARED_TOKEN = "shared-access-token";
const MEMBER = "Bearer member-jwt";
const target = { projectId: "p1", serverId: "s1", connectionId: "acct1" };
const path = sharedSignInProxyPath(target);
const ping = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });

const app = new Hono();
app.route(SHARED_SIGN_IN_PROXY_PATH, sharedSignInProxy);

const upstream = vi.fn<typeof fetch>();
const disconnect = vi.fn(async () => {});

/** What `createAuthorizedManager` answers for a member of the project. */
function authorized(
  config: Partial<HttpServerConfig> = {},
  accountKind: string | undefined = "shared",
) {
  return {
    authenticatedUserId: "user-1",
    authorizedAccountKinds: { s1: accountKind },
    authorizedServerConfigs: {
      s1: {
        url: "https://mcp.example.test/mcp",
        requestInit: { headers: { Authorization: `Bearer ${SHARED_TOKEN}` } },
        baseFetch: upstream,
        ...config,
      },
    },
    manager: { disconnectAllServers: disconnect },
  };
}

function send(init: RequestInit = {}) {
  return app.request(path, {
    method: "POST",
    body: init.method && init.method !== "POST" ? undefined : ping,
    ...init,
    headers: {
      authorization: MEMBER,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

/** The headers of the nth request that reached the MCP server. */
const upstreamHeaders = (call = 0) =>
  new Headers(upstream.mock.calls[call]?.[1]?.headers);

beforeEach(() => {
  state.hosted = true;
  resetSharedSignInProxy();
  disconnect.mockClear();
  state.report.mockClear();
  upstream
    .mockReset()
    .mockImplementation(async () =>
      Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
    );
  state.createAuthorizedManager.mockReset().mockResolvedValue(authorized());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("shared sign-in proxy", () => {
  it("adds the shared token and drops the member's own", async () => {
    const response = await send({ headers: { "mcp-param-region": "eu" } });
    expect(response.status).toBe(200);
    expect(response.headers.get(SHARED_SIGN_IN_PROXY_HEADER)).toBe("forwarded");
    expect(await response.text()).not.toContain(SHARED_TOKEN);
    expect(upstreamHeaders().get("authorization")).toBe(
      `Bearer ${SHARED_TOKEN}`,
    );
    expect(JSON.stringify([...upstreamHeaders()])).not.toContain("member-jwt");
    // The account the local app named is the one that is authorized.
    expect(state.createAuthorizedManager.mock.calls[0]?.slice(1, 4)).toEqual([
      "convex-bearer",
      "p1",
      ["s1"],
    ]);
    expect(state.createAuthorizedManager.mock.calls[0]?.[7]).toMatchObject({
      connectionIds: { s1: "acct1" },
    });
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("forwards an Mcp-Param header it can't check", async () => {
    // Streamable HTTP, 2026-07-28: an intermediate server that doesn't
    // recognize an Mcp-Param header MUST forward it and otherwise ignore it.
    await send({ headers: { "mcp-param-region": "eu" } });
    expect(upstreamHeaders().get("mcp-param-region")).toBe("eu");
  });

  it("passes an event stream through as it arrives", async () => {
    const event = `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n\n`;
    let finish = () => {};
    upstream.mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(event));
              finish = () => controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const response = await send({ method: "GET" });
    const reader = response.body!.getReader();
    // Read before the server ends its stream.
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain("list_changed");
    finish();
    expect((await reader.read()).done).toBe(true);
  });

  it.each(["personal", "uploaded", undefined])(
    "refuses an account that isn't shared (%s)",
    async (kind) => {
      state.createAuthorizedManager.mockResolvedValue({
        ...authorized(),
        authorizedAccountKinds: { s1: kind },
      });
      const response = await send();
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        details: { reason: "not_shared" },
      });
      expect(upstream).not.toHaveBeenCalled();
    },
  );

  it("refuses someone who isn't in the project", async () => {
    state.createAuthorizedManager.mockRejectedValue(
      new WebRouteError(403, ErrorCode.FORBIDDEN, "Not a project member"),
    );
    const response = await send();
    expect(response.status).toBe(403);
    expect(response.headers.has(SHARED_SIGN_IN_PROXY_HEADER)).toBe(false);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("needs an MCPJam sign-in", async () => {
    const response = await app.request(path, { method: "POST", body: ping });
    expect(response.status).toBe(401);
    expect(state.createAuthorizedManager).not.toHaveBeenCalled();
  });

  it("isn't served by a local app", async () => {
    state.hosted = false;
    expect((await send()).status).toBe(404);
    expect(state.createAuthorizedManager).not.toHaveBeenCalled();
  });

  it("takes only MCP's own methods", async () => {
    const response = await send({ method: "PUT" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST, DELETE");
  });

  it.each([
    { preferSSE: true },
    { url: "https://mcp.example.test/sse" },
    { url: undefined },
  ])("refuses a server without Streamable HTTP: %j", async (config) => {
    state.createAuthorizedManager.mockResolvedValue(
      authorized(config as Partial<HttpServerConfig>),
    );
    const response = await send();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      details: { reason: "unsupported_transport" },
    });
  });

  it("refuses a body that isn't one MCP message", async () => {
    expect((await send({ body: "not json" })).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("says a private server can't be reached", async () => {
    upstream.mockRejectedValue(new BlockedEgressTargetError("blocked"));
    const response = await send();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      message: expect.stringContaining("Sign in with your own account"),
      details: { reason: "private_server" },
    });
  });

  it.each([
    ["MCPJam's own", "mcpjam_internal"],
    ["the MCP server's", "user_server_hop"],
  ])("reports an unexpected failure as %s", async (_, hop) => {
    const failure = new Error("boom");
    if (hop === "mcpjam_internal")
      state.createAuthorizedManager.mockRejectedValue(failure);
    else upstream.mockRejectedValue(failure);
    expect((await send()).status).toBeGreaterThanOrEqual(500);
    expect(state.report).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      failure,
      expect.objectContaining({ hop }),
    );
  });

  describe("when the server rejects the shared token", () => {
    const rejected = () => new Response(null, { status: 401 });

    it("refreshes once and sends the request again", async () => {
      const onUnauthorized = vi.fn(async () => ({ accessToken: "renewed" }));
      state.createAuthorizedManager.mockResolvedValue(
        authorized({ onUnauthorized }),
      );
      upstream.mockImplementationOnce(async () => rejected());
      expect((await send()).status).toBe(200);
      expect(onUnauthorized).toHaveBeenCalledOnce();
      expect(upstreamHeaders(1).get("authorization")).toBe("Bearer renewed");
      // The held config has the rejected token, so the next request asks again.
      await send();
      expect(state.createAuthorizedManager).toHaveBeenCalledTimes(2);
    });

    it("answers 424, not 401, when the new one is rejected too", async () => {
      state.createAuthorizedManager.mockResolvedValue(
        authorized({
          onUnauthorized: async () => ({ accessToken: "renewed" }),
        }),
      );
      upstream.mockImplementation(async () => rejected());
      const response = await send();
      expect(response.status).toBe(424);
      expect(await response.json()).toMatchObject({
        message: expect.stringContaining("project admin"),
        details: { reason: "shared_sign_in_rejected" },
      });
      expect(response.headers.has(SHARED_SIGN_IN_PROXY_HEADER)).toBe(false);
    });

    it("answers 424 when the account has no token left", async () => {
      state.createAuthorizedManager.mockRejectedValue(
        new WebRouteError(401, ErrorCode.UNAUTHORIZED, "Sign in to s1", {
          oauthRequired: true,
        }),
      );
      expect((await send()).status).toBe(424);
    });
  });

  it("asks the backend once for requests close together, and again later", async () => {
    vi.useFakeTimers({ now: 0 });
    await send();
    await send();
    expect(state.createAuthorizedManager).toHaveBeenCalledTimes(1);
    vi.setSystemTime(20_000);
    await send();
    expect(state.createAuthorizedManager).toHaveBeenCalledTimes(2);
  });

  it("never serves one caller's authorization to another", async () => {
    await send();
    await send({ headers: { authorization: "Bearer someone-else" } });
    expect(state.createAuthorizedManager).toHaveBeenCalledTimes(2);
  });

  it("asks again after a refused authorization", async () => {
    state.createAuthorizedManager.mockRejectedValueOnce(
      new WebRouteError(503, ErrorCode.SERVER_UNREACHABLE, "Backend down"),
    );
    expect((await send()).status).toBe(503);
    expect((await send()).status).toBe(200);
  });

  it("limits refused authorizations across token changes before calling the backend", async () => {
    state.createAuthorizedManager.mockResolvedValue(authorized({}, "personal"));
    for (let i = 0; i < 120; i += 1) expect((await send()).status).toBe(403);
    const response = await send({
      headers: { authorization: "Bearer refreshed" },
    });
    expect(response.status).toBe(429);
    expect(state.createAuthorizedManager).toHaveBeenCalledTimes(120);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("limits one person's requests to one server", async () => {
    for (let i = 0; i < 600; i += 1) await send();
    const response = await send();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(upstream).toHaveBeenCalledTimes(600);
  });
});

describe("a local MCP client through the proxy", () => {
  it("uses the server without ever holding the shared token", async () => {
    const tickets = await startTicketHttp();
    const seenByServer: Array<string | null> = [];
    const network = globalThis.fetch;
    state.createAuthorizedManager.mockResolvedValue(
      authorized({
        url: tickets.url,
        baseFetch: (input, init) => {
          seenByServer.push(new Headers(init?.headers).get("authorization"));
          return network(input, init);
        },
      }),
    );
    vi.stubEnv("MCPJAM_HOSTED_API_URL", "https://hosted.example.test");
    const sentByLocalApp: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        expect(url.origin).toBe("https://hosted.example.test");
        sentByLocalApp.push(new Headers(init?.headers).get("authorization"));
        return app.request(url.pathname, init);
      },
    );

    state.hosted = false;
    const config = pointAtSharedProxy(
      { url: "https://mcp.example.test/mcp" },
      { ...target, serverName: "Tickets" },
      "member-jwt",
    );
    state.hosted = true;
    const manager = new MCPClientManager();
    try {
      await manager.connectToServer("tickets", config);
      const { tools } = await manager.listTools("tickets");
      expect(tools.map((tool) => tool.name)).toContain("lookup_ticket");
      const result = await manager.executeTool("tickets", "lookup_ticket", {
        id: "123",
      });
      expect(JSON.stringify(result)).toContain("open");
      expect(new Set(sentByLocalApp)).toEqual(new Set([MEMBER]));
      expect(new Set(seenByServer)).toEqual(
        new Set([`Bearer ${SHARED_TOKEN}`]),
      );
      expect(JSON.stringify(manager.getServerConfig("tickets"))).not.toContain(
        SHARED_TOKEN,
      );
    } finally {
      await manager.disconnectAllServers();
      await tickets.close();
    }
  });
});
