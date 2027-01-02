import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Authorize leaves vaulted header values out of a hosted server's config, so
 * the conformance routes must reveal them the way a hosted connect does, or a
 * protected server sees every check unauthenticated and answers 401.
 */

const runProtocolConformanceMock = vi.hoisted(() => vi.fn());
const checkConformanceConnectionMock = vi.hoisted(() => vi.fn());
const authorizeServerMock = vi.hoisted(() => vi.fn());
const fetchRuntimeServerSecretsMock = vi.hoisted(() => vi.fn());
const runAppsConformanceMock = vi.hoisted(() => vi.fn());
const startOAuthConformanceMock = vi.hoisted(() => vi.fn());
const createConformanceFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../mock-dial.js", () => ({ mockDialForRequest: () => undefined }));

vi.mock("../../../utils/server-secrets.js", () => ({
  fetchRuntimeServerSecrets: fetchRuntimeServerSecretsMock,
}));

vi.mock("../auth.js", async () => {
  const { z } = await import("zod");
  return {
    handleRoute: async (c: any, handler: () => Promise<any>) => {
      try {
        return c.json(await handler(), 200);
      } catch (error: any) {
        return c.json(
          { code: error?.code ?? "INTERNAL_ERROR", message: error?.message },
          error?.status ?? 500,
        );
      }
    },
    projectServerSchema: z.object({}).passthrough(),
    authorizeServer: authorizeServerMock,
    toHttpConfig: (auth: any, _timeout: number, oauthToken?: string) => ({
      url: auth.serverConfig.url,
      requestInit: {
        headers: {
          ...(auth.serverConfig.headers ?? {}),
          ...(oauthToken ? { Authorization: `Bearer ${oauthToken}` } : {}),
        },
      },
    }),
  };
});

vi.mock("../../shared/conformance", () => ({
  runProtocolConformance: runProtocolConformanceMock,
  runAppsConformance: runAppsConformanceMock,
  createConformanceFetch: createConformanceFetchMock,
  runTasksConformance: vi.fn(),
  startOAuthConformance: startOAuthConformanceMock,
  completeOAuthConformance: vi.fn(),
  submitOAuthConformanceCode: vi.fn(),
  UnsupportedTransportError: class extends Error {},
  OAuthConformanceSessionNotFoundError: class extends Error {},
  OAuthConformanceSessionFailedError: class extends Error {},
}));

vi.mock("../../shared/conformance-connection.js", () => ({
  checkConformanceConnection: checkConformanceConnectionMock,
}));

const URL = "https://mcp.example.test/mcp";

async function post(path: string, body: Record<string, unknown>) {
  const { default: conformanceWeb } = await import("../conformance.js");
  return conformanceWeb.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  const guard = await import("../../../utils/hosted-egress-guard.js");
  guard.setEgressHostResolverForTests(async () => ["93.184.216.34"]);
  authorizeServerMock.mockResolvedValue({
    serverConfig: { transportType: "http", url: URL, hasHeaders: true },
  });
  fetchRuntimeServerSecretsMock.mockResolvedValue({
    env: null,
    headers: { Authorization: "Bearer vaulted" },
    boundOrigins: ["https://mcp.example.test"],
    credentialHeaderNames: ["Authorization"],
  });
  runProtocolConformanceMock.mockResolvedValue({
    result: { outcome: "passed", checks: [] },
  });
  runAppsConformanceMock.mockResolvedValue({
    result: { outcome: "passed", checks: [] },
  });
  startOAuthConformanceMock.mockResolvedValue({
    phase: "complete",
    result: { passed: true, steps: [] },
  });
  createConformanceFetchMock.mockReturnValue("bound-fetch");
  checkConformanceConnectionMock.mockResolvedValue({
    status: "ready",
    protocolVersion: "2025-11-25",
  });
});

afterEach(async () => {
  const guard = await import("../../../utils/hosted-egress-guard.js");
  guard.setEgressHostResolverForTests(null);
});

