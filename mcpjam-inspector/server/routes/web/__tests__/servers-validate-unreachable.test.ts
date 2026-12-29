import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { HOSTED_MODE } from "../../../config.js";
import { HOSTED_TRANSPORT_FAILURE_DETAIL } from "../../../utils/hosted-doctor-redaction.js";

/**
 * BB-48. A hosted connect to a well-formed but unreachable URL must come back
 * as a 4xx carrying the reason, not as a `502 SERVER_UNREACHABLE`: the hosted
 * edge replaces an origin 5xx with its own error page, which discards the JSON
 * envelope, and the browser is then left with a bare "Request failed (502)"
 * and nothing to show the user once the toast clears.
 */

const { mcpClientManagerMock, getToolsForAiSdkMock, disconnectAllServersMock } =
  vi.hoisted(() => ({
    mcpClientManagerMock: vi.fn(),
    getToolsForAiSdkMock: vi.fn(),
    disconnectAllServersMock: vi.fn(),
  }));

// Exercise both projections in a single run, regardless of the build default.
vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config.js")>()),
  get HOSTED_MODE() {
    return process.env.VITE_MCPJAM_HOSTED_MODE === "true";
  },
}));

// The inspection snapshot and its fire-and-forget Convex write are not what
// this file is about: stubbed so the success case exercises the route's own
// envelope rather than the exporter's manager calls or a live Convex mutation.
vi.mock("../../../utils/export-helpers.js", () => ({
  exportSingleServerForInspection: vi.fn(async () => ({ tools: [] })),
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    async mutation() {
      return null;
    }
  },
}));

vi.mock("@mcpjam/sdk", async () => {
  const actual = await vi.importActual<typeof import("@mcpjam/sdk")>(
    "@mcpjam/sdk",
  );
  return {
    ...actual,
    MCPClientManager: mcpClientManagerMock.mockImplementation(function () {
      return {
        getToolsForAiSdk: getToolsForAiSdkMock,
        disconnectAllServers: disconnectAllServersMock,
        setPerRequestLogLevel: vi.fn(),
        getInitializationInfo: vi.fn(() => ({
          serverInfo: { name: "test-server", version: "1.0.0" },
        })),
      };
    }),
  };
});

const { default: serversRoute, remainingServerCheckBudget } = await import(
  "../servers.js"
);

// The failure the SDK raises for a hostname that does not resolve. The wording
// matters: `mapTargetServerError` only downgrades a connection-class failure
// whose message positively names an MCP server, so MCPJam's own hops keep
// their 5xx.
const UNREACHABLE_ERROR = new Error(
  'Failed to connect to MCP server "srv_1" using HTTP transports. ' +
    "Streamable HTTP error: fetch failed. SSE error: getaddrinfo ENOTFOUND " +
    "no-such-mcp-server.example.",
);

