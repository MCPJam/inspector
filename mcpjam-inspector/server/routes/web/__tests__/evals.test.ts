vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bearerAuthMiddleware } from "../../../middleware/bearer-auth.js";
import { guestRateLimitMiddleware } from "../../../middleware/guest-rate-limit.js";
import evalsRoutes from "../evals.js";
import { mapRuntimeError, webError } from "../errors.js";
import {
  initGuestTokenSecret,
  issueGuestToken,
} from "../../../services/guest-token.js";
import { upstreamRefusalFromResponse } from "../../../services/upstream-refusal.js";
import { registerMockInProcessHandler } from "../../../services/mock/registry.js";
import { bearerTurnAuthorization } from "../../../utils/run-bearer.js";

const {
  environmentQueryMock,
  runEvalsWithManagerMock,
  prepareEvalRunMock,
  runEvalTestCaseWithManagerMock,
  streamEvalTestCaseWithManagerMock,
  generateEvalTestsWithManagerMock,
  generateNegativeEvalTestsWithManagerMock,
  managerConfigsMock,
  disconnectAllServersMock,
  delegatedBearer,
  requestRunBearerMock,
  loadEvalRunAccountPlanMock,
  loadSuiteConnectionIdSetsMock,
  openEvalAccountGroupsMock,
  assertEvalAccountConnectionsMock,
  backgroundBearer,
} = vi.hoisted(() => ({
  // Set by a test to stand in for the delegated JWT an `sk_` key exchanges to.
  delegatedBearer: { value: undefined as string | undefined },
  requestRunBearerMock: vi.fn(),
  loadEvalRunAccountPlanMock: vi.fn(),
  loadSuiteConnectionIdSetsMock: vi.fn(),
  openEvalAccountGroupsMock: vi.fn(),
  assertEvalAccountConnectionsMock: vi.fn(),
  // Set by a test to stand in for the token a hosted run refreshes to.
  backgroundBearer: {
    refresh: undefined as (() => Promise<string>) | undefined,
    lastArgs: undefined as unknown[] | undefined,
  },
  environmentQueryMock: vi.fn(),
  runEvalsWithManagerMock: vi.fn(),
  prepareEvalRunMock: vi.fn(),
  runEvalTestCaseWithManagerMock: vi.fn(),
  streamEvalTestCaseWithManagerMock: vi.fn(),
  generateEvalTestsWithManagerMock: vi.fn(),
  generateNegativeEvalTestsWithManagerMock: vi.fn(),
  managerConfigsMock: vi.fn(),
  disconnectAllServersMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../services/evals/suite-account-choices.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/evals/suite-account-choices.js")>();
  return {
    ...actual,
    loadEvalRunAccountPlan: (...args: unknown[]) => loadEvalRunAccountPlanMock(...args),
    loadSuiteConnectionIdSets: (...args: unknown[]) => loadSuiteConnectionIdSetsMock(...args),
    openEvalAccountGroups: (...args: unknown[]) => openEvalAccountGroupsMock(...args),
    assertEvalAccountConnections: (...args: unknown[]) => assertEvalAccountConnectionsMock(...args),
  };
});

vi.mock("@mcpjam/sdk", async () => {
  const actual =
    await vi.importActual<typeof import("@mcpjam/sdk")>("@mcpjam/sdk");
  return {
    ...actual,
    MCPClientManager: vi.fn().mockImplementation(function (configs: unknown) {
      managerConfigsMock(configs);
      return {
        disconnectAllServers: disconnectAllServersMock,
        setElicitationCallback: vi.fn(),
        setMrtrInputCollector: vi.fn(),
      };
    }),
  };
});

vi.mock("../../../utils/v1-convex-token.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../utils/v1-convex-token.js")
  >("../../../utils/v1-convex-token.js");
  return {
    ...actual,
    getConvexBearerForRequest: async (
      ...args: Parameters<typeof actual.getConvexBearerForRequest>
    ) => delegatedBearer.value ?? actual.getConvexBearerForRequest(...args),
    getBackgroundRunBearerForRequest: async (
      ...args: Parameters<typeof actual.getBackgroundRunBearerForRequest>
    ) => {
      backgroundBearer.lastArgs = args;
      return (
        backgroundBearer.refresh ??
        actual.getBackgroundRunBearerForRequest(...args)
      );
    },
  };
});

vi.mock("../../../services/evals/request-run-bearer.js", () => ({
  prepareEvalRunBearer: (...args: unknown[]) => requestRunBearerMock(...args),
}));

vi.mock("../../../utils/oauth-proxy.js", () => ({
  OAuthProxyError: class OAuthProxyError extends Error {
    constructor(
      public readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
  validateUrl: vi.fn().mockResolvedValue({
    url: new URL("https://guest.example.com/mcp"),
  }),
}));

// The eval routes resolve the host a run executes under before connecting, so
// the manager negotiates as THAT host rather than as whichever one the browser
// had active. `prepareEvalRun` is mocked below, so this loader — which the real
// prepare would also call — has to be stubbed here for the route to get past it.
const loadSuiteHostConfigMock = vi.fn(
  async () => ({}) as Record<string, unknown>,
);
vi.mock("../../../services/evals/compat-runtime.js", () => ({
  loadSuiteHostConfig: (...args: unknown[]) => loadSuiteHostConfigMock(...args),
}));
// …and the read client it takes. There is no Convex in this suite, so the real
// one throws "CONVEX_URL is not set" before the route reaches anything it is
// actually asserting.
// Replies are read from Convex before connect; there is none in this suite.
vi.mock("../../../services/evals/input-answers.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../services/evals/input-answers.js")
  >("../../../services/evals/input-answers.js");
  return {
    ...actual,
    inputAnswerResolverFor: async () =>
      actual.createInputAnswerResolver({ answers: [] }),
  };
});
vi.mock("../../../services/evals/route-helpers.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../services/evals/route-helpers.js")
  >("../../../services/evals/route-helpers.js");
  return {
    ...actual,
    // The environment preflight queries Convex through this client.
    createConvexClient: vi.fn(() => ({ query: environmentQueryMock }) as never),
  };
});

