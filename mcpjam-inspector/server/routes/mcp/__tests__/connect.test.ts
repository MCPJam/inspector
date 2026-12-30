import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { describeError } from "@mcpjam/sdk";
import { checkProperty } from "@mcpjam/testing/property";
import { WebRouteError } from "../../web/errors.js";
import { withConnectFailure } from "../../../utils/connect-failure.js";
import type { Hono } from "hono";
import {
  createMockMcpClientManager,
  createTestApp,
  type MockMCPClientManager,
} from "./helpers/index.js";

// This device has approved every stdio command: the per-device approval gate
// has its own suite, local-server-resolver.stdio-approval.test.ts.
vi.mock("../../../utils/stdio-command-approvals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/stdio-command-approvals.js")>()),
  checkStdioLaunchApproval: async () => ({ approval: "approved" as const }),
}));

const PROJECT_ID = "proj_test";
const SERVER_ID = "srv_test";
const SERVER_NAME = "test-server";

function authHeaders() {
  return {
    "Content-Type": "application/json",
    Authorization: "Bearer guest-bearer-test",
  };
}

function mockBatchAuthorizeFetch(
  responseBody: unknown,
  init?: { status?: number }
) {
  const status = init?.status ?? 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      return new Response(JSON.stringify(responseBody), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    })
  );
}