function authorizeBatchResponse() {
  return new Response(
    JSON.stringify({
      results: {
        srv_1: {
          ok: true,
          role: "member",
          accessLevel: "project_member",
          permissions: { chatOnly: false },
          serverConfig: {
            transportType: "http",
            url: "https://no-such-mcp-server.example/mcp",
          },
        },
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function postValidate(body: unknown = { projectId: "prj_1", serverId: "srv_1" }) {
  return serversRoute.request("/validate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
}

describe("hosted /api/web/servers/validate — unreachable target", () => {
  const originalFetch = global.fetch;
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    global.fetch = vi.fn(async () => authorizeBatchResponse()) as typeof fetch;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    global.fetch = originalFetch;
    if (originalConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
    }
  });

  it("answers 424 with the failure reason instead of a body-less 502", async () => {
    getToolsForAiSdkMock.mockRejectedValue(UNREACHABLE_ERROR);

    const res = await postValidate();

    expect(res.status).toBe(424);
    const body = (await res.json()) as {
      error?: string;
      message?: string;
      code?: string;
    };
    const reason = body.message ?? body.error ?? "";
    if (HOSTED_MODE) {
      expect(reason).toBe(HOSTED_TRANSPORT_FAILURE_DETAIL);
      expect(JSON.stringify(body)).not.toContain("no-such-mcp-server.example");
    } else {
      expect(reason).toContain("Couldn't reach the MCP server");
      expect(reason).toContain("ENOTFOUND");
    }
    expect(body.code).toBe("SERVER_UNREACHABLE");
    expect(body).toMatchObject({
      normalized: {
        slug: "transport/enotfound",
        connectFailure: { step: "reach" },
      },
    });
  });

  it("preserves only definitive network evidence through hosted projection", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    const { saw } = await checkProperty(
      async (draw) => {
        const code = draw.pick(["ENETUNREACH", "ENOTFOUND", "ECONNREFUSED"]);
        const cause = Object.assign(new Error("private.invalid"), { code });
        getToolsForAiSdkMock.mockRejectedValueOnce(
          new Error('Failed to connect to MCP server "srv_1": fetch failed', { cause }),
        );
        const res = await postValidate();
        const body = await res.json();
        const expected = code === "ENETUNREACH" ? "network" : undefined;
        draw.saw(expected ?? "unknown");
        expect(res.status).toBe(424);
        expect(body.normalized.connectFailure.origin).toBe(expected);
        expect(JSON.stringify(body)).not.toContain("private.invalid");
      },
      { everyCase: true, maxCases: 3, maxMs: 100 },
    );
    expect(saw).toEqual({ network: 1, unknown: 2 });
  });

  it("reports malformed authorization results as MCPJam before contacting the target", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    vi.mocked(global.fetch).mockResolvedValueOnce(
      Response.json({ unexpected: "private.invalid" }),
    );
    const res = await postValidate();
    const body = await res.json();
    expect(mcpClientManagerMock).not.toHaveBeenCalled();
    expect(res.status).toBe(500);
    expect(res.headers.get("x-mcpjam-error-origin")).toBe("mcpjam");
    expect(body.origin).toBe("mcpjam");
    expect(body.normalized).not.toHaveProperty("connectFailure");
    expect(JSON.stringify(body)).not.toContain("private.invalid");
    expect(JSON.stringify(body)).not.toContain("missing batch results");
  });

  it("preserves the typed transport origin through hosted projection", async () => {
    vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", "true");
    const cause = Object.assign(new Error("private.invalid"), {
      name: "SdkHttpError",
      status: 503,
    });
    getToolsForAiSdkMock.mockRejectedValueOnce(
      new Error("Failed to connect to MCP server", { cause }),
    );
    const res = await postValidate();
    const body = await res.json();
    expect(res.status).toBe(424);
    expect(body).toHaveProperty("normalized.connectFailure.origin", "user_server");
    expect(JSON.stringify(body)).not.toContain("private.invalid");
  });

  it("attributes an authorize-batch refusal to setup before contacting the target", async () => {
    vi.mocked(global.fetch).mockResolvedValueOnce(
      Response.json({ code: "FORBIDDEN", message: "Forbidden" }, { status: 403 }),
    );
    const res = await postValidate();
    expect(res.status).toBe(403);
    expect(res.headers.get("x-mcpjam-error-origin")).not.toBe("mcpjam");
    expect(mcpClientManagerMock).not.toHaveBeenCalled();
    expect(await res.json()).toMatchObject({
      normalized: { rawCode: 403, connectFailure: { step: "setup" } },
    });
  });

  it("keeps transport diagnostics but redacts hosted internal failures", async () => {
    const { saw } = await checkProperty(
      async (draw) => {
        const hosted = draw.pick([false, true]);
        const transport = draw.pick([false, true]);
        const statusCode = draw.pick([415, 503]);
        vi.stubEnv("VITE_MCPJAM_HOSTED_MODE", String(hosted));
        const error = transport
          ? new Error(
              'Failed to connect to MCP server "srv_1": fetch failed at secret.invalid',
            )
          : new SyntaxError("secret.invalid");
        getToolsForAiSdkMock.mockRejectedValueOnce(
          Object.assign(error, { statusCode }),
        );
        const res = await postValidate();
        const body = await res.json();
        expect(res.status).toBe(transport ? 424 : 500);
        if (!transport) expect(body).toMatchObject({ code: "INTERNAL_ERROR" });
        if (hosted) {
          expect(JSON.stringify(body)).not.toContain("secret.invalid");
        }
        if (hosted && !transport) {
          draw.saw("redacted");
          expect(body).toHaveProperty("normalized.requestId", expect.any(String));
          expect(body).not.toHaveProperty("normalized.connectFailure");
          expect(body).not.toHaveProperty("normalized.rawCode");
        } else {
          draw.saw(hosted ? "hostedTransport" : "local");
          expect(body).toHaveProperty("normalized.connectFailure", {
            step: "list_tools",
            errorType: transport ? "error" : "syntax_error",
            upstreamStatus: statusCode,
          });
        }
      },
      { everyCase: true, maxCases: 8, maxMs: 100 },
    );
    expect(saw).toMatchObject({ redacted: 2, hostedTransport: 2, local: 4 });
  });

  it("leaves an MCPJam-side failure on its 5xx so it still pages us", async () => {
    // No MCP server named in the message — the shape of our own outbound hops
    // (a bare `fetch failed` from the Convex deployment). It must NOT be
    // relabelled as the user's dependency.
    getToolsForAiSdkMock.mockRejectedValue(new Error("fetch failed"));

    const res = await postValidate();

    expect(res.status).toBe(502);
  });

  it("still answers 200 with the connect envelope when the target is reachable", async () => {
    getToolsForAiSdkMock.mockResolvedValue({});

    const res = await postValidate();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      status: "connected",
    });
  });

  it.each([
    ["an empty body", {}],
    ["a null body", null],
    ["a body missing serverId", { projectId: "prj_1" }],
  ])("rejects %s as a client error, not a dependency failure", async (
    _label,
    body
  ) => {
    getToolsForAiSdkMock.mockResolvedValue({});

    const res = await postValidate(body);

    // A malformed request is the caller's to fix. `mapTargetServerError` only
    // moves connection-class failures that name an MCP server, so a schema
    // rejection must keep landing in the 4xx band it always did — and never
    // reach the target at all.
    expect(res.status).toBe(400);
    expect(getToolsForAiSdkMock).not.toHaveBeenCalled();
  });
});

