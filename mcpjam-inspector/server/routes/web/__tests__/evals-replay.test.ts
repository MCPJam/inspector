import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bearerAuthMiddleware } from "../../../middleware/bearer-auth.js";
import { guestRateLimitMiddleware } from "../../../middleware/guest-rate-limit.js";
import { mapRuntimeError, webError } from "../errors.js";

const {
  convexQueryMock,
  captureToolSnapshotForEvalAuthoringMock,
  fetchReplayConfigMock,
  storeReplayConfigMock,
  startSuiteRunWithRecorderMock,
  runEvalSuiteWithAiSdkMock,
  disconnectAllServersMock,
  requestRunBearerMock,
  setAuthMock,
  getConvexBearerMock,
  convexClientTokens,
} = vi.hoisted(() => ({
  convexQueryMock: vi.fn(),
  captureToolSnapshotForEvalAuthoringMock: vi.fn(),
  fetchReplayConfigMock: vi.fn(),
  storeReplayConfigMock: vi.fn(),
  startSuiteRunWithRecorderMock: vi.fn(),
  runEvalSuiteWithAiSdkMock: vi.fn(),
  disconnectAllServersMock: vi.fn().mockResolvedValue(undefined),
  requestRunBearerMock: vi.fn(),
  setAuthMock: vi.fn(),
  getConvexBearerMock: vi.fn(),
  convexClientTokens: [] as string[],
}));

vi.mock("../../../services/evals/route-helpers.js", () => ({
  buildReplayManager: vi.fn(() => ({
    disconnectAllServers: disconnectAllServersMock,
    connectToServer: vi.fn().mockResolvedValue(undefined),
    getConnectionStatus: vi.fn(() => "connected"),
    getToolsForAiSdk: vi.fn().mockResolvedValue({}),
  })),
  connectReplayManagerServers: vi.fn().mockResolvedValue(undefined),
  createConvexClient: vi.fn((token: string) => {
    convexClientTokens.push(token);
    return { query: convexQueryMock, setAuth: setAuthMock };
  }),
  captureToolSnapshotForEvalAuthoring: (...args: unknown[]) =>
    captureToolSnapshotForEvalAuthoringMock(...args),
  fetchReplayConfig: (...args: unknown[]) => fetchReplayConfigMock(...args),
  requireConvexHttpUrl: vi.fn(() => "https://convex.example"),
  storeReplayConfig: (...args: unknown[]) => storeReplayConfigMock(...args),
}));

vi.mock("../../../services/evals/recorder", () => ({
  startSuiteRunWithRecorder: (...args: unknown[]) =>
    startSuiteRunWithRecorderMock(...args),
}));

vi.mock("../../../services/evals-runner", () => ({
  runEvalSuiteWithAiSdk: (...args: unknown[]) =>
    runEvalSuiteWithAiSdkMock(...args),
}));

vi.mock("../../../services/evals/request-run-bearer.js", () => ({
  prepareEvalRunBearer: (...args: unknown[]) => requestRunBearerMock(...args),
}));

vi.mock("../../../utils/v1-convex-token.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../utils/v1-convex-token.js")>();
  return {
    ...actual,
    getConvexBearerForRequest: (...args: unknown[]) => getConvexBearerMock(...args),
  };
});

import evalsRoutes from "../evals.js";

function createApp(options?: { authMethod?: "authkit_jwt" | "workos_api_key" }) {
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
  return app;
}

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