vi.mock("../../shared/evals.js", async () => {
  const actual = await vi.importActual<typeof import("../../shared/evals.js")>(
    "../../shared/evals.js",
  );
  return {
    ...actual,
    runEvalsWithManager: (...args: unknown[]) =>
      runEvalsWithManagerMock(...args),
    prepareEvalRun: (...args: unknown[]) => prepareEvalRunMock(...args),
    runEvalTestCaseWithManager: (...args: unknown[]) =>
      runEvalTestCaseWithManagerMock(...args),
    streamEvalTestCaseWithManager: (...args: unknown[]) =>
      streamEvalTestCaseWithManagerMock(...args),
    generateEvalTestsWithManager: (...args: unknown[]) =>
      generateEvalTestsWithManagerMock(...args),
    generateNegativeEvalTestsWithManager: (...args: unknown[]) =>
      generateNegativeEvalTestsWithManagerMock(...args),
  };
});

type EndpointCase = {
  path: string;
  body: Record<string, unknown>;
  successBody: Record<string, unknown>;
  successMock: ReturnType<typeof vi.fn>;
};

const endpointCases: EndpointCase[] = [
  {
    path: "/api/web/evals/run-test-case",
    body: {
      projectId: "project-1",
      serverIds: ["server-1"],
      testCaseId: "test-case-1",
      model: "openai/gpt-5-mini",
      provider: "openai",
      compareRunId: "cmp_case",
      testCaseOverrides: {
        advancedConfig: {
          toolChoice: {
            type: "tool",
            toolName: "search_docs",
          },
        },
      },
    },
    successBody: { success: true, iteration: { _id: "iter-1" } },
    successMock: runEvalTestCaseWithManagerMock,
  },
  {
    path: "/api/web/evals/generate-tests",
    body: {
      projectId: "project-1",
      serverIds: ["server-1"],
    },
    successBody: { success: true, tests: [{ title: "Generated test" }] },
    successMock: generateEvalTestsWithManagerMock,
  },
  {
    path: "/api/web/evals/generate-negative-tests",
    body: {
      projectId: "project-1",
      serverIds: ["server-1"],
    },
    successBody: { success: true, tests: [{ title: "Negative test" }] },
    successMock: generateNegativeEvalTestsWithManagerMock,
  },
];

/**
 * The two endpoints whose failures come from MCPJam's own generation backend.
 * `run-test-case` shares the route helper but not the upstream hop, so the
 * refusal-passthrough assertions below would prove nothing about it.
 */
const generationEndpointCases = endpointCases.filter(({ path }) =>
  path.includes("generate"),
);

const runSuiteBody = {
  projectId: "project-1",
  serverIds: ["server-1"],
  suiteName: "Hosted Suite",
  tests: [
    {
      title: "Test",
      query: "Hello",
      runs: 1,
      model: "openai/gpt-5-mini",
      provider: "openai",
      expectedToolCalls: [],
      advancedConfig: {
        toolChoice: {
          type: "tool",
          toolName: "search_docs",
        },
      },
    },
  ],
};

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushPromises() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

function createEvalsTestApp(options?: {
  bearerToken?: string;
  authMethod?: "authkit_jwt" | "workos_api_key";
}) {
  const app = new Hono();

  app.use(
    "/api/web/evals/*",
    bearerAuthMiddleware,
    async (c, next) => {
      const authMethod = options?.authMethod ?? "authkit_jwt";
      c.set("authMethod", authMethod);
      if (options?.authMethod) c.set("guestId", undefined);
      if (authMethod === "workos_api_key") {
        c.set("workosUserId", "workos-user-1");
        c.set("mcpjamOrganizationId", "org-1");
      }
      await next();
    },
    guestRateLimitMiddleware,
  );
  app.route("/api/web/evals", evalsRoutes);
  app.onError((error, c) => {
    const routeError = mapRuntimeError(error);
    return webError(
      c,
      routeError.status,
      routeError.code,
      routeError.message,
      routeError.details,
    );
  });

  const token = options?.bearerToken ?? "test-token-123";

  return { app, token };
}