/**
 * The hosted Connect deadline. The button gives up 50 s after it sends the
 * request, so the server must answer with its own reason inside that: 45 s
 * from the request's arrival, which the server-check middleware records.
 */
describe("hosted /api/web/servers/validate — connect deadline", () => {
  const originalFetch = global.fetch;
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;

  /** The route behind a stand-in for the middleware's arrival stamp. */
  function postWithArrival(startedAt: number | undefined) {
    const app = new Hono();
    app.use("*", async (c, next) => {
      if (startedAt !== undefined) c.set("serverCheckStartedAt", startedAt);
      await next();
    });
    app.route("/", serversRoute);
    return app.request("/validate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-token",
      },
      body: JSON.stringify({ projectId: "prj_1", serverId: "srv_1" }),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    global.fetch = vi.fn(async () => authorizeBatchResponse()) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
    }
  });

  it("counts the budget from the request's arrival", () => {
    expect(remainingServerCheckBudget(undefined)).toBeUndefined();
    expect(remainingServerCheckBudget(1_000, 1_000)).toBe(45_000);
    expect(remainingServerCheckBudget(1_000, 31_000)).toBe(15_000);
    expect(remainingServerCheckBudget(1_000, 99_000)).toBe(0);
  });

  it("answers a hung connect with a 424 TIMEOUT and tears the connect down", async () => {
    getToolsForAiSdkMock.mockReturnValue(new Promise(() => {}));

    // Arrived 44.95 s ago (as after a long queue wait): 50 ms are left.
    const res = await postWithArrival(Date.now() - 44_950);

    expect(res.status).toBe(424);
    const body = (await res.json()) as { message?: string; code?: string };
    expect(body.code).toBe("TIMEOUT");
    if (HOSTED_MODE) {
      expect(body.message).toBe("The MCP server did not respond in time.");
    } else {
      expect(body.message).toMatch(/MCP server "srv_1" timed out/);
    }
    expect(disconnectAllServersMock).toHaveBeenCalled();
  });

  it("still returns a connect that finishes inside the budget", async () => {
    getToolsForAiSdkMock.mockResolvedValue({});

    const res = await postWithArrival(Date.now());

    expect(res.status).toBe(200);
  });

  it("sets no deadline when no server-check middleware ran (outside hosted)", async () => {
    getToolsForAiSdkMock.mockReturnValue(new Promise(() => {}));

    const settled = await Promise.race([
      Promise.resolve(postWithArrival(undefined)).then(() => "answered"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 200)),
    ]);

    expect(settled).toBe("pending");
  });
});
