// A local run through the runner: an agent step and a case's typed secret read
// the project's secrets from the run's environment, and an agent step's failed
// model call is the iteration's error, as on a hosted run.
import { LOCAL_EVAL_MODEL } from "../../../test/support/local-eval-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateTextMock = vi.hoisted(() => vi.fn());
const fetchRuntimeSecretsMock = vi.hoisted(() => vi.fn());

vi.mock("ai", async () => ({
  ...(await vi.importActual<typeof import("ai")>("ai")),
  generateText: generateTextMock,
  streamText: vi.fn(),
}));
vi.mock("../../../utils/chat-helpers", async () => ({
  ...(await vi.importActual<typeof import("../../../utils/chat-helpers")>("../../../utils/chat-helpers")),
  createLlmModel: vi.fn(() => ({ id: "mock-model" })),
}));
vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: vi.fn(async () => ({
    allTools: {},
    enhancedSystemPrompt: "",
    resolvedTemperature: undefined,
    scrubMessages: (messages: unknown[]) => messages,
    progressivePlan: { enabled: false },
    discoveryState: { loadedToolIds: new Set<string>(), catalogVersion: 0 },
  })),
}));
vi.mock("../../../utils/harness/runtime-secrets", async () => ({
  ...(await vi.importActual<typeof import("../../../utils/harness/runtime-secrets")>("../../../utils/harness/runtime-secrets")),
  fetchRuntimeSecrets: fetchRuntimeSecretsMock,
}));
// Headless Chromium is not faithful in a unit test; the app is a fake.
vi.mock("../../browser-session-context", () => ({
  createBrowserSessionContext: vi.fn(async () => ({
    computerUseSupported: false,
    computerUseVersion: null,
    computerWidgetTools: {},
    viewTools: {},
    viewToolCalls: [],
    viewContext: [],
    setWidgetToolCallPolicy: () => {},
    widgetRenderObservations: [],
    browserInteractionSteps: [],
    scriptedCheckFailures: [],
    mountedWidgetToolName: null,
    drainFollowUps: () => [],
    setActivePromptIndex: () => {},
    setActiveAuthoredStepId: () => {},
    setActiveWidgetChecks: () => {},
    flushActiveWidgetChecks: () => {},
    noteToolCallInput: () => {},
    handleEngineToolResult: async () => {},
    handleDirectToolResultChunk: async () => {},
    renderPinnedToolResult: async () => {},
    replayInteractStep: async () => ({ ok: true }),
    evaluateWidgetAssertion: async () => ({ ok: true }),
    setKeepWidgetsMountedForSteps: () => {},
    listAppControls: async () => [{ toolCallId: "tc-1", role: "textbox", name: "PIN" }],
    readAppText: async () => "",
    clickPersonaAppControl: async () => ({ ok: true }),
    typeInAppControl: async () => ({ ok: true }),
    protectSecrets: () => {},
    scrubSecrets: (text: string) => text,
    runAppToolCallsIn: () => {},
    drainNewArtifacts: () => ({ observations: [], steps: [] }),
    dismissCarriedWidget: async () => {},
    collectVideo: async () => null,
    dispose: async () => {},
  })),
}));

import { runEvalSuiteWithAiSdk } from "../../evals-runner";
import { createInputAnswerResolver, registerInputAnswerResolver } from "../input-answers";

const PIN = "pin-7d2f9c41";

describe("a local run's project secrets and agent step errors", () => {
  const convexClient = { mutation: vi.fn(), query: vi.fn(), action: vi.fn() };
  const mcpClientManager = {
    getToolsForAiSdk: vi.fn(async () => ({})),
    listTools: vi.fn(async () => ({ tools: [] })),
    getConnectionStatus: vi.fn(() => "connected"),
    listServers: vi.fn(() => ["srv-1"]),
    getAllToolsMetadata: vi.fn(() => ({})),
    getCapturedToolDeclarations: vi.fn(() => ({ capture: "complete", tools: [] })),
    executeTool: vi.fn(async () => ({ content: [] })),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    convexClient.mutation.mockResolvedValue({ iterationId: "iter-1" });
    convexClient.query.mockResolvedValue({ status: "running" });
    convexClient.action.mockImplementation(async (name: string) =>
      name === "testSuites:startQuickRunIteration" ? { iterationId: "iter-1" } : undefined,
    );
    fetchRuntimeSecretsMock.mockResolvedValue({ ok: true, secrets: [{ name: "PIN", value: PIN }] });
    // As a quick run connects an agent case: with a resolver, so the agent can be asked.
    registerInputAnswerResolver(mcpClientManager as never, createInputAnswerResolver({ answers: [] }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CONVEX_HTTP_URL;
  });

  function run(steps: unknown[]) {
    return runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Sign in",
            query: "",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            steps,
            testCaseId: "case-1",
            projectId: "proj-1",
          },
        ],
        environment: { servers: ["Flights"], serverBindings: [{ serverName: "Flights", projectServerId: "srv-1" }] },
      },
      projectEnvironmentId: "env-1",
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    } as any);
  }

  function finalized() {
    const call = convexClient.action.mock.calls.find(
      ([name, args]) => name === "testSuites:updateTestIteration" && args.status,
    );
    return call?.[1] as Record<string, any>;
  }

  it("reads the secret a model-free case types from the run's environment", async () => {
    await run([
      { id: "t1", kind: "interact", toolName: "sign_in", action: { kind: "type", target: { role: { role: "textbox", name: "PIN" } }, text: "{{secret:PIN}}" } },
    ]);
    expect(fetchRuntimeSecretsMock).toHaveBeenCalledWith("token", { projectId: "proj-1", environmentId: "env-1" });
    expect(finalized()?.error).toBeUndefined();
  });

  it("reads the secret an agent step types from the run's environment", async () => {
    generateTextMock.mockResolvedValue({ text: '{"action":"finish","summary":"Signed in"}', totalUsage: {} });
    await run([{ id: "g1", kind: "agent", instruction: "Sign in with {{secret:PIN}}" }]);
    expect(fetchRuntimeSecretsMock).toHaveBeenCalledWith("token", { projectId: "proj-1", environmentId: "env-1" });
    expect(generateTextMock).toHaveBeenCalled();
    expect(finalized()?.error).toBeUndefined();
  });

  it("reads an agent step's provider outage as infrastructure, as it reads a prompt turn's", async () => {
    const { APICallError } = await vi.importActual<typeof import("ai")>("ai");
    generateTextMock.mockRejectedValue(new APICallError({
      message: "Service Unavailable", url: "https://api.openai.com/v1/responses", requestBodyValues: {}, statusCode: 503,
    }));
    await run([{ id: "g1", kind: "agent", instruction: "Pick the cheapest flight" }]);
    expect(finalized()).toMatchObject({ status: "failed", infraError: expect.objectContaining({ httpStatus: 503 }) });
  });

  it("keeps an agent step's failed model call as the iteration's error", async () => {
    generateTextMock.mockRejectedValue(new Error("The provider is down."));
    await run([{ id: "g1", kind: "agent", instruction: "Pick the cheapest flight" }]);
    expect(finalized()).toMatchObject({
      error: "The agent step's model call failed: The provider is down.",
    });
  });
});