describe("web replay route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    convexClientTokens.length = 0;
    getConvexBearerMock.mockResolvedValue("token-123");
    requestRunBearerMock.mockImplementation(async (_context: unknown, _projectId: string, originalBearer: string) => originalBearer);
    convexQueryMock.mockResolvedValue({
      suiteId: "suite-1",
      projectId: "project-1",
      hasServerReplayConfig: true,
      environment: { servers: ["srv_asana"] },
    });
    fetchReplayConfigMock.mockResolvedValue({
      runId: "source-run",
      suiteId: "suite-1",
      servers: [
        {
          serverId: "excalidraw",
          url: "https://mcp.excalidraw.com",
        },
      ],
    });
    captureToolSnapshotForEvalAuthoringMock.mockResolvedValue({
      toolSnapshot: {
        version: 1,
        capturedAt: 123,
        servers: [
          {
            serverId: "excalidraw",
            tools: [
              {
                name: "search",
                description: "Find drawings.",
                inputSchema: { type: "object" },
              },
            ],
          },
        ],
      },
      toolSnapshotDebug: {
        captureResult: {
          status: "complete",
          serverCount: 1,
          toolCount: 1,
          failedServerCount: 0,
          failedServerIds: [],
        },
        promptSection: "# Available MCP Tools",
        promptSectionTruncated: false,
        promptSectionMaxChars: 30000,
        fallbackReason: null,
        fullSnapshot: null,
      },
    });
    startSuiteRunWithRecorderMock.mockResolvedValue({
      runId: "replay-run",
      recorder: null,
      config: {
        tests: [],
        environment: { servers: ["excalidraw"] },
      },
      hostConfig: {},
    });
    runEvalSuiteWithAiSdkMock.mockResolvedValue(undefined);
    storeReplayConfigMock.mockResolvedValue(undefined);
  });

  it("converts the original caller before looking up a saved source run", async () => {
    getConvexBearerMock.mockResolvedValueOnce("delegated-org-jwt");
    const response = await createApp({ authMethod: "workos_api_key" }).request("/api/web/evals/replay-run", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-123" },
      body: JSON.stringify({ runId: "source-run" }),
    });

    expect(response.status).toBe(202);
    expect(getConvexBearerMock).toHaveBeenCalledOnce();
    expect(convexClientTokens[0]).toBe("delegated-org-jwt");
    expect(convexQueryMock).toHaveBeenCalled();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores replay config on the new run and executes with replay-config server ids", async () => {
    const execution = deferred();
    runEvalSuiteWithAiSdkMock.mockReturnValueOnce(execution.promise);
    const runBearer = {
      current: () => "renewed-run-token",
      last: () => "renewed-run-token",
      onRenew: vi.fn(),
      stop: vi.fn(),
    };
    requestRunBearerMock.mockResolvedValueOnce(runBearer);

    const response = await createApp().request("/api/web/evals/replay-run", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-123",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        runId: "source-run",
      }),
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      suiteId: "suite-1",
      runId: "replay-run",
      sourceRunId: "source-run",
      status: "running",
      message: "Replay started. Results will appear shortly.",
    });
    expect(startSuiteRunWithRecorderMock).toHaveBeenCalledWith(
      expect.objectContaining({
        serverIds: ["excalidraw"],
        replayedFromRunId: "source-run",
        toolSnapshot: expect.objectContaining({
          servers: [
            expect.objectContaining({
              serverId: "excalidraw",
            }),
          ],
        }),
        toolSnapshotDebug: expect.objectContaining({
          captureResult: expect.objectContaining({
            status: "complete",
          }),
        }),
      }),
    );
    expect(requestRunBearerMock).toHaveBeenCalledWith(
      expect.anything(),
      "project-1",
      "token-123",
      { includeDetachedRunOrigin: true, retryWhenSessionListUnavailable: true },
    );
    expect(setAuthMock).toHaveBeenCalledWith("renewed-run-token");
    expect(storeReplayConfigMock).toHaveBeenCalledWith(
      "replay-run",
      [
        {
          serverId: "excalidraw",
          url: "https://mcp.excalidraw.com",
        },
      ],
      "renewed-run-token",
    );
    expect(disconnectAllServersMock).not.toHaveBeenCalled();

    await flushPromises();
    expect(runEvalSuiteWithAiSdkMock).toHaveBeenCalledTimes(1);
    const executionBearer = runEvalSuiteWithAiSdkMock.mock.calls[0]?.[0]
      .convexAuthToken as { current: () => string };
    expect(executionBearer.current()).toBe("renewed-run-token");
    expect(disconnectAllServersMock).not.toHaveBeenCalled();

    execution.resolve(undefined);
    await flushPromises();

    expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
    expect(runBearer.stop).toHaveBeenCalledOnce();
  });

  it("does not execute an idempotent replay and releases only its request bearer", async () => {
    const runBearer = {
      current: () => "renewed-run-token",
      last: () => "renewed-run-token",
      onRenew: vi.fn(),
      stop: vi.fn(),
    };
    requestRunBearerMock.mockResolvedValueOnce(runBearer);
    startSuiteRunWithRecorderMock.mockResolvedValueOnce({
      runId: "replay-run",
      recorder: null,
      config: { tests: [], environment: { servers: ["excalidraw"] } },
      hostConfig: {},
      deduped: true,
      status: "running",
    });

    const response = await createApp().request("/api/web/evals/replay-run", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-123",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ runId: "source-run" }),
    });

    expect(response.status).toBe(202);
    await flushPromises();
    expect(runEvalSuiteWithAiSdkMock).not.toHaveBeenCalled();
    expect(disconnectAllServersMock).toHaveBeenCalledOnce();
    expect(runBearer.stop).toHaveBeenCalledOnce();
  });

  it("marks replay runs failed when detached execution rejects", async () => {
    const execution = deferred();
    const finalize = vi.fn().mockResolvedValue(undefined);
    startSuiteRunWithRecorderMock.mockResolvedValueOnce({
      runId: "replay-run",
      recorder: { finalize },
      config: {
        tests: [],
        environment: { servers: ["excalidraw"] },
      },
      hostConfig: {},
    });
    runEvalSuiteWithAiSdkMock.mockReturnValueOnce(execution.promise);

    const response = await createApp().request("/api/web/evals/replay-run", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-123",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        runId: "source-run",
      }),
    });

    expect(response.status).toBe(202);
    await flushPromises();

    execution.reject(new Error("replay provider failed"));
    await flushPromises();

    expect(finalize).toHaveBeenCalledWith({
      status: "failed",
      notes: "replay provider failed",
    });
    expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
  });

  it("does not re-finalize replay runs that are already terminal", async () => {
    const execution = deferred();
    const finalize = vi.fn().mockResolvedValue(undefined);
    convexQueryMock.mockImplementation(async (query: string) => query === "testSuites:getTestSuiteRun"
      ? { status: "completed" }
      : {
          suiteId: "suite-1",
          projectId: "project-1",
          hasServerReplayConfig: true,
          environment: { servers: ["srv_asana"] },
        });
    startSuiteRunWithRecorderMock.mockResolvedValueOnce({
      runId: "replay-run",
      recorder: { finalize },
      config: {
        tests: [],
        environment: { servers: ["excalidraw"] },
      },
      hostConfig: {},
    });
    runEvalSuiteWithAiSdkMock.mockReturnValueOnce(execution.promise);

    const response = await createApp().request("/api/web/evals/replay-run", {
      method: "POST",
      headers: {
        Authorization: "Bearer token-123",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        runId: "source-run",
      }),
    });

    expect(response.status).toBe(202);
    await flushPromises();

    execution.reject(new Error("cancelled elsewhere"));
    await flushPromises();

    expect(finalize).not.toHaveBeenCalled();
    expect(disconnectAllServersMock).toHaveBeenCalledTimes(1);
  });

  // Same defect as the MCP replay route: `passCriteria` was a bare, unbounded
  // `z.object`, so the canonical `minimumPassRatePercent` was STRIPPED — a
  // replay losing the one override it was sent to apply — and `0.8` was
  // accepted as 0.8%, a gate that could not fail.
  describe("the pass-criteria override", () => {
    async function replay(passCriteria: unknown): Promise<Response> {
      return createApp().request("/api/web/evals/replay-run", {
        method: "POST",
        headers: {
          Authorization: "Bearer token-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ runId: "source-run", passCriteria }),
      });
    }

    it("carries the canonical spelling through instead of dropping it", async () => {
      const response = await replay({ minimumPassRatePercent: 80 });

      expect(response.status).toBe(202);
      expect(startSuiteRunWithRecorderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          passCriteria: { minimumPassRate: 80 },
        }),
      );
    });

    it("refuses a fraction, which would make the replay's gate unfailable", async () => {
      const response = await replay({ minimumPassRate: 0.8 });

      expect(response.status).toBe(400);
      expect(startSuiteRunWithRecorderMock).not.toHaveBeenCalled();
    });
  });
});
