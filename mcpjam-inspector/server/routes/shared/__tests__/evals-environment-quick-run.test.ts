/**
 * Environment quick runs through the shared single-case preparation.
 *
 * Pins the inspector half of the contract: a request naming an environment
 * connects the environment's servers as its client, COMMITS every attempt in
 * the backend before any model or tool call, executes the committed rows with
 * the committed model and frozen host config, and fails closed — a refused
 * commit executes nothing, a failure after the commit finalizes the committed
 * rows, and a replayed commit is never executed twice.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

const queryMock = vi.hoisted(() => vi.fn());
const actionMock = vi.hoisted(() => vi.fn());
const mutationMock = vi.hoisted(() => vi.fn(async () => null));
const streamTestCaseMock = vi.hoisted(() => vi.fn());
const runEvalSuiteMock = vi.hoisted(() => vi.fn());
const shouldUseLocalHarnessMock = vi.hoisted(() => vi.fn(async () => false));

vi.mock("../../../utils/harness/local/run-resources.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../utils/harness/local/run-resources.js")>(),
  shouldUseLocalHarness: shouldUseLocalHarnessMock,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class MockConvexHttpClient {
    setAuth = vi.fn();
    query = (...args: unknown[]) => queryMock(...args);
    mutation = (...args: unknown[]) => mutationMock(...(args as []));
    action = (ref: Parameters<typeof convexFunctionName>[0], ...args: unknown[]) =>
      actionMock(convexFunctionName(ref), ...args);
  },
}));

vi.mock("../../../services/evals-runner", async () => {
  const actual = await vi.importActual<
    typeof import("../../../services/evals-runner")
  >("../../../services/evals-runner");
  return {
    ...actual,
    streamTestCase: (...args: unknown[]) => streamTestCaseMock(...args),
    runEvalSuiteWithAiSdk: (...args: unknown[]) => runEvalSuiteMock(...args),
  };
});

vi.mock("../../../utils/org-model-config", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../utils/org-model-config")>(),
  resolveOrgModelConfig: vi.fn(async () => ({
    aiKeyPolicy: { requireOrgKeys: false }, providers: [],
  })),
}));

import {
  prepareSingleCaseExecution,
  runEvalTestCaseWithManager,
  streamEvalTestCaseWithManager,
} from "../evals";
import { WebRouteError } from "../../web/errors";
import { QUICK_RUN_GRADING_MODE } from "../../../services/evals/grading-mode";

const RESOLVED = {
  environmentRef: { environmentId: "env-1", name: "Prod", revision: 3 },
  hostId: "host-1",
  hostName: "Claude",
  hostConfigId: "cfg-live",
  effectiveModelId: "openai/gpt-5",
  modelSource: "environment",
  selectedServerIds: ["srv-1"],
  effectiveServerIds: ["srv-1"],
  pluginVersions: [],
  servers: [{ serverId: "srv-1", name: "billing" }],
  serverAttachmentId: "group-1",
};

const FROZEN_HOST_CONFIG = {
  id: "cfg-base",
  hostStyle: "claude",
  modelId: "openai/gpt-5",
  systemPrompt: "Frozen prompt.",
  temperature: 0.2,
  serverIds: ["srv-1"],
};

const EXECUTION = {
  environmentRef: { environmentId: "env-1", name: "Prod", revision: 3 },
  hostId: "host-1",
  hostConfig: FROZEN_HOST_CONFIG,
  hostConfigId: "cfg-iteration",
  model: "openai/gpt-5",
  provider: "openai",
  modelSource: "environment",
  selectedServerIds: ["srv-1"],
  pluginServerIds: [],
  effectiveServerIds: ["srv-1"],
  pluginVersions: [],
  pinnedSkillCount: 0,
};

const clientManager = {
  listServers: vi.fn(() => ["srv-1"]),
  hasServer: vi.fn((id: string) => id === "srv-1"),
  getToolsForAiSdk: vi.fn(async () => ({})),
  listTools: vi.fn(async () => ({ tools: [] })),
  getConnectionStatus: vi.fn(() => "connected"),
};

function baseRequest(overrides: Record<string, unknown> = {}) {
  return {
    testCaseId: "case-1",
    projectId: "project-1",
    environmentId: "env-1",
    convexAuthToken: "token",
    modelApiKeys: { openai: "sk-test" },
    testCaseOverrides: { query: "Refund the last charge", runs: 2 },
    ...overrides,
  } as Parameters<typeof streamEvalTestCaseWithManager>[1];
}

function legacyRetryRequest(model: string, namedHostId = "host-attached") {
  return baseRequest({
    environmentId: undefined,
    namedHostId,
    serverIds: ["srv-1"],
    model,
    provider: "openai",
    quickRunAccounts: { plan: [], serverIds: ["srv-1"] },
    retryTarget: { hostId: namedHostId, modelId: "openai/gpt-5", venue: "hosted" },
    testCaseOverrides: { runs: 5 },
  });
}

function commitResponse(overrides: Record<string, unknown> = {}) {
  return {
    iterationIds: ["iter-1", "iter-2"],
    execution: EXECUTION,
    replayed: false,
    ...overrides,
  };
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (let i = 0; i < 64; i++) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
  throw new Error("stream did not finish");
}

function actionCalls(name: string) {
  return actionMock.mock.calls.filter((call) => call[0] === name);
}

function convexFunctionName(reference: string | Parameters<typeof getFunctionName>[0]) {
  return typeof reference === "string" ? reference : getFunctionName(reference);
}

describe("environment quick runs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shouldUseLocalHarnessMock.mockReset().mockResolvedValue(false);
    clientManager.listTools.mockReset().mockResolvedValue({ tools: [] });
    clientManager.getConnectionStatus.mockReset().mockReturnValue("connected");
    process.env.CONVEX_URL = "https://example.convex.cloud";
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    queryMock.mockImplementation(async (
      ref: string | Parameters<typeof getFunctionName>[0],
      args?: unknown,
    ) => {
      const name = convexFunctionName(ref);
      if (name === "projectEnvironments:resolveEnvironmentForLaunch") {
        return RESOLVED;
      }
      if (name === "testSuites:getTestCase") {
        return {
          _id: "case-1",
          title: "Refund",
          query: "Refund",
          testSuiteId: "suite-1",
          evalTestSuiteId: "suite-1",
          projectId: "project-1",
          models: [{ model: "openai/gpt-5-mini", provider: "openai" }],
        };
      }
      if (name === "testSuites:getSuiteRunServerSelection") {
        return { serverIds: ["srv-1"], serverNames: ["billing"] };
      }
      if (name === "testSuites:getTestSuite") {
        return { hostAttachments: [{ namedHostId: "host-attached" }] };
      }
      if (name === "hosts:getHost") {
        return { config: { hostStyle: "claude", systemPrompt: "Live." } };
      }
      if (name === "testSuites:getQuickRunPinnedSkills") {
        return { pinnedSkills: [], skillsExcluded: false };
      }
      if (name === "testSuites:resolveQuickRunPluginServersForExecution") {
        return { servers: [], unavailable: [], droppedSnapshotServerIds: [] };
      }
      if (name === "testSuites:getTestIteration") {
        return {
          _id: (args as any)?.iterationId ?? "iter-1",
          status: "completed",
          result: "passed",
        };
      }
      if (name === "testSuites:listTestIterations") {
        return [{ _id: "someone-elses-iteration", status: "completed" }];
      }
      return null;
    });
    actionMock.mockImplementation(async (name: string) => {
      if (name === "testSuites:startQuickRunIterations") {
        return commitResponse();
      }
      return null;
    });
    streamTestCaseMock.mockImplementation(async () => [
      { iterationId: "iter-1", evaluation: { passed: true } },
    ]);
    runEvalSuiteMock.mockImplementation(async () => ({
      quickRunIterationOutcomes: [],
    }));
  });

  afterEach(() => {
    delete process.env.CONVEX_URL;
    delete process.env.CONVEX_HTTP_URL;
  });

  it("commits one retry with the original client, model and venue", async () => {
    actionMock.mockResolvedValueOnce(commitResponse({ iterationIds: ["iter-1"] }));
    await prepareSingleCaseExecution(
      clientManager as never,
      baseRequest({
        retryTarget: { hostId: "host-1", modelId: "openai/gpt-5", venue: "hosted" },
        testCaseOverrides: { runs: 5 },
      }),
    );
    expect(actionCalls("testSuites:startQuickRunIterations")).toHaveLength(1);
    expect(actionCalls("testSuites:startQuickRunIterations")[0]?.[1]).toMatchObject({
      count: 1,
      environment: { environmentId: "env-1" },
    });
  });

  it("re-resolves an environment preflight for a hosted retry when a local runner is ready", async () => {
    shouldUseLocalHarnessMock.mockResolvedValue(true);
    const hostedEnvironment = { ...RESOLVED, runtimeVenue: "hosted" };
    queryMock.mockResolvedValueOnce(hostedEnvironment);
    actionMock.mockResolvedValueOnce(commitResponse({ iterationIds: ["iter-1"] }));
    const prepared = await prepareSingleCaseExecution(
      clientManager as never,
      baseRequest({
        runtimeVenue: "local",
        resolvedEnvironment: { ...RESOLVED, runtimeVenue: "local" },
        retryTarget: { hostId: "host-1", modelId: "openai/gpt-5", venue: "hosted" },
      }),
    );
    expect(queryMock).toHaveBeenCalledWith(
      "projectEnvironments:resolveEnvironmentForLaunch",
      expect.objectContaining({ runtimeVenue: "hosted" }),
    );
    expect(shouldUseLocalHarnessMock).not.toHaveBeenCalled();
    expect(prepared.harnessRuntimeVenue).toBe("hosted");
    expect(actionCalls("testSuites:startQuickRunIterations")[0]?.[1]).toMatchObject({
      count: 1,
      environment: { environmentId: "env-1", runtimeVenue: "hosted" },
    });
  });

  it("refuses a removed legacy client before starting a billable attempt", async () => {
    await expect(
      prepareSingleCaseExecution(
        clientManager as never,
        legacyRetryRequest("gpt-5", "host-original"),
      ),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining("original client") });
    expect(actionMock).not.toHaveBeenCalled();
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it("commits one legacy retry on the attached client and matching model", async () => {
    actionMock.mockResolvedValueOnce({ iterationIds: ["iter-1"], replayed: false });
    const prepared = await prepareSingleCaseExecution(
      clientManager as never,
      legacyRetryRequest("gpt-5"),
    );
    const commits = actionCalls("testSuites:startQuickRunIterations");
    expect(commits).toHaveLength(1);
    expect(commits[0]?.[1]).toMatchObject({
      count: 1,
      namedHostId: "host-attached",
      runtimeVenue: "hosted",
      testCaseSnapshot: { model: "gpt-5", provider: "openai" },
    });
    expect(prepared.accountCommit?.iterationIds).toEqual(["iter-1"]);
  });

  it("refuses a legacy retry with a different model before commit", async () => {
    await expect(
      prepareSingleCaseExecution(
        clientManager as never,
        legacyRetryRequest("gpt-5-mini"),
      ),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("original client or model"),
    });
    expect(actionMock).not.toHaveBeenCalled();
    expect(mutationMock).not.toHaveBeenCalled();
  });

  it.each([
    { hostId: "another-client", modelId: "openai/gpt-5", venue: "hosted" },
    { hostId: "host-1", modelId: "another-model", venue: "hosted" },
    { hostId: "host-1", modelId: "openai/gpt-5", venue: "local" },
    { hostId: "host-1", modelId: "openai/gpt-5", venue: "hosted", revision: 2 },
  ])("refuses a retry when the original target is unavailable: %o", async (retryTarget) => {
    await expect(
      prepareSingleCaseExecution(clientManager as never, baseRequest({ retryTarget })),
    ).rejects.toMatchObject({ status: 409 });
    expect(actionCalls("testSuites:startQuickRunIterations")).toHaveLength(0);
  });

  it("commits every attempt before execution and runs the committed rows", async () => {
    const stream = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    );
    // The commit happened before the stream (and so before any model call).
    const commits = actionCalls("testSuites:startQuickRunIterations");
    expect(commits).toHaveLength(1);
    const commitArgs = commits[0]![1] as Record<string, any>;
    expect(commitArgs).toMatchObject({
      testCaseId: "case-1",
      count: 2,
      environment: {
        environmentId: "env-1",
        expectedRevision: 3,
        expectedHostConfigId: "cfg-live",
        expectedServerIds: ["srv-1"],
      },
    });
    expect(commitArgs.testCaseSnapshot.query).toBe("Refund the last charge");
    expect(typeof commitArgs.idempotencyKey).toBe("string");

    await drain(stream);
    expect(streamTestCaseMock).toHaveBeenCalledOnce();
    const params = streamTestCaseMock.mock.calls[0]![0] as Record<string, any>;
    // The committed rows, model and frozen config — never the live ones.
    expect(params.committedIterationIds).toEqual(["iter-1", "iter-2"]);
    expect(params.test.model).toBe("openai/gpt-5");
    expect(params.test.provider).toBe("openai");
    expect(params.suiteHostConfig).toEqual(FROZEN_HOST_CONFIG);
    expect(params.evalHostConfigId).toBe(EXECUTION.hostConfigId);
    expect(params.suiteHostConfig.id).toBe("cfg-base");
    expect(params.selectedServers).toEqual(["srv-1"]);
    expect(params.projectEnvironmentId).toBe("env-1");
    // An empty committed skill set stays empty, and clears a harness's box.
    expect(params.pinnedSkillSource).toMatchObject({
      kind: "pins",
      pins: [],
      harnessSkills: [],
    });
    expect(params.environment.serverBindings).toEqual([
      { serverName: "billing", projectServerId: "srv-1" },
    ]);
  });

  it("answers with the committed row, never the case's latest iteration", async () => {
    const result = await runEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    );
    expect(runEvalSuiteMock).toHaveBeenCalledOnce();
    const params = runEvalSuiteMock.mock.calls[0]![0] as Record<string, any>;
    expect(params.committedQuickRunIterationIds).toEqual(["iter-1", "iter-2"]);
    expect(params.suiteHostConfig).toEqual(FROZEN_HOST_CONFIG);
    expect(params.evalHostConfigId).toBe(EXECUTION.hostConfigId);
    expect(params.config.tests[0].model).toBe("openai/gpt-5");
    expect((result.iteration as { _id: string })._id).toBe("iter-1");
    expect(
      queryMock.mock.calls.some(([reference]) =>
        (typeof reference === "string" ? reference : getFunctionName(reference)) ===
        "testSuites:listTestIterations",
      ),
    ).toBe(false);
  });

  it("reports a later execution failure across buffered repetitions", async () => {
    const originalQuery = queryMock.getMockImplementation()!;
    queryMock.mockImplementation(async (ref, args) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      if (name === "testSuites:getTestIteration" && (args as any)?.iterationId === "iter-2") {
        return { _id: "iter-2", status: "setup_failed", result: "failed" };
      }
      return originalQuery(ref, args);
    });

    const result = await runEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    );

    expect(queryMock.mock.calls.some(([reference, args]) =>
      (typeof reference === "string" ? reference : getFunctionName(reference)) ===
        "testSuites:getTestIteration" &&
      (args as any)?.iterationId === "iter-2",
    )).toBe(true);
    expect(result.success).toBe(false);
    expect(result.executionSummary).toEqual({
      total: 2,
      completed: 1,
      failed: 1,
      inProgress: 0,
      skipped: 0,
      unavailable: 0,
      iterations: [
        { iterationId: "iter-1", status: "completed", result: "passed" },
        { iterationId: "iter-2", status: "setup_failed", result: "failed" },
      ],
    });
  });

  it("includes later execution failures in the streamed completion", async () => {
    const originalQuery = queryMock.getMockImplementation()!;
    queryMock.mockImplementation(async (ref, args) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      if (name === "testSuites:getTestIteration" && (args as any)?.iterationId === "iter-2") {
        return { _id: "iter-2", status: "setup_failed", result: "failed" };
      }
      return originalQuery(ref, args);
    });

    const stream = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    );
    const text = await drain(stream);
    const complete = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.replace(/^data:\s*/, "")))
      .find((event) => event.type === "complete");

    expect(complete.executionSummary).toEqual({
      total: 2,
      completed: 1,
      failed: 1,
      inProgress: 0,
      skipped: 0,
      unavailable: 0,
      iterations: [
        { iterationId: "iter-1", status: "completed", result: "passed" },
        { iterationId: "iter-2", status: "setup_failed", result: "failed" },
      ],
    });
  });

  it("includes completed failed assertions in the streamed repetition summary", async () => {
    const originalQuery = queryMock.getMockImplementation()!;
    queryMock.mockImplementation(async (ref, args) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      if (name === "testSuites:getTestIteration" && (args as any)?.iterationId === "iter-2") {
        return { _id: "iter-2", status: "completed", result: "failed" };
      }
      return originalQuery(ref, args);
    });

    const stream = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    );
    const text = await drain(stream);
    const complete = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => JSON.parse(line.replace(/^data:\s*/, "")))
      .find((event) => event.type === "complete");

    expect(complete.executionSummary).toEqual({
      total: 2,
      completed: 2,
      failed: 0,
      inProgress: 0,
      skipped: 0,
      unavailable: 0,
      iterations: [
        { iterationId: "iter-1", status: "completed", result: "passed" },
        { iterationId: "iter-2", status: "completed", result: "failed" },
      ],
    });
  });

  it("grades a quick run at the quick-run mode, since no suite run froze one", async () => {
    await runEvalTestCaseWithManager(clientManager as never, baseRequest());
    const params = runEvalSuiteMock.mock.calls[0]![0] as Record<string, any>;
    expect(params.gradingMode).toBe(QUICK_RUN_GRADING_MODE);
  });

  it.each(["buffered", "streamed"])("never borrows a prior case result for a %s legacy Quick run without an iteration ID", async (kind) => {
    const request = baseRequest({
      environmentId: undefined,
      serverIds: ["srv-1"],
      model: "openai/gpt-5",
      provider: "openai",
    });
    // The shared fixture has a successful historical iteration for this case.
    runEvalSuiteMock.mockResolvedValue({ quickRunIterationOutcomes: [] });
    streamTestCaseMock.mockResolvedValue([]);
    if (kind === "buffered") {
      const result = await runEvalTestCaseWithManager(clientManager as never, request);
      expect(result).toMatchObject({ success: false, iteration: null });
    } else {
      const stream = await streamEvalTestCaseWithManager(clientManager as never, request);
      const events = await drain(stream);
      expect(events).toContain('"type":"error"');
      expect(events).not.toContain("someone-elses-iteration");
    }
    expect(queryMock.mock.calls.some(([reference]) =>
      convexFunctionName(reference) === "testSuites:listTestIterations",
    )).toBe(false);
    expect(mutationMock).not.toHaveBeenCalledWith("testSuites:updateTestCase", expect.anything());
  });

  it.each([
    { kind: "buffered", failed: true },
    { kind: "buffered", failed: false },
    { kind: "streamed", failed: true },
    { kind: "streamed", failed: false },
  ])("preserves an ID-less %s repetition without reporting it as a pass", async ({ kind, failed }) => {
    const request = baseRequest({ environmentId: undefined, serverIds: ["srv-1"], model: "openai/gpt-5", provider: "openai" });
    const outcomes = [
      { iterationId: "iter-1", evaluation: { passed: true } },
      { evaluation: { passed: !failed } },
    ];
    runEvalSuiteMock.mockResolvedValue({ quickRunIterationOutcomes: outcomes });
    streamTestCaseMock.mockResolvedValue(outcomes);
    const expectedSummary = {
      total: 2,
      completed: 1,
      failed: 0,
      inProgress: 0,
      skipped: 0,
      unavailable: 1,
      iterations: [
        { iterationId: "iter-1", status: "completed", result: "passed" },
        { status: "unavailable", result: "unavailable" },
      ],
    };

    if (kind === "buffered") {
      const response = await runEvalTestCaseWithManager(clientManager as never, request);
      expect(response).toMatchObject({
        executionSummary: expectedSummary,
        message: "Couldn't complete the quick run. Check the case history.",
      });
    } else {
      const stream = await streamEvalTestCaseWithManager(clientManager as never, request);
      const text = await drain(stream);
      const complete = text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => JSON.parse(line.replace(/^data:\s*/, "")))
        .find((event) => event.type === "complete");
      expect(complete.executionSummary).toEqual(expectedSummary);
    }
    expect(queryMock.mock.calls.some(([reference, args]) =>
      (typeof reference === "string" ? reference : getFunctionName(reference)) ===
        "testSuites:getTestIteration" &&
      (args as any)?.iterationId === "iter-1",
    )).toBe(true);
    expect(queryMock.mock.calls.some(([reference]) =>
      convexFunctionName(reference) === "testSuites:listTestIterations",
    )).toBe(false);
  });

  it.each([
    { status: "setup_failed", replayed: false, success: false },
    { status: "setup_failed", replayed: true, success: false },
    { status: "completed", replayed: false, success: true },
  ])("reports a saved $status iteration on replay=$replayed", async ({
    status, replayed, success,
  }) => {
    const iteration = { _id: "iter-1", status, result: "failed" };
    const query = queryMock.getMockImplementation()!;
    queryMock.mockImplementation((reference, ...args) =>
      convexFunctionName(reference) === "testSuites:getTestIteration"
        ? iteration
        : query(reference, ...args),
    );
    actionMock.mockImplementation(async (name) =>
      name === "testSuites:startQuickRunIterations" ? commitResponse({ replayed }) : null,
    );
    const response = await runEvalTestCaseWithManager(clientManager as never, baseRequest());
    expect(response).toMatchObject({ success, iteration });
    expect(response.message).toMatch(status === "completed" ? /failed verdict/ : /set up/);
    expect(runEvalSuiteMock).toHaveBeenCalledTimes(replayed ? 0 : 1);
  });

  it("grades a streamed quick run at the quick-run mode too", async () => {
    const stream = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    );
    await drain(stream);
    const params = streamTestCaseMock.mock.calls[0]![0] as Record<string, any>;
    expect(params.gradingMode).toBe(QUICK_RUN_GRADING_MODE);
  });

  it("refuses a client configuration override before touching the backend", async () => {
    await expect(
      streamEvalTestCaseWithManager(
        clientManager as never,
        baseRequest({ hostConfigOverride: { hostStyle: "chatgpt" } }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(queryMock).not.toHaveBeenCalled();
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("refuses a model that differs from the environment's", async () => {
    await expect(
      streamEvalTestCaseWithManager(
        clientManager as never,
        baseRequest({ model: "anthropic/claude-sonnet-4" }),
      ),
    ).rejects.toMatchObject({
      status: 400,
      details: { field: "model" },
    });
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("accepts a redundant matching model without forwarding it", async () => {
    const stream = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest({ model: "openai/gpt-5", provider: "whatever" }),
    );
    await drain(stream);
    const params = streamTestCaseMock.mock.calls[0]![0] as Record<string, any>;
    expect(params.test.provider).toBe("openai");
  });

  it("refuses an environment that pins a sandbox image before any row", async () => {
    queryMock.mockImplementation(async (name: string) =>
      name === "projectEnvironments:resolveEnvironmentForLaunch"
        ? { ...RESOLVED, computerEnvironmentId: "image-1" }
        : null,
    );
    await expect(
      streamEvalTestCaseWithManager(clientManager as never, baseRequest()),
    ).rejects.toMatchObject({
      status: 409,
      details: { code: "ENV_QUICK_RUN_UNSUPPORTED" },
    });
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("refuses an environment with no model as that, not as deploy skew", async () => {
    const { effectiveModelId: _omitted, ...withoutModel } = RESOLVED;
    queryMock.mockImplementation(async (name: string) =>
      name === "projectEnvironments:resolveEnvironmentForLaunch"
        ? { ...withoutModel, modelSource: "none" }
        : null,
    );
    const failure = await runEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    ).catch((error) => error);
    expect(failure).toBeInstanceOf(WebRouteError);
    expect(failure).toMatchObject({
      status: 409,
      message:
        'Environment "Prod" has no model. Pick a model for this run or set one on the client.',
      details: { code: "ENV_MODEL_REQUIRED" },
    });
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("keeps the deploy-skew refusal for a backend without the model fields", async () => {
    const {
      effectiveModelId: _model,
      modelSource: _source,
      ...predatesModelFields
    } = RESOLVED;
    queryMock.mockImplementation(async (name: string) =>
      name === "projectEnvironments:resolveEnvironmentForLaunch"
        ? predatesModelFields
        : null,
    );
    await expect(
      runEvalTestCaseWithManager(clientManager as never, baseRequest()),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/cannot run environment quick runs yet/),
    });
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("a refused commit executes nothing", async () => {
    actionMock.mockImplementation(async (name: string) => {
      if (name === "testSuites:startQuickRunIterations") {
        const error = new Error("drift") as Error & { data?: unknown };
        error.data = { code: "ENV_HOST_DRIFT", message: "drifted" };
        throw error;
      }
      return null;
    });
    const failure = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    ).catch((error) => error);
    expect(failure).toBeInstanceOf(WebRouteError);
    expect(failure.status).toBe(409);
    expect(streamTestCaseMock).not.toHaveBeenCalled();
    expect(actionCalls("testSuites:updateTestIteration")).toHaveLength(0);
  });

  it("refuses a disconnected server before committing any attempt", async () => {
    clientManager.listTools.mockRejectedValueOnce(
      new Error('MCP server "srv-1" is not connected.'),
    );
    clientManager.getConnectionStatus.mockReturnValueOnce("disconnected");
    const failure = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest(),
    ).catch((error) => error);
    expect(failure).toBeInstanceOf(WebRouteError);
    expect(failure.status).toBe(409);
    expect(failure.message).toBe(
      'Could not start eval because "billing" is not connected. Reconnect the server and try again.',
    );
    expect(actionCalls("testSuites:startQuickRunIterations")).toHaveLength(0);
    expect(streamTestCaseMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalledWith(
      "testSuites:findQuickRunByIdempotencyKey",
      expect.anything(),
    );
  });

  describe("a keyed retry against a disconnected server", () => {
    const fallingRequest = () => {
      clientManager.listTools.mockRejectedValueOnce(
        new Error('MCP server "srv-1" is not connected.'),
      );
      clientManager.getConnectionStatus.mockReturnValueOnce("disconnected");
      return streamEvalTestCaseWithManager(
        clientManager as never,
        baseRequest({ idempotencyKey: "click-123456" }),
      );
    };
    const answerLookup = (answer: (args: unknown) => Promise<unknown>) => {
      const fallback = queryMock.getMockImplementation()!;
      queryMock.mockImplementation(async (name: string, args: unknown) =>
        name === "testSuites:findQuickRunByIdempotencyKey"
          ? answer(args)
          : fallback(name, args),
      );
    };

    it("replays the committed attempts instead of refusing", async () => {
      answerLookup(async () => ({ iterationIdGroups: [["iter-1", "iter-2"]] }));
      actionMock.mockImplementation(async (name: string) =>
        name === "testSuites:startQuickRunIterations"
          ? commitResponse({ replayed: true })
          : null,
      );

      const text = await drain(await fallingRequest());

      expect(queryMock).toHaveBeenCalledWith(
        "testSuites:findQuickRunByIdempotencyKey",
        { idempotencyKey: "click-123456" },
      );
      expect(actionCalls("testSuites:startQuickRunIterations")).toHaveLength(1);
      expect(streamTestCaseMock).not.toHaveBeenCalled();
      expect(text).toContain('"iterationId":"iter-1"');
    });

    it("streams the aggregate replay when the primary row is missing", async () => {
      const fallback = queryMock.getMockImplementation()!;
      queryMock.mockImplementation(async (reference, args: any) => {
        const name = typeof reference === "string" ? reference : getFunctionName(reference);
        if (name === "testSuites:getTestIteration") {
          return args.iterationId === "iter-1"
            ? null
            : { _id: "iter-2", status: "completed", result: "failed" };
        }
        if (name === "testSuites:findQuickRunByIdempotencyKey") {
          return { iterationIdGroups: [["iter-1", "iter-2"]] };
        }
        return fallback(name, args);
      });
      actionMock.mockImplementation(async (name: string) =>
        name === "testSuites:startQuickRunIterations"
          ? commitResponse({ replayed: true, iterationIds: ["iter-1", "iter-2"] })
          : null,
      );

      const text = await drain(await fallingRequest());

      expect(streamTestCaseMock).not.toHaveBeenCalled();
      expect(text).toContain('"type":"complete"');
      expect(text).toContain('"iteration":null');
      expect(text).toContain('"iterationId":"iter-2"');
      expect(text).not.toContain('"type":"error"');
    });

    it("finalizes a fresh commit and keeps the refusal", async () => {
      // The lookup saw the key, but its request row expired before the
      // commit, so the commit reserved new attempts instead of replaying.
      answerLookup(async () => ({ iterationIdGroups: [["iter-0"]] }));

      await expect(fallingRequest()).rejects.toMatchObject({
        status: 409,
        code: "SERVER_UNREACHABLE",
      });
      const failed = actionCalls("testSuites:updateTestIteration").map(
        (call) => call[1] as { iterationId: string; status: string },
      );
      expect(failed.map((row) => row.iterationId).sort()).toEqual([
        "iter-1",
        "iter-2",
      ]);
      expect(failed.every((row) => row.status === "setup_failed")).toBe(true);
      expect(streamTestCaseMock).not.toHaveBeenCalled();
    });

    it("still refuses when nothing was committed under the key", async () => {
      answerLookup(async () => null);

      await expect(fallingRequest()).rejects.toMatchObject({ status: 409 });
      expect(actionCalls("testSuites:startQuickRunIterations")).toHaveLength(0);
    });

    it("still refuses when the backend has no lookup", async () => {
      answerLookup(async () => {
        throw new Error(
          "Could not find public function for 'testSuites:findQuickRunByIdempotencyKey'",
        );
      });

      await expect(fallingRequest()).rejects.toMatchObject({ status: 409 });
      expect(actionCalls("testSuites:startQuickRunIterations")).toHaveLength(0);
    });
  });

  it("fails closed when the backend commits no environment", async () => {
    actionMock.mockImplementation(async (name: string) =>
      name === "testSuites:startQuickRunIterations"
        ? { iterationIds: ["iter-1", "iter-2"] }
        : null,
    );
    await expect(
      streamEvalTestCaseWithManager(clientManager as never, baseRequest()),
    ).rejects.toMatchObject({ status: 502 });
    expect(streamTestCaseMock).not.toHaveBeenCalled();
  });

  it("a setup failure after the commit finalizes every committed row", async () => {
    queryMock.mockImplementation(async (name: string) => {
      if (name === "projectEnvironments:resolveEnvironmentForLaunch") {
        return RESOLVED;
      }
      if (name === "testSuites:getTestCase") {
        return {
          _id: "case-1",
          title: "Refund",
          query: "Refund",
          evalTestSuiteId: "suite-1",
        };
      }
      if (name === "hosts:getHost") return { config: { hostStyle: "claude" } };
      if (name === "testSuites:getQuickRunPinnedSkills") {
        return { pinnedSkills: [] };
      }
      if (name === "testSuites:resolveQuickRunPluginServersForExecution") {
        return {
          servers: [],
          unavailable: [
            {
              pluginVersionId: "pv-1",
              reason: "plugin_disabled",
              pluginName: "acme",
            },
          ],
          droppedSnapshotServerIds: [],
        };
      }
      return null;
    });
    await expect(
      streamEvalTestCaseWithManager(clientManager as never, baseRequest()),
    ).rejects.toThrow(/acme/);
    const failed = actionCalls("testSuites:updateTestIteration").map(
      (call) => call[1] as { iterationId: string; status: string },
    );
    expect(failed.map((row) => row.iterationId).sort()).toEqual([
      "iter-1",
      "iter-2",
    ]);
    expect(failed.every((row) => row.status === "setup_failed")).toBe(true);
    expect(streamTestCaseMock).not.toHaveBeenCalled();
  });

  it("a buffered run whose setup fails finalizes every committed row", async () => {
    runEvalSuiteMock.mockRejectedValue(
      new Error("server srv-1 failed to connect"),
    );
    await expect(
      runEvalTestCaseWithManager(clientManager as never, baseRequest()),
    ).rejects.toThrow(/srv-1 failed to connect/);
    const failed = actionCalls("testSuites:updateTestIteration").map(
      (call) => call[1] as { iterationId: string; status: string },
    );
    expect(failed.map((row) => row.iterationId).sort()).toEqual([
      "iter-1",
      "iter-2",
    ]);
    expect(failed.every((row) => row.status === "setup_failed")).toBe(true);
  });

  it.each(["completed", "running", "setup_failed"])("a replayed %s iteration reports its saved state without executing again", async (status) => {
    const query = queryMock.getMockImplementation()!;
    queryMock.mockImplementation((reference, ...args) =>
      (typeof reference === "string" ? reference : getFunctionName(reference)) === "testSuites:getTestIteration"
        ? { _id: "iter-1", status }
        : query(reference, ...args),
    );
    actionMock.mockImplementation(async (name: string) =>
      name === "testSuites:startQuickRunIterations"
        ? commitResponse({ replayed: true })
        : null,
    );
    const stream = await streamEvalTestCaseWithManager(
      clientManager as never,
      baseRequest({ idempotencyKey: "click-123456" }),
    );
    const text = await drain(stream);
    expect(streamTestCaseMock).not.toHaveBeenCalled();
    expect(text).toContain('"type":"complete"');
    expect(text).toContain('"iterationId":"iter-1"');
    expect(text).toContain(`"status":"${status}"`);
    expect(
      (
        actionCalls("testSuites:startQuickRunIterations")[0]![1] as {
          idempotencyKey: string;
        }
      ).idempotencyKey,
    ).toBe("click-123456");
  });

  it("a legacy request still needs a model and servers", async () => {
    await expect(
      streamEvalTestCaseWithManager(
        clientManager as never,
        {
          testCaseId: "case-1",
          convexAuthToken: "token",
          serverIds: ["srv-1"],
        } as never,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("binds saved project server names when a legacy case runs by server ID", async () => {
    const prepared = await prepareSingleCaseExecution(clientManager as never, baseRequest({
      environmentId: undefined,
      serverIds: ["srv-1"],
      model: "openai/gpt-5",
      provider: "openai",
    }));
    expect(prepared.runtimeEnvironment).toEqual({
      servers: ["srv-1"],
      serverBindings: [{ serverName: "billing", projectServerId: "srv-1" }],
    });
  });
});