describe("POST /api/mcp/connect", () => {
  let mcpClientManager: MockMCPClientManager;
  let app: Hono;
  const originalConvexUrl = process.env.CONVEX_HTTP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://convex.example";
    mcpClientManager = createMockMcpClientManager();
    app = createTestApp(mcpClientManager, "connect");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalConvexUrl === undefined) delete process.env.CONVEX_HTTP_URL;
    else process.env.CONVEX_HTTP_URL = originalConvexUrl;
  });

  describe("validation", () => {
    it("returns 400 when serverId is missing", async () => {
      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID }),
      });

      expect(res.status).toBe(400);
      const data = (await res.json()) as { error?: string };
      expect(data.error).toBe("serverId is required");
    });

    it("returns 400 when resolver-path body is missing serverName", async () => {
      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID, serverId: SERVER_ID }),
      });

      expect(res.status).toBe(400);
      const data = (await res.json()) as { error?: string };
      expect(data.error).toBe("serverName is required with projectId");
    });

    it("returns 401 when projectId set but Authorization bearer is missing", async () => {
      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          serverId: SERVER_ID,
          serverName: SERVER_NAME,
        }),
      });

      expect(res.status).toBe(401);
    });

    it("returns 400 when projectId is missing (legacy body shape rejected)", async () => {
      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          serverId: SERVER_ID,
          serverConfig: { command: "node", args: ["server.js"] },
        }),
      });

      expect(res.status).toBe(400);
      const data = (await res.json()) as { error?: string };
      expect(data.error).toBe("projectId is required");
      // Legacy {serverConfig, serverId} body must NOT reach the manager.
      expect(mcpClientManager.connectToServer).not.toHaveBeenCalled();
    });

    it("returns 400 when request body is invalid JSON", async () => {
      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: "invalid-json",
      });

      expect(res.status).toBe(400);
    });
  });

  describe("STDIO connection", () => {
    it("resolves STDIO config from Convex and connects", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "stdio",
              command: "node",
              args: ["server.js"],
              env: { FOO: "bar" },
            },
          },
        },
      });

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          projectId: PROJECT_ID,
          serverId: SERVER_ID,
          serverName: SERVER_NAME,
        }),
      });

      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        success: boolean;
        status: string;
        initInfo: unknown;
      };
      expect(data.success).toBe(true);
      expect(data.status).toBe("connected");
      // Regression: the response now includes initInfo inline, matching the
      // hosted /api/web/servers/validate envelope. Without this, the
      // inspector client falls back to a fire-and-forget /init-info round
      // trip and the reconnect-warning indicator races against it on every
      // fresh connect (and shows permanently for servers that were
      // connected in a prior browser session).
      expect("initInfo" in data).toBe(true);

      // Manager is keyed by display name, not the Convex serverId — the rest
      // of the local API surface (tools list/execute, status) passes display
      // names from the UI.
      expect(mcpClientManager.disconnectServer).toHaveBeenCalledWith(
        SERVER_NAME
      );
      const callArgs = mcpClientManager.connectToServer.mock.calls[0];
      expect(callArgs[0]).toBe(SERVER_NAME);
      expect(callArgs[1]).toMatchObject({
        command: "node",
        args: ["server.js"],
        env: { FOO: "bar" },
      });
    });
  });

  describe("HTTP connection", () => {
    it("resolves HTTP config and attaches OAuth bearer when present", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "http",
              url: "http://localhost:3000/mcp",
              headers: { "X-Foo": "bar" },
              useOAuth: true,
            },
            oauthAccessToken: "oauth-token-123",
          },
        },
      });

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          projectId: PROJECT_ID,
          serverId: SERVER_ID,
          serverName: SERVER_NAME,
        }),
      });

      expect(res.status).toBe(200);
      const callArgs = mcpClientManager.connectToServer.mock.calls[0];
      expect(callArgs[0]).toBe(SERVER_NAME);
      // Resolver wraps the URL string in a URL object to match the legacy
      // connect path's shape (`new URL(...)`), so assert against `.href`.
      expect(callArgs[1].url).toBeInstanceOf(URL);
      expect(callArgs[1].url.href).toBe("http://localhost:3000/mcp");
      // OAuth bearer merged into requestInit.headers
      expect(callArgs[1].requestInit.headers).toMatchObject({
        "X-Foo": "bar",
        Authorization: "Bearer oauth-token-123",
      });
    });

    it("merges connectionDefaults (project headers, timeout, capabilities) onto resolved config", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "http",
              url: "http://localhost:3000/mcp",
              headers: { "X-Server-Default": "from-convex" },
              useOAuth: false,
            },
          },
        },
      });

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          projectId: PROJECT_ID,
          serverId: SERVER_ID,
          serverName: SERVER_NAME,
          connectionDefaults: {
            headers: {
              "X-Project-Default": "from-runtime",
              "X-Server-Default": "overridden-by-runtime",
            },
            timeoutMs: 12345,
            clientCapabilities: { sampling: { strategy: "auto" } },
          },
        }),
      });

      expect(res.status).toBe(200);
      const callArgs = mcpClientManager.connectToServer.mock.calls[0];
      const cfg = callArgs[1];
      // Project-default headers overlay Convex-stored server headers; the
      // server-default value is overridden by the runtime overlay.
      expect(cfg.requestInit.headers).toMatchObject({
        "X-Project-Default": "from-runtime",
        "X-Server-Default": "overridden-by-runtime",
      });
      expect(cfg.timeout).toBe(12345);
      // The runtime overlay survives verbatim. It is the client's own exact
      // set, and this client's "Skills over MCP" switch is off, so the local
      // seam adds no SEP-2640 skills extension to it.
      expect(cfg.clientCapabilities).toEqual({
        sampling: { strategy: "auto" },
      });
    });

    it("advertises Skills over MCP when the client's capabilities declare it", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "http",
              url: "http://localhost:3000/mcp",
              useOAuth: false,
            },
          },
        },
      });
      const declared = {
        sampling: { strategy: "auto" },
        extensions: { "io.modelcontextprotocol/skills": {} },
      };

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          projectId: PROJECT_ID,
          serverId: SERVER_ID,
          serverName: SERVER_NAME,
          connectionDefaults: { clientCapabilities: declared },
        }),
      });

      expect(res.status).toBe(200);
      const cfg = mcpClientManager.connectToServer.mock.calls[0][1];
      expect(cfg.clientCapabilities).toEqual(declared);
    });

    it("returns 401 when server requires OAuth but no token resolved", async () => {
      // The resolver now falls back to /web/oauth/force-refresh when the
      // authorize batch returns no access token, so we have to mock both
      // fetches: authorize returns the OAuth-required config, and the
      // force-refresh call reports the refresh token as invalid (the only
      // path that surfaces as a user-facing 401; transient refresh errors
      // bubble up as 502 by design).
      const authorizeBody = {
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "http",
              url: "http://localhost:3000/mcp",
              headers: {},
              useOAuth: true,
            },
            // no oauthAccessToken
          },
        },
      };
      const forceRefreshBody = {
        code: "refresh_token_invalid",
        message: "Hosted OAuth refresh token is no longer valid",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url;
          if (url.includes("/web/oauth/force-refresh")) {
            return new Response(JSON.stringify(forceRefreshBody), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify(authorizeBody), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }),
      );

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID, serverId: SERVER_ID, serverName: SERVER_NAME }),
      });

      expect(res.status).toBe(401);
      const data = (await res.json()) as {
        oauthRequired?: boolean;
        refreshTokenInvalid?: boolean;
      };
      expect(data.oauthRequired).toBe(true);
      expect(data.refreshTokenInvalid).toBe(true);
    });
  });

  describe("authorization failures", () => {
    it("propagates 403 from Convex when actor lacks access", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: false,
            status: 403,
            code: "FORBIDDEN",
            message: "Not a member of project",
          },
        },
      });

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID, serverId: SERVER_ID, serverName: SERVER_NAME }),
      });

      expect(res.status).toBe(403);
      expect(mcpClientManager.connectToServer).not.toHaveBeenCalled();
      expect(await res.json()).toMatchObject({
        success: false,
        error: "Not a member of project",
        normalized: {
          rawCode: 403,
          connectFailure: { step: "setup" },
        },
      });
    });

    it("returns 502 when Convex is unreachable", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("network down");
        })
      );

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID, serverId: SERVER_ID, serverName: SERVER_NAME }),
      });

      expect(res.status).toBe(502);
    });
  });

  describe("connection errors", () => {
    it("returns 500 and removes server when manager.connectToServer throws", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "stdio",
              command: "nonexistent",
              args: [],
              env: {},
            },
          },
        },
      });
      mcpClientManager.connectToServer.mockRejectedValue(
        new Error("Connection refused")
      );

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID, serverId: SERVER_ID, serverName: SERVER_NAME }),
      });

      expect(res.status).toBe(500);
      const data = (await res.json()) as {
        error?: string;
        details?: string;
        serverName?: string;
      };
      // The failure speaks for itself — no "Connection failed for server X:"
      // preamble in front of it. Which server failed rides on `serverName`,
      // for callers that need to attribute it without parsing prose.
      expect(data.error).toBe("Connection refused");
      expect(data.serverName).toBe(SERVER_NAME);
      expect(data.details).toBe("Connection refused");
      expect(data).toMatchObject({
        normalized: {
          connectFailure: {
            step: "connect",
            errorType: "error",
          },
        },
      });
      expect(mcpClientManager.removeServer).toHaveBeenCalledWith(SERVER_NAME);
    });

    it("disconnects existing connection before reconnecting", async () => {
      mockBatchAuthorizeFetch({
        results: {
          [SERVER_ID]: {
            ok: true,
            role: "owner",
            accessLevel: "project_member",
            permissions: { chatOnly: false },
            serverConfig: {
              transportType: "stdio",
              command: "node",
              args: [],
              env: {},
            },
          },
        },
      });

      const res = await app.request("/api/mcp/connect", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ projectId: PROJECT_ID, serverId: SERVER_ID, serverName: SERVER_NAME }),
      });

      expect(res.status).toBe(200);
      const disconnectOrder =
        mcpClientManager.disconnectServer.mock.invocationCallOrder[0];
      const connectOrder =
        mcpClientManager.connectToServer.mock.invocationCallOrder[0];
      expect(disconnectOrder).toBeLessThan(connectOrder);
    });
  });
});

