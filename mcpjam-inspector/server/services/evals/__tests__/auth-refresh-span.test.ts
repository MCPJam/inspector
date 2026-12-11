import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCPClientManager } from "@mcpjam/sdk";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import {
  createAiSdkEvalTraceContext,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../eval-trace-capture";
import { toMCPServerConfig } from "../../../utils/local-server-resolver.js";
import { createAuthorizedManager } from "../../../routes/web/auth.js";
import { registerLocalMrtrCollector } from "../../../routes/mcp/mrtr.js";
import {
  ORDERS_READ_SCOPE,
  startLazyAuthServer,
  type LazyAuthServer,
} from "../../../../../sdk/tests/mock-servers/lazy-auth-server.js";

/**
 * A token refresh reaches the tool span through the real local hook: a stored
 * OAuth token that has expired, the resolver's `onUnauthorized`, the backend's
 * force-refresh route (stubbed here), and both engines' trace wrappers.
 */

const FORCE_REFRESH = "https://example.convex.site/web/oauth/force-refresh";
const ORIGINAL_CONVEX_HTTP_URL = process.env.CONVEX_HTTP_URL;
const realFetch = globalThis.fetch;

let server: LazyAuthServer;
let manager: MCPClientManager;

beforeEach(async () => {
  process.env.CONVEX_HTTP_URL = "https://example.convex.site";
  server = await startLazyAuthServer({ mode: "http401" });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await manager?.disconnectAllServers().catch(() => {});
  await server.close();
  if (ORIGINAL_CONVEX_HTTP_URL === undefined)
    delete process.env.CONVEX_HTTP_URL;
  else process.env.CONVEX_HTTP_URL = ORIGINAL_CONVEX_HTTP_URL;
});

/** Answers the force-refresh route with `reply`; everything else goes out. */
function stubForceRefresh(reply: () => Response) {
  const refreshes = vi.fn(reply);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === FORCE_REFRESH ? refreshes() : realFetch(input, init),
    ),
  );
  return refreshes;
}

/** The tool as the local Inspector hands it out, with an expired token. */
async function ordersTool() {
  const config = toMCPServerConfig(
    {
      ok: true as const,
      role: "owner",
      accessLevel: "project_member",
      permissions: { chatOnly: false },
      serverConfig: { transportType: "http", url: server.url, useOAuth: true },
      oauthAccessToken: server.mintAccessToken([ORDERS_READ_SCOPE], {
        expiresInSeconds: 0,
      }),
    },
    {
      refreshContext: {
        bearerToken: "bearer-token",
        projectId: "project-1",
        serverId: "server-1",
        serverName: "Orders",
        connectionId: "cred-1",
      },
    },
  );
  manager = new MCPClientManager();
  registerLocalMrtrCollector(manager, "orders");
  await manager.connectToServer("orders", config);
  return (await manager.getToolsForAiSdk("orders")).get_my_orders!;
}

/** Runs the call through one engine's trace wrapper; returns its tool span. */
async function toolSpan(
  engine: "eval" | "hosted",
  tool: Record<string, unknown>,
): Promise<EvalTraceSpan | undefined> {
  const call = { toolCallId: "c1", messages: [] };
  let spans: EvalTraceSpan[] = [];
  let wrapped: Record<string, { execute: (...args: unknown[]) => unknown }>;
  if (engine === "eval") {
    const ctx = createAiSdkEvalTraceContext(Date.now());
    wrapped = wrapToolSetForEvalTrace({ get_my_orders: tool }, ctx) as never;
    spans = ctx.recordedSpans;
  } else {
    wrapped = wrapBackendToolsForTrace(
      { get_my_orders: tool },
      { runStartedAt: Date.now(), promptIndex: 0, stepIndex: 0, spans },
    ) as never;
  }
  await Promise.resolve(wrapped.get_my_orders!.execute({}, call)).catch(
    () => undefined,
  );
  return spans.find((span) => span.category === "tool");
}

describe.each(["eval", "hosted"] as const)("on the %s engine", (engine) => {
  it("the tool span carries the refresh and no error", async () => {
    const refreshes = stubForceRefresh(() =>
      Response.json({
        accessToken: server.mintAccessToken([ORDERS_READ_SCOPE]),
      }),
    );
    const span = await toolSpan(engine, await ordersTool());
    expect(refreshes).toHaveBeenCalledTimes(1);
    expect(span).toMatchObject({
      status: "ok",
      mcpRequestCount: 2,
      authRefresh: { count: 1, ms: expect.any(Number) },
    });
    expect(span?.authRefresh).not.toHaveProperty("failed");
    expect(span).not.toHaveProperty("errorType");
  });

  it("a sign-in with no refresh token keeps the challenge and no refresh", async () => {
    // The backend's reply for a login that has no refresh token.
    const refreshes = stubForceRefresh(() =>
      Response.json(
        {
          success: false,
          code: "refresh_token_invalid",
          refreshTokenUnavailable: true,
          cleared: false,
          message: "Sign in again to continue this call.",
        },
        { status: 401 },
      ),
    );
    const span = await toolSpan(engine, await ordersTool());
    expect(refreshes).toHaveBeenCalledTimes(1);
    expect(span).toMatchObject({
      status: "error",
      errorType: "401",
      authChallenge: { kind: "http_401", status: 401 },
    });
    expect(span).not.toHaveProperty("authRefresh");
  });
});

it("keeps a tokenless discovery sign-in challenge without recording a refresh", async () => {
  const authorize = vi.fn(() =>
    Response.json({
      results: {
        orders: {
          ok: true,
          role: "owner",
          accessLevel: "project_member",
          permissions: { chatOnly: false },
          serverConfig: {
            transportType: "http",
            url: server.url,
            authMethod: "auto",
          },
        },
      },
    }),
  );
  const forceRefresh = vi.fn(() => new Response(null, { status: 500 }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "https://example.convex.site/web/authorize-batch")
        return authorize();
      if (String(input) === FORCE_REFRESH) return forceRefresh();
      return realFetch(input, init);
    }),
  );
  ({ manager } = await createAuthorizedManager(
    {},
    "bearer-token",
    "project-1",
    ["orders"],
    10_000,
    undefined,
    undefined,
    { mrtrInputCollectorForServer: () => undefined },
  ));
  registerLocalMrtrCollector(manager, "orders");
  const tool = (await manager.getToolsForAiSdk("orders")).get_my_orders!;
  const span = await toolSpan("hosted", tool);

  expect(authorize).toHaveBeenCalledTimes(1);
  expect(forceRefresh).not.toHaveBeenCalled();
  expect(server.requests.filter((request) => request.toolName === "get_my_orders"))
    .toMatchObject([{ status: 401 }]);
  expect(server.requests.some((request) => request.path === "/token")).toBe(
    false,
  );
  expect(span).toMatchObject({
    authChallenge: { kind: "http_401", status: 401 },
  });
  expect(span).not.toHaveProperty("authRefresh");
});