async function postJson(
  app: Hono,
  path: string,
  body: Record<string, unknown>,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return app.request(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function expectJson<T = unknown>(
  response: Response,
): Promise<{ status: number; data: T }> {
  return {
    status: response.status,
    data: (await response.json()) as T,
  };
}

function stubAuthorizeResponse(options?: { useOAuth?: boolean; mock?: boolean }) {
  const serverConfig = {
    transportType: "http" as const,
    url: options?.mock ? "https://mock.mcpjam.invalid/mock1" : "https://server.example.com/mcp",
    headers: {},
    useOAuth: options?.useOAuth ?? false,
    ...(options?.mock ? {
      mock: {
        mockId: "mock1",
        version: 4,
        contentHash: "h".repeat(64),
        grantExpiresAt: Date.now() + 3_600_000,
      },
    } : {}),
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (url.endsWith("/web/authorize-batch")) {
        const rawBody =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as { serverIds?: string[] })
            : null;
        const serverIds = Array.isArray(rawBody?.serverIds)
          ? rawBody.serverIds
          : [];
        return new Response(
          JSON.stringify({
            results: Object.fromEntries(
              serverIds.map((serverId) => [
                serverId,
                {
                  ok: true,
                  role: "member",
                  accessLevel: "project_member",
                  permissions: { chatOnly: false },
                  ...(options?.mock ? { oauthAccessToken: "grant-token-1" } : {}),
                  serverConfig,
                },
              ]),
            ),
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      return new Response(
        JSON.stringify({
          authorized: true,
          role: "member",
          accessLevel: "project_member",
          permissions: { chatOnly: false },
          serverConfig,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }),
  );
}

describe("web routes — evals", () => {
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;
  const originalGuestJwtKeyDir = process.env.GUEST_JWT_KEY_DIR;
  let testGuestKeyDir: string | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    loadSuiteConnectionIdSetsMock.mockResolvedValue({});
    openEvalAccountGroupsMock.mockImplementation(async (_plan, open) => {
      const manager = await open({});
      return { first: manager, forCase: () => manager, close: vi.fn().mockResolvedValue(undefined) };
    });
    requestRunBearerMock.mockImplementation(async (_context: unknown, _projectId: string, originalBearer: string) => originalBearer);
    testGuestKeyDir = mkdtempSync(path.join(os.tmpdir(), "evals-guest-test-"));
    process.env.GUEST_JWT_KEY_DIR = testGuestKeyDir;
    initGuestTokenSecret();
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    stubAuthorizeResponse();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delegatedBearer.value = undefined;
    backgroundBearer.refresh = undefined;
    backgroundBearer.lastArgs = undefined;
    if (testGuestKeyDir) {
      rmSync(testGuestKeyDir, { recursive: true, force: true });
      testGuestKeyDir = null;
    }
    if (originalGuestJwtKeyDir === undefined) {
      delete process.env.GUEST_JWT_KEY_DIR;
    } else {
      process.env.GUEST_JWT_KEY_DIR = originalGuestJwtKeyDir;
    }
    if (originalConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
    }
  });

  it.each(endpointCases)(
    "requires a bearer token for $path",
    async ({ path, body }) => {
      const { app } = createEvalsTestApp();
      const response = await postJson(app, path, body);
      const { status, data } = await expectJson<{
        code: string;
        message: string;
      }>(response);

      expect(status).toBe(401);
      expect(data).toEqual({
        code: "UNAUTHORIZED",
        message: "Bearer token required",
      });
    },
  );

  it.each(endpointCases)(
    "validates hosted request bodies for $path",
    async ({ path }) => {
      const { app, token } = createEvalsTestApp();
      const response = await postJson(app, path, {}, token);
      const { status, data } = await expectJson<{
        code: string;
        message: string;
      }>(response);

      expect(status).toBe(400);
      expect(data.code).toBe("VALIDATION_ERROR");
    },
  );

  it.each(endpointCases)(
    "surfaces missing OAuth requirements for $path",
    async ({ path, body }) => {
      stubAuthorizeResponse({ useOAuth: true });
      const { app, token } = createEvalsTestApp();
      const response = await postJson(app, path, body, token);
      const { status, data } = await expectJson<{
        code: string;
        message: string;
      }>(response);

      expect(status).toBe(401);
      expect(data.code).toBe("UNAUTHORIZED");
      expect(data.message).toContain("needs you to sign in");
    },
  );

  it.each(endpointCases)(
    "handles successful hosted requests for $path",
    async ({ path, body, successBody, successMock }) => {
      successMock.mockResolvedValueOnce(successBody);
      const { app, token } = createEvalsTestApp();
      const response = await postJson(app, path, body, token);
      const { status, data } = await expectJson(response);

      expect(status).toBe(200);
      expect(data).toEqual(successBody);
      expect(successMock).toHaveBeenCalledTimes(1);
      expect(successMock.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          ...body,
          convexAuthToken: token,
        }),
      );
      expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(generationEndpointCases)(
    "forwards a backend platform_capacity 429 with its code and Retry-After for $path",
    async ({ path, body, successMock }) => {
      // The refusal is built from a real upstream `Response` so the adapter's
      // reader is exercised here too, not just the route's forwarding.
      successMock.mockRejectedValueOnce(
        await upstreamRefusalFromResponse(
          new Response(
            JSON.stringify({
              ok: false,
              code: "platform_capacity",
              error: "MCPJam's daily generation budget is used up.",
              isRetryable: true,
              retryAfterMs: 3_600_000,
              canTopUp: false,
            }),
            {
              status: 429,
              headers: {
                "Content-Type": "application/json",
                "Retry-After": "1800",
              },
            },
          ),
          "Failed to generate test cases",
        ),
      );
      const { app, token } = createEvalsTestApp();
      const response = await postJson(app, path, body, token);
      const { status, data } = await expectJson<{
        code?: string;
        message?: string;
        details?: { code?: string; canTopUp?: boolean };
      }>(response);

      // The regression: this whole class arrived as 500 INTERNAL_ERROR, which
      // the 5xx monitors count as an MCPJam fault and page on.
      expect(status).toBe(429);
      expect(data.code).toBe("RATE_LIMITED");
      // A generic HTTP client retries on the header or not at all.
      expect(response.headers.get("Retry-After")).toBe("1800");
      // Which budget ran out. `platform_capacity` is MCPJam's own, so the
      // client must be able to tell it from the caller's allowance and NOT
      // offer a top-up.
      expect(data.details?.code).toBe("platform_capacity");
      expect(data.details?.canTopUp).toBe(false);
      expect(data.message).toContain("daily generation budget");
    },
  );

  it.each(generationEndpointCases)(
    "still answers 5xx when the backend itself failed for $path",
    async ({ path, body, successMock }) => {
      successMock.mockRejectedValueOnce(
        await upstreamRefusalFromResponse(
          new Response(JSON.stringify({ ok: false, code: "provider_error" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }),
          "Failed to generate test cases",
        ),
      );
      const { app, token } = createEvalsTestApp();
      const response = await postJson(app, path, body, token);
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(response.headers.get("Retry-After")).toBeNull();
    },
  );

  it("enforces the RUN host's enterprise-managed authorization, not the body's", async () => {
    // The one connection fact where losing the host's word is a security
    // question rather than a fidelity one: a browser pointed at a different
    // client must not be able to downgrade this run onto the discover/OAuth
    // ladder. Observable because a policy makes the manager advertise the XAA
    // extension on every server it connects.
    loadSuiteHostConfigMock.mockResolvedValueOnce({
      mcpProfile: {
        profileVersion: 1,
        extensions: { "com.mcpjam/enterprise-managed-auth": { idp: "mcpjam" } },
      },
    });
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize: vi.fn() },
      execute: vi.fn().mockResolvedValue(undefined),
    });

    const { app, token } = createEvalsTestApp();
    await postJson(app, "/api/web/evals/run", runSuiteBody, token);

    const connected = (
      managerConfigsMock.mock.calls[0]?.[0] as Record<
        string,
        { clientCapabilities?: { extensions?: Record<string, unknown> } }
      >
    )["server-1"];
    expect(
      connected.clientCapabilities?.extensions?.[
        "io.modelcontextprotocol/enterprise-managed-authorization"
      ],
    ).toBeDefined();
  });

  it("keeps the non-browser hosted run bearer refreshing until cleanup", async () => {
    // The browser's access token lives minutes; a run that kept it lost its
    // heartbeat partway through ("Worker heartbeat lost").
    backgroundBearer.refresh = vi.fn(async () => "refreshed-jwt");
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-token");
    let executed!: () => void;
    const finished = new Promise<void>((resolve) => {
      executed = resolve;
    });
    prepareEvalRunMock.mockImplementationOnce(async (_manager, request) => {
      await request.createRunBearer("project-1");
      return {
        suiteId: "suite-1",
        runId: "run-1",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn(() => finished),
      };
    });

    const { app, token } = createEvalsTestApp({ authMethod: "workos_api_key" });
    delegatedBearer.value = "api-key-delegated-token";
    const response = await postJson(app, "/api/web/evals/run", runSuiteBody, token);
    expect(response.status, await response.clone().text()).toBe(202);

    const bearer = prepareEvalRunMock.mock.calls.at(-1)?.[1]
      ?.convexAuthToken as { current(): string };
    expect(typeof bearer).toBe("object");
    await vi.waitFor(() => expect(bearer.current()).toBe("refreshed-jwt"));
    expect(backgroundBearer.refresh).toHaveBeenCalled();
    expect(backgroundBearer.lastArgs?.[2]).toMatchObject({
      requireFreshSessionOnUse: true,
      retryWhenSessionListUnavailable: true,
    });
    expect(requestRunBearerMock).not.toHaveBeenCalled();

    const stop = vi.spyOn(bearer, "stop");
    executed();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it("carries a frozen run's mode to the run start, and refuses an unknown one", async () => {
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize: vi.fn() },
      execute: vi.fn().mockResolvedValue(undefined),
    });
    const { app, token } = createEvalsTestApp({ authMethod: "authkit_jwt" });
    const frozen = await postJson(
      app,
      "/api/web/evals/run",
      { ...runSuiteBody, mode: "frozen" },
      token,
    );
    expect(frozen.status).toBe(202);
    expect(prepareEvalRunMock.mock.calls[0]?.[1]).toMatchObject({
      mode: "frozen",
    });
    await flushPromises();

    const unknown = await postJson(
      app,
      "/api/web/evals/run",
      { ...runSuiteBody, mode: "replay" },
      token,
    );
    expect(unknown.status).toBe(400);
    expect(prepareEvalRunMock).toHaveBeenCalledTimes(1);
  });

  it("launches an environment with zero servers using the same preflight", async () => {
    const resolved = {
      environmentRef: { environmentId: "env-1", revision: 1 },
      hostId: "host-1",
      selectedServerIds: [],
      effectiveServerIds: [],
      servers: [],
    };
    environmentQueryMock.mockResolvedValueOnce(resolved);
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize: vi.fn() },
      execute: vi.fn().mockResolvedValue(undefined),
    });
    const { app, token } = createEvalsTestApp();
    const response = await postJson(
      app,
      "/api/web/evals/run",
      { ...runSuiteBody, environmentId: "env-1", serverIds: [] },
      token,
    );
    expect(response.status).toBe(202);
    expect(environmentQueryMock).toHaveBeenCalledWith(
      "projectEnvironments:resolveEnvironmentForLaunch",
      {
        projectId: runSuiteBody.projectId,
        environmentId: "env-1",
        serverSource: "environment_only",
      },
    );
    expect(prepareEvalRunMock.mock.calls[0]?.[1]).toMatchObject({
      serverIds: [],
      resolvedEnvironment: resolved,
    });
    await flushPromises();
  });

  it("derives an omitted saved-suite project and plans case accounts from healed environment server IDs", async () => {
    const resolved = {
      environmentRef: { environmentId: "env-1", revision: 2 },
      hostId: "host-1",
      selectedServerIds: ["stale-server"],
      effectiveServerIds: ["healed-server"],
      servers: [{ serverId: "healed-server", name: "Server One" }],
    };
    environmentQueryMock
      .mockResolvedValueOnce({ projectId: "project-1" })
      .mockResolvedValueOnce(resolved);
    const plan = [{
      testCaseId: "case-1",
      serverId: "healed-server",
      connectionId: "account-1",
      source: "case" as const,
    }];
    loadEvalRunAccountPlanMock.mockResolvedValueOnce(plan);
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize: vi.fn() },
      execute: vi.fn().mockResolvedValue(undefined),
    });

    const { app, token } = createEvalsTestApp();
    const response = await postJson(app, "/api/web/evals/run", {
      suiteId: "suite-1",
      environmentId: "env-1",
      suiteName: "Saved Suite",
      tests: runSuiteBody.tests,
      caseIds: ["case-1"],
      runAccounts: [{ serverId: "healed-server", connectionId: "account-1" }],
    }, token);

    expect(response.status).toBe(202);
    expect(environmentQueryMock).toHaveBeenCalledWith(expect.anything(), { suiteId: "suite-1" });
    expect(environmentQueryMock).toHaveBeenCalledWith("projectEnvironments:resolveEnvironmentForLaunch", expect.objectContaining({
      projectId: "project-1",
      environmentId: "env-1",
    }));
    expect(loadEvalRunAccountPlanMock).toHaveBeenCalledWith(expect.anything(), {
      suiteId: "suite-1",
      serverIds: ["healed-server"],
      caseIds: ["case-1"],
      runAccounts: [{ serverId: "healed-server", connectionId: "account-1" }],
    });
    expect(prepareEvalRunMock.mock.calls[0]?.[1]).toMatchObject({
      projectId: "project-1",
      serverIds: ["healed-server"],
      resolvedEnvironment: resolved,
    });
  });

  it("uses live-healed environment IDs instead of browser IDs for case account planning", async () => {
    const resolved = {
      environmentRef: { environmentId: "env-1", revision: 3 },
      hostId: "host-1",
      selectedServerIds: ["stale-server"],
      effectiveServerIds: ["healed-server"],
      servers: [{ serverId: "healed-server", name: "Server One" }],
    };
    environmentQueryMock
      .mockResolvedValueOnce({ projectId: "project-1" })
      .mockResolvedValueOnce(resolved);
    const plan = [{
      testCaseId: "case-1",
      serverId: "healed-server",
      connectionId: "account-1",
      source: "case" as const,
    }];
    loadEvalRunAccountPlanMock.mockResolvedValueOnce(plan);
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize: vi.fn() },
      execute: vi.fn().mockResolvedValue(undefined),
    });

    const { app, token } = createEvalsTestApp();
    const response = await postJson(app, "/api/web/evals/run", {
      ...runSuiteBody,
      suiteId: "suite-1",
      environmentId: "env-1",
      serverIds: ["stale-server"],
      caseIds: ["case-1"],
      runAccounts: [{ serverId: "healed-server", connectionId: "account-1" }],
    }, token);

    expect(response.status).toBe(202);
    expect(loadEvalRunAccountPlanMock).toHaveBeenCalledWith(expect.anything(), {
      suiteId: "suite-1",
      serverIds: ["healed-server"],
      caseIds: ["case-1"],
      runAccounts: [{ serverId: "healed-server", connectionId: "account-1" }],
    });
  });
  it.each([
    {
      error: {
        data: { code: "ENV_ATTACHMENT_MISSING", message: "Pick a valid group" },
      },
      status: 409,
    },
    { error: new Error("Unexpected backend failure"), status: 500 },
  ])(
    "maps environment preflight failures without hiding other failures ($status)",
    async ({ error, status }) => {
      environmentQueryMock.mockRejectedValueOnce(error);
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/run",
        { ...runSuiteBody, environmentId: "env-1", serverIds: [] },
        token,
      );
      expect(response.status).toBe(status);
      if (status === 409)
        expect(await response.json()).toMatchObject({
          message: "Pick a valid group",
          details: { code: "ENV_ATTACHMENT_MISSING" },
        });
      expect(prepareEvalRunMock).not.toHaveBeenCalled();
    },
  );

  it("starts hosted suite runs asynchronously and keeps MCP connections until execution settles", async () => {
    // The host this suite runs under. Every connection fact below comes from
    // here rather than from the request body: the browser derives its pins from
    // whichever host it has ACTIVE, which is not necessarily the one an
    // environment or attachment pins for the run.
    loadSuiteHostConfigMock.mockResolvedValueOnce({
      clientCapabilities: { roots: {} },
      connectionDefaults: { requestTimeout: 12_000 },
      mcpProfile: {
        profileVersion: 1,
        mcpProtocolVersion: "2026-07-28",
        initialize: {
          clientInfo: { name: "Suite Host", version: "9.9.9" },
          supportedProtocolVersions: ["2026-07-28"],
        },
        paginationTraversal: "firstPageOnly",
        mrtrSupport: "none",
        toolListChanged: { listens: false },
        toolCallCancellation: { modern: false },
      },
    });
    const execution = deferred();
    const execute = vi.fn(() => execution.promise);
    const finalize = vi.fn().mockResolvedValue(undefined);
    const runBearer = {
      current: () => "renewed-run-token",
      last: () => "renewed-run-token",
      onRenew: vi.fn(),
      stop: vi.fn(),
    };
    requestRunBearerMock.mockResolvedValueOnce(runBearer);
    prepareEvalRunMock.mockImplementationOnce(async (_manager, request) => {
      await request.createRunBearer("project-1");
      return {
        suiteId: "suite-1",
        runId: "run-1",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize },
        execute,
      };
    });

    const { app, token } = createEvalsTestApp();
    const response = await postJson(
      app,
      "/api/web/evals/run",
      {
        ...runSuiteBody,
        serverNames: ["Server One"],
        clientInfo: { name: "Pinned Client", version: "1.0.0" },
        supportedProtocolVersions: ["2025-11-25"],
        mcpProtocolVersionsByServerId: { "server-1": "2025-11-25" },
        // The client-conformance knobs. This body is parsed by
        // `hostedBatchSchema` BEFORE `extractMcpInitializeOptions` reads the
        // pins off it, so a schema that does not name them strips them and
        // the eval runs as a fully conforming client — silently, against a
        // host configured to be anything but.
        //
        // The RUN'S HOST decides them, though, so the assertions below are
        // about the host set on `loadSuiteHostConfigMock`, not about these.
        // `dropToolListChanged` is here and NOT on that host precisely to pin
        // that: a body knob the host does not ask for is dropped.
        suppressListenChannel: true,
        dropToolListChanged: true,
        firstPageOnly: true,
        supportsMrtr: false,
        toolCallCancellation: { legacy: false, modern: false },
      },
      token,
    );
    const { status, data } = await expectJson<{
      success: true;
      suiteId: string;
      runId: string;
      status: string;
      message: string;
    }>(response);

    expect(status).toBe(202);
    expect(data).toMatchObject({
      success: true,
      suiteId: "suite-1",
      runId: "run-1",
      status: "running",
      message: "Eval run started. Results will appear shortly.",
    });
    expect(prepareEvalRunMock).toHaveBeenCalledTimes(1);
    expect(requestRunBearerMock).toHaveBeenCalledWith(
      expect.anything(),
      "project-1",
      expect.any(String),
      {
        includeDetachedRunOrigin: true,
        retryWhenSessionListUnavailable: true,
      },
    );
    expect(prepareEvalRunMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        ...runSuiteBody,
        createRunBearer: expect.any(Function),
        // The wire transform projects this legacy body (query/expectedToolCalls,
        // no `steps`) onto the steps-first contract before prepareEvalRun runs.
        tests: [
          expect.objectContaining({
            ...runSuiteBody.tests[0],
            steps: [{ id: "step-1-prompt", kind: "prompt", prompt: "Hello" }],
          }),
        ],
        serverNames: ["Server One"],
        convexAuthToken: token,
      }),
    );
    const connectedConfig = (
      managerConfigsMock.mock.calls[0]?.[0] as Record<
        string,
        Record<string, unknown>
      >
    )["server-1"];
    expect(connectedConfig).toEqual(
      expect.objectContaining({
        // From the HOST, overriding what the body sent.
        clientInfo: { name: "Suite Host", version: "9.9.9" },
        supportedProtocolVersions: ["2026-07-28"],
        mcpProtocolVersion: "2026-07-28",
        firstPageOnly: true,
        supportsMrtr: false,
        suppressListenChannel: true,
        toolCallCancellation: { modern: false },
        // The host's per-server timeout override, not the route's 30s default.
        timeout: 12_000,
      }),
    );
    // A knob the body asked for and the host did not: dropped. These are
    // suppression switches, so honoring the body here would let a stale
    // browser make a conforming host non-conforming.
    expect(connectedConfig.dropToolListChanged).toBeUndefined();
    // The host's advertised capabilities, not the body's.
    expect(connectedConfig.clientCapabilities).toEqual({ roots: {} });
    expect(disconnectAllServersMock).not.toHaveBeenCalled();

    execution.resolve(undefined);
    await flushPromises();

    expect(execute).toHaveBeenCalledTimes(1);
    expect(finalize).not.toHaveBeenCalled();
    expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
    expect(runBearer.stop).toHaveBeenCalledOnce();
  });

  it("uses raw renewed auth at a saved-mock manager dispatch and Bearer form for HTTP turns", async () => {
    stubAuthorizeResponse({ mock: true });
    const execution = deferred();
    const scopedBearer = {
      current: () => "run-token-1",
      authorizeForDispatch: vi.fn().mockResolvedValue("run-token-2"),
      last: () => "run-token-1",
      onRenew: vi.fn(),
      stop: vi.fn(),
    };
    requestRunBearerMock.mockResolvedValueOnce(scopedBearer);
    prepareEvalRunMock.mockImplementationOnce(async (_manager, request) => {
      await request.createRunBearer("project-1");
      return {
        suiteId: "suite-1",
        runId: "run-1",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn() },
        execute: vi.fn(() => execution.promise),
      };
    });
    let mockBearer: string | undefined;
    const mockHandler = vi.fn(async (_mockId: string, _request: Request, door: { bearerToken: string }) => {
      mockBearer = door.bearerToken;
      return new Response("{}", { status: 200 });
    });
    registerMockInProcessHandler(mockHandler);

    try {
      const { app, token } = createEvalsTestApp();
      const response = await postJson(app, "/api/web/evals/run", runSuiteBody, token);
      expect(response.status).toBe(202);
      const configs = managerConfigsMock.mock.calls.at(-1)?.[0] as Record<string, { baseFetch?: typeof fetch }>;
      const mockConfig = configs["server-1"];
      expect(mockConfig?.baseFetch).toBeTypeOf("function");
      await mockConfig.baseFetch!("https://mock.mcpjam.invalid/mock1", { method: "POST", body: "{}" });

      expect(scopedBearer.authorizeForDispatch).toHaveBeenCalledOnce();
      expect(mockBearer).toBe("run-token-2");
      expect(await bearerTurnAuthorization(scopedBearer)!.getAuthorization()).toBe("Bearer run-token-2");
      expect(scopedBearer.authorizeForDispatch).toHaveBeenCalledTimes(2);
    } finally {
      execution.resolve();
      registerMockInProcessHandler(undefined);
      await flushPromises();
    }
  });

  it("marks hosted suite runs failed when detached execution rejects", async () => {
    const execution = deferred();
    const finalize = vi.fn().mockResolvedValue(undefined);
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize },
      execute: vi.fn(() => execution.promise),
    });

    const { app, token } = createEvalsTestApp();
    const response = await postJson(
      app,
      "/api/web/evals/run",
      runSuiteBody,
      token,
    );

    expect(response.status).toBe(202);
    execution.reject(new Error("model provider unavailable"));
    await flushPromises();

    expect(finalize).toHaveBeenCalledWith({
      status: "failed",
      notes: "model provider unavailable",
    });
    expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
  });

  it("disconnects immediately when hosted suite run setup fails before detaching", async () => {
    const order: string[] = [];
    disconnectAllServersMock.mockImplementationOnce(async () => {
      order.push("cleanup");
    });
    const runBearer = {
      current: () => "renewed-run-token",
      last: () => "renewed-run-token",
      onRenew: vi.fn(),
      stop: vi.fn(() => order.push("stop")),
    };
    requestRunBearerMock.mockResolvedValueOnce(runBearer);
    prepareEvalRunMock.mockImplementationOnce(async (_manager, request) => {
      await request.createRunBearer("project-1");
      throw new Error("quota exceeded");
    });

    const { app, token } = createEvalsTestApp();
    const response = await postJson(
      app,
      "/api/web/evals/run",
      runSuiteBody,
      token,
    );
    const { status, data } = await expectJson<{
      code: string;
      message: string;
    }>(response);

    expect(status).toBe(500);
    expect(data.message).toContain("reference");
    expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
    expect(runBearer.stop).toHaveBeenCalledOnce();
    expect(order).toEqual(["cleanup", "stop"]);
  });

  it("passes hosted server names through to eval suite runs", async () => {
    prepareEvalRunMock.mockResolvedValueOnce({
      suiteId: "suite-1",
      runId: "run-1",
      caseUpsert: { committed: [], failed: [] },
      recorder: { finalize: vi.fn().mockResolvedValue(undefined) },
      execute: vi.fn().mockResolvedValue(undefined),
    });

    const { app, token } = createEvalsTestApp();
    const response = await postJson(
      app,
      "/api/web/evals/run",
      {
        projectId: "project-1",
        serverIds: ["srv-1"],
        serverNames: ["server-1"],
        suiteName: "Hosted Suite",
        tests: [
          {
            title: "Test",
            query: "Hello",
            runs: 1,
            model: "openai/gpt-5-mini",
            provider: "openai",
            expectedToolCalls: [],
          },
        ],
      },
      token,
    );

    expect(response.status).toBe(202);
    expect(prepareEvalRunMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        projectId: "project-1",
        serverIds: ["srv-1"],
        serverNames: ["server-1"],
        convexAuthToken: token,
      }),
    );
    await flushPromises();
  });

  it("streams hosted compare quick runs from /api/web/evals/stream-test-case", async () => {
    const encoder = new TextEncoder();
    streamEvalTestCaseWithManagerMock.mockResolvedValueOnce(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"trace_snapshot","turnIndex":0,"snapshotKind":"step_finish","trace":{"traceVersion":1,"messages":[{"role":"user","content":"Hello"}]},"actualToolCalls":[],"usage":{"inputTokens":1,"outputTokens":1,"totalTokens":2}}\n\n',
            ),
          );
          controller.close();
        },
      }),
    );

    const { app, token } = createEvalsTestApp();
    const response = await postJson(
      app,
      "/api/web/evals/stream-test-case",
      {
        projectId: "project-1",
        serverIds: ["server-1"],
        testCaseId: "test-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        compareRunId: "cmp_stream",
        // Pins and knobs on the ONE eval route that builds its own manager
        // rather than going through the wrappers that extract them. Its
        // schema has always accepted these; until the extraction below it
        // connected as though none had been sent.
        clientInfo: { name: "Pinned Client", version: "1.0.0" },
        supportedProtocolVersions: ["2025-11-25"],
        mcpProtocolVersionsByServerId: { "server-1": "2025-11-25" },
        suppressListenChannel: true,
        dropToolListChanged: true,
        toolCallCancellation: { legacy: false, modern: false },
      },
      token,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await expect(response.text()).resolves.toContain('"type":"trace_snapshot"');
    expect(streamEvalTestCaseWithManagerMock).toHaveBeenCalledTimes(1);
    expect(streamEvalTestCaseWithManagerMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        projectId: "project-1",
        serverIds: ["server-1"],
        testCaseId: "test-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        compareRunId: "cmp_stream",
        convexAuthToken: token,
      }),
    );
    expect(managerConfigsMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        "server-1": expect.objectContaining({
          clientInfo: { name: "Pinned Client", version: "1.0.0" },
          supportedProtocolVersions: ["2025-11-25"],
          mcpProtocolVersion: "2025-11-25",
          suppressListenChannel: true,
          dropToolListChanged: true,
          toolCallCancellation: { legacy: false, modern: false },
        }),
      }),
    );
  });

  describe("environment quick runs", () => {
    const resolvedEnvironment = {
      environmentRef: { environmentId: "env-1", name: "Prod", revision: 2 },
      hostId: "host-env",
      hostConfigId: "cfg-env",
      effectiveModelId: "openai/gpt-5",
      modelSource: "environment",
      selectedServerIds: ["env-srv"],
      effectiveServerIds: ["env-srv"],
      servers: [{ serverId: "env-srv", name: "billing" }],
    };

    it("streams on the environment's servers as its client, whatever the body sent", async () => {
      environmentQueryMock.mockResolvedValueOnce(resolvedEnvironment);
      streamEvalTestCaseWithManagerMock.mockResolvedValueOnce(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
      );
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/stream-test-case",
        {
          projectId: "project-1",
          serverIds: [],
          testCaseId: "test-case-1",
          environmentId: "env-1",
          idempotencyKey: "click-1234567",
        },
        token,
      );
      expect(response.status).toBe(200);
      expect(environmentQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:resolveEnvironmentForLaunch",
        {
          projectId: "project-1",
          environmentId: "env-1",
          serverSource: "environment_only",
        },
      );
      // Connected as the environment's client…
      expect(loadSuiteHostConfigMock).toHaveBeenCalledWith(
        expect.anything(),
        undefined,
        "host-env",
      );
      // …with exactly its closed server set, handing the SAME resolution to
      // the shared preparation.
      expect(streamEvalTestCaseWithManagerMock.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          environmentId: "env-1",
          idempotencyKey: "click-1234567",
          resolvedEnvironment,
          serverIds: ["env-srv"],
          serverNames: ["billing"],
        }),
      );
      expect(Object.keys(managerConfigsMock.mock.calls[0]?.[0] ?? {})).toEqual([
        "env-srv",
      ]);
    });

    it.each([
      ["/api/web/evals/run-test-case", runEvalTestCaseWithManagerMock],
      ["/api/web/evals/generate-tests", generateEvalTestsWithManagerMock],
      [
        "/api/web/evals/generate-negative-tests",
        generateNegativeEvalTestsWithManagerMock,
      ],
      ["/api/web/evals/stream-test-case", streamEvalTestCaseWithManagerMock],
    ])(
      "%s hands the run the delegated JWT, not the raw bearer",
      async (path, handlerMock) => {
        delegatedBearer.value = "delegated-jwt";
        environmentQueryMock.mockResolvedValueOnce(resolvedEnvironment);
        handlerMock.mockResolvedValueOnce(
          handlerMock === streamEvalTestCaseWithManagerMock
            ? new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.close();
                },
              })
            : { success: true, tests: [], iteration: { _id: "iter-1" } },
        );
        const { app, token } = createEvalsTestApp();
        const response = await postJson(
          app,
          path,
          {
            projectId: "project-1",
            serverIds: [],
            testCaseId: "test-case-1",
            environmentId: "env-1",
          },
          token,
        );
        expect(response.status).toBe(200);
        expect(handlerMock.mock.calls[0]?.[1]).toEqual(
          expect.objectContaining({ convexAuthToken: "delegated-jwt" }),
        );
      },
    );

    it("refuses a client configuration override before resolving anything", async () => {
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/run-test-case",
        {
          projectId: "project-1",
          serverIds: [],
          testCaseId: "test-case-1",
          environmentId: "env-1",
          hostConfigOverride: { hostStyle: "chatgpt" },
        },
        token,
      );
      expect(response.status).toBe(400);
      expect(environmentQueryMock).not.toHaveBeenCalled();
      expect(runEvalTestCaseWithManagerMock).not.toHaveBeenCalled();
    });

    it("refuses an environment that pins a sandbox image, before connecting", async () => {
      environmentQueryMock.mockResolvedValueOnce({
        ...resolvedEnvironment,
        computerEnvironmentId: "image-1",
      });
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/run-test-case",
        {
          projectId: "project-1",
          serverIds: [],
          testCaseId: "test-case-1",
          environmentId: "env-1",
        },
        token,
      );
      const { status, data } = await expectJson<{
        message: string;
        details: { code: string };
      }>(response);
      expect(status).toBe(409);
      expect(data.message).toMatch(/Start run/);
      expect(data.details.code).toBe("ENV_QUICK_RUN_UNSUPPORTED");
      expect(managerConfigsMock).not.toHaveBeenCalled();
      expect(runEvalTestCaseWithManagerMock).not.toHaveBeenCalled();
    });

    it("runs a buffered quick run with the preflight resolution", async () => {
      environmentQueryMock.mockResolvedValueOnce(resolvedEnvironment);
      runEvalTestCaseWithManagerMock.mockResolvedValueOnce({
        success: true,
        iteration: { _id: "iter-1" },
      });
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/run-test-case",
        {
          projectId: "project-1",
          serverIds: [],
          testCaseId: "test-case-1",
          environmentId: "env-1",
        },
        token,
      );
      expect(response.status).toBe(200);
      expect(runEvalTestCaseWithManagerMock.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          resolvedEnvironment,
          serverIds: ["env-srv"],
        }),
      );
    });

    it("quick-runs an environment that connects no servers, as Start run does", async () => {
      const serverless = {
        ...resolvedEnvironment,
        selectedServerIds: [],
        effectiveServerIds: [],
        servers: [],
      };
      environmentQueryMock.mockResolvedValueOnce(serverless);
      runEvalTestCaseWithManagerMock.mockResolvedValueOnce({
        success: true,
        iteration: { _id: "iter-1" },
      });
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/run-test-case",
        {
          projectId: "project-1",
          serverIds: [],
          testCaseId: "test-case-1",
          environmentId: "env-1",
        },
        token,
      );
      expect(response.status).toBe(200);
      expect(runEvalTestCaseWithManagerMock.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          resolvedEnvironment: serverless,
          serverIds: [],
        }),
      );
    });
  });

  describe("environment-scoped generation", () => {
    const resolvedEnvironment = {
      environmentRef: { environmentId: "env-1", name: "Prod", revision: 2 },
      hostId: "host-env",
      hostConfigId: "cfg-env",
      effectiveModelId: "openai/gpt-5",
      modelSource: "environment",
      selectedServerIds: ["env-srv"],
      effectiveServerIds: ["env-srv", "plugin-srv"],
      servers: [
        { serverId: "env-srv", name: "billing" },
        { serverId: "plugin-srv", name: "acme" },
      ],
    };

    it.each([
      ["/api/web/evals/generate-tests", generateEvalTestsWithManagerMock],
      [
        "/api/web/evals/generate-negative-tests",
        generateNegativeEvalTestsWithManagerMock,
      ],
    ])(
      "%s connects the environment's servers, plugins included, whatever the body sent",
      async (path, generateMock) => {
        environmentQueryMock.mockResolvedValueOnce(resolvedEnvironment);
        generateMock.mockResolvedValueOnce({ success: true, tests: [] });
        const { app, token } = createEvalsTestApp();
        const response = await postJson(
          app,
          path,
          {
            projectId: "project-1",
            serverIds: ["browser-picked"],
            environmentId: "env-1",
          },
          token,
        );
        expect(response.status).toBe(200);
        expect(environmentQueryMock).toHaveBeenCalledWith(
          "projectEnvironments:resolveEnvironmentForLaunch",
          {
            projectId: "project-1",
            environmentId: "env-1",
            serverSource: "environment_only",
          },
        );
        expect(
          Object.keys(managerConfigsMock.mock.calls[0]?.[0] ?? {}),
        ).toEqual(["env-srv", "plugin-srv"]);
        expect(generateMock.mock.calls[0]?.[1]).toEqual(
          expect.objectContaining({
            environmentId: "env-1",
            serverIds: ["env-srv", "plugin-srv"],
            serverNames: ["billing", "acme"],
          }),
        );
      },
    );

    it("requires a project to resolve the environment", async () => {
      const { app, token } = createEvalsTestApp();
      const response = await postJson(
        app,
        "/api/web/evals/generate-tests",
        { serverIds: [], environmentId: "env-1" },
        token,
      );
      expect(response.status).toBe(400);
      expect(environmentQueryMock).not.toHaveBeenCalled();
      expect(generateEvalTestsWithManagerMock).not.toHaveBeenCalled();
    });
  });

  it("rejects direct guest compare quick run bodies", async () => {
    const { app } = createEvalsTestApp();
    const { token } = issueGuestToken();

    const response = await postJson(
      app,
      "/api/web/evals/stream-test-case",
      {
        serverUrl: "https://guest.example.com/mcp",
        serverName: "Guest Server",
        testCaseId: "guest-case-1",
        model: "openai/gpt-5-mini",
        provider: "openai",
        compareRunId: "cmp_guest",
      },
      token,
    );

    const { status, data } = await expectJson<{
      code: string;
      message: string;
    }>(response);

    expect(status).toBe(400);
    expect(data.code).toBe("VALIDATION_ERROR");
    expect(streamEvalTestCaseWithManagerMock).not.toHaveBeenCalled();
  });

  it("allows guests to run full eval suites", async () => {
    prepareEvalRunMock.mockImplementationOnce(async (_manager, request) => {
      await request.createRunBearer?.("guest-project-1");
      return {
        suiteId: "guest-suite-1",
        runId: "guest-run-1",
        caseUpsert: { committed: [], failed: [] },
        recorder: { finalize: vi.fn().mockResolvedValue(undefined) },
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });

    const { app } = createEvalsTestApp();
    const { token } = issueGuestToken();

    const response = await postJson(
      app,
      "/api/web/evals/run",
      {
        projectId: "guest-project-1",
        serverIds: ["guest-srv-1"],
        serverNames: ["guest-server-1"],
        suiteName: "Guest Suite",
        tests: [
          {
            title: "Test",
            query: "Hello",
            runs: 1,
            model: "openai/gpt-5-mini",
            provider: "openai",
            expectedToolCalls: [],
          },
        ],
      },
      token,
    );

    expect(response.status).toBe(202);
    expect(requestRunBearerMock).not.toHaveBeenCalled();
    expect(prepareEvalRunMock).toHaveBeenCalledTimes(1);
    expect(prepareEvalRunMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        projectId: "guest-project-1",
        serverIds: ["guest-srv-1"],
        convexAuthToken: token,
      }),
    );
    await flushPromises();
  });
});