describe("connection diagnostic projection", () => {
  it("attributes combined failures to the Streamable HTTP attempt regardless of the SSE fallback", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        const attempts = [
          [Object.assign(new Error(), { name: "SdkHttpError", status: 401 }), undefined],
          [Object.assign(new Error(), { name: "SdkHttpError", status: 503 }), "user_server"],
          [Object.assign(new Error(), { code: "ENETUNREACH" }), "network"],
          [new Error("timeout"), undefined],
        ] as const;
        const [streamableCause, expected] = draw.pick(attempts);
        const [cause] = draw.pick(attempts);
        const combined = Object.assign(new Error("combined", { cause }), {
          streamableCause,
        });
        const error = draw.pick([combined, new Error("wrapped", { cause: combined })]);
        const result = withConnectFailure(describeError(error), error, "connect");
        draw.saw(expected ?? "unknown");
        expect(result.connectFailure?.origin).toBe(expected);
      },
      { everyCase: true, maxCases: 32, maxMs: 100 },
    );
    expect(saw).toEqual({ user_server: 8, network: 8, unknown: 16 });
  });

  it("requires structured evidence of the failing hop", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        const step = draw.pick(["setup", "list_tools"] as const);
        const status = draw.pick([401, 403, 404, 429, 500, 502, 503, 504]);
        const message = "HTTP 500 ENOTFOUND";
        const transport = Object.assign(new Error(message), {
          name: "SdkHttpError",
          status,
        });
        const [error, origin] = draw.pick([
          [
            new Error(message, { cause: transport }),
            status === 500 || status === 503 ? "user_server" : undefined,
          ],
          [Object.assign(new Error(message), { code: "ENETUNREACH" }), "network"],
          [Object.assign(new Error(message), { code: "ECONNRESET" }), undefined],
          [Object.assign(new Error(message), { code: "ECONNREFUSED" }), undefined],
          [Object.assign(new Error(message), { code: "ETIMEDOUT" }), undefined],
          [Object.assign(new Error(message), { code: "ENOTFOUND" }), undefined],
          [Object.assign(new Error(message), { status }), undefined],
          [
            Object.assign(new Error(message, { cause: transport }), {
              streamableCause: new Error("timeout"),
            }),
            undefined,
          ],
        ] as const);
        const expected = step === "setup" ? undefined : origin;
        const result = withConnectFailure(describeError(error), error, step);
        draw.saw(expected ?? "unknown");
        expect(result.connectFailure?.origin).toBe(expected);
      },
      { everyCase: true, maxCases: 128, maxMs: 100 },
    );
    expect(saw).toEqual({ network: 8, user_server: 2, unknown: 118 });
  });

  it("distinguishes a credential refresh from a tool listing failure", () => {
    const normalized = describeError(new Error("opaque"));
    const error = new WebRouteError(503, "INTERNAL_ERROR", "unavailable");
    const listing = withConnectFailure(normalized, error, "list_tools");
    expect(listing.connectFailure?.step).toBe("list_tools");

    const result = withConnectFailure(
      normalized,
      error.withSetupFailureSource("oauth_refresh"),
      "list_tools",
    );
    expect(result.connectFailure?.step).toBe("setup");
    expect(result.connectFailure?.upstreamStatus).toBeUndefined();
  });

  it("preserves the original error when reading optional diagnostics throws", async () => {
    const { saw } = await checkProperty(
      (draw) => {
        const key = draw.pick(["name", "status", "statusCode", "cause"]);
        const throws = draw.pick([true, false]);
        const error = Object.defineProperty(new Error("private details"), key, {
          get() {
            if (throws) throw new Error("private getter");
            return key === "name" ? "TypeError" : key === "cause" ? undefined : 415;
          },
        });
        const original = Object.freeze(describeError(new Error("opaque")));
        const result = withConnectFailure(original, error, "list_tools");
        draw.saw(throws ? "unreadable" : "readable");
        if (throws) {
          expect(result).toBe(original);
        } else {
          expect(result.connectFailure).toMatchObject({
            step: "list_tools",
            errorType: key === "name" ? "type_error" : "error",
          });
          if (key === "status" || key === "statusCode") {
            expect(result.connectFailure?.upstreamStatus).toBe(415);
          }
        }
        expect(JSON.stringify(result)).not.toContain("private");
      },
      { everyCase: true, maxCases: 8, maxMs: 100 },
    );
    expect(saw).toMatchObject({ unreadable: 4, readable: 4 });
  });

  it("does not attribute a setup service refusal to the target server", () => {
    const cause = Object.assign(new Error("private details"), { status: 403 });
    const result = withConnectFailure(
      describeError(new Error("opaque")),
      new Error("could not load config", { cause }),
      "setup",
    );
    expect(result.connectFailure?.upstreamStatus).toBeUndefined();
    expect(result.connectFailure?.causeSlug).toBeUndefined();
  });
});