describe("hosted conformance — vaulted headers", () => {
  it("the protocol check sends the revealed header, bound to its origin", async () => {
    const res = await post("/connection-check", {
      projectId: "p1",
      serverId: "s1",
      protocolVersion: "auto",
    });

    expect(res.status).toBe(200);
    expect(fetchRuntimeServerSecretsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p1",
        serverId: "s1",
        expectedTargetUrl: URL,
      }),
    );
    const [config, , , binding] = checkConformanceConnectionMock.mock.calls[0];
    expect(config.requestInit.headers).toEqual({
      Authorization: "Bearer vaulted",
    });
    // The backend's origins, not ones rebuilt from the URL.
    expect(binding).toEqual({
      headerNames: ["Authorization"],
      boundOrigins: ["https://mcp.example.test"],
    });
  });

  it("the protocol run sends the revealed header and its binding", async () => {
    await post("/protocol", { projectId: "p1", serverId: "s1" });

    const input = runProtocolConformanceMock.mock.calls[0][0];
    expect(input.customHeaders).toEqual({ Authorization: "Bearer vaulted" });
    expect(input.credentialBinding).toEqual({
      headerNames: ["Authorization"],
      boundOrigins: ["https://mcp.example.test"],
    });
  });

  it("a saved login still replaces a revealed Authorization header", async () => {
    authorizeServerMock.mockResolvedValue({
      serverConfig: { transportType: "http", url: URL, hasHeaders: true },
      oauthAccessToken: "saved-token",
    });

    await post("/protocol", { projectId: "p1", serverId: "s1" });

    const input = runProtocolConformanceMock.mock.calls[0][0];
    expect(input.customHeaders).toEqual({
      Authorization: "Bearer saved-token",
    });
    // The login is not the vaulted credential, so it is not held to its origins.
    expect(input.credentialBinding.headerNames).toEqual([]);
  });

  it("headers sent inline are used without a reveal", async () => {
    authorizeServerMock.mockResolvedValue({
      serverConfig: {
        transportType: "http",
        url: URL,
        hasHeaders: true,
        headers: { "X-Api-Key": "inline" },
      },
    });

    await post("/protocol", { projectId: "p1", serverId: "s1" });

    expect(fetchRuntimeServerSecretsMock).not.toHaveBeenCalled();
    expect(runProtocolConformanceMock.mock.calls[0][0].customHeaders).toEqual({
      "X-Api-Key": "inline",
    });
  });

  it("a server with no stored headers is not revealed", async () => {
    authorizeServerMock.mockResolvedValue({
      serverConfig: { transportType: "http", url: URL },
    });

    await post("/protocol", { projectId: "p1", serverId: "s1" });

    expect(fetchRuntimeServerSecretsMock).not.toHaveBeenCalled();
    expect(
      runProtocolConformanceMock.mock.calls[0][0].customHeaders,
    ).toBeUndefined();
  });

  it("Apps sends the revealed header through a fetch bound to its origins", async () => {
    await post("/apps", { projectId: "p1", serverId: "s1" });

    const input = runAppsConformanceMock.mock.calls[0][0];
    expect(input.requestInit.headers).toEqual({
      Authorization: "Bearer vaulted",
    });
    expect(createConformanceFetchMock).toHaveBeenCalledWith("MCP server", {
      headerNames: ["Authorization"],
      boundOrigins: ["https://mcp.example.test"],
    });
    expect(input.baseFetch).toBe("bound-fetch");
  });

  it("Apps sends one Authorization when a saved login replaces a revealed one", async () => {
    authorizeServerMock.mockResolvedValue({
      serverConfig: { transportType: "http", url: URL, hasHeaders: true },
      oauthAccessToken: "saved-token",
    });
    fetchRuntimeServerSecretsMock.mockResolvedValue({
      env: null,
      headers: { authorization: "Bearer vaulted" },
      boundOrigins: ["https://mcp.example.test"],
      credentialHeaderNames: ["authorization"],
    });

    await post("/apps", { projectId: "p1", serverId: "s1" });

    expect(runAppsConformanceMock.mock.calls[0][0].requestInit.headers).toEqual(
      { Authorization: "Bearer saved-token" },
    );
  });

  it("the OAuth suite never reveals the vaulted header", async () => {
    await post("/oauth/start", {
      projectId: "p1",
      serverId: "s1",
      callbackOrigin: "https://app.example.test",
    });

    expect(fetchRuntimeServerSecretsMock).not.toHaveBeenCalled();
    expect(
      startOAuthConformanceMock.mock.calls[0][0].defaultCustomHeaders,
    ).toBeUndefined();
  });
});
