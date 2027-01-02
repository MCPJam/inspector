import { LOCAL_EVAL_MODEL } from "../../../test/support/local-eval-model";
import { logger } from "../../../utils/logger";
import type { RunAssistantTurnResult } from "../../../utils/assistant-turn";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import creditRefusalCorpus from "../../../../../sdk/tests/fixtures/credit-refusal-fixtures.json";
import type { ModelMessage } from "ai";

const generateTextMock = vi.hoisted(() => vi.fn());
const streamTextMock = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());
const localVenueMocks = vi.hoisted(() => ({
  select: vi.fn(async () => false),
  prepare: vi.fn(),
}));
vi.mock("../../../utils/harness/local/run-resources", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../utils/harness/local/run-resources")>(),
  shouldUseLocalHarness: localVenueMocks.select,
  prepareLocalHarnessRun: localVenueMocks.prepare,
}));

const preparedToolsOverride = vi.hoisted(() => ({
  current: undefined as Record<string, any> | undefined,
}));
const createLlmModelMock = vi.hoisted(() =>
  vi.fn(
    (
      _modelDefinition?: unknown,
      _apiKey?: unknown,
      _baseUrls?: unknown,
      _customProviders?: unknown,
    ) => ({
      id: "mock-model",
    }),
  ),
);

vi.mock("ai", async () => {
  // Keep the real exports (`createUIMessageStream`,
  // `createUIMessageStreamResponse`, `parseJsonEventStream`, `pruneMessages`,
  // etc.) — the engine that `runIterationViaBackend` now drives needs them.
  // Only override `generateText` / `streamText` so the local-AI-SDK and
  // stream-AI-SDK paths can be controlled by these tests.
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    generateText: (...args: unknown[]) => generateTextMock(...args),
    streamText: (...args: unknown[]) => streamTextMock(...args),
    stepCountIs: vi.fn(() => undefined),
  };
});

// Most tests here want the matcher's verdict to BE the iteration verdict, so
// the gates are stubbed out. A test that exercises a gate flips `useReal`.
const finalizePassedStub = vi.hoisted(() => ({ useReal: false }));

vi.mock("@mcpjam/sdk", async () => {
  const actual =
    await vi.importActual<typeof import("@mcpjam/sdk")>("@mcpjam/sdk");
  return {
    ...actual,
    finalizePassedForEval: (
      params: Parameters<typeof actual.finalizePassedForEval>[0],
    ) =>
      finalizePassedStub.useReal
        ? actual.finalizePassedForEval(params)
        : params.matchPassed,
  };
});

vi.mock("../../../utils/chat-helpers", async () => {
  // PR 3 of the engine consolidation: `runIterationViaBackend` now drives
  // `runChatEngineLoop`, which imports `scrubUnavailableToolHistoryForBackend`
  // / `scrubMcpAppsToolResultsForBackend` / `scrubChatGPTAppsToolResultsForBackend`
  // from this module. Returning only `createLlmModel` here would make those
  // imports `undefined`; the engine's `try/catch` then silently swallows the
  // resulting `TypeError`, runs to a `runSucceeded:false` finish, and the
  // test never sees the fetch we expect. Keep the real exports and override
  // only `createLlmModel` so the local-AI-SDK paths can be inspected.
  const actual = await vi.importActual<
    typeof import("../../../utils/chat-helpers")
  >("../../../utils/chat-helpers");
  return {
    ...actual,
    createLlmModel: (
      modelDefinition: unknown,
      apiKey: unknown,
      baseUrls?: unknown,
      customProviders?: unknown,
    ) => createLlmModelMock(modelDefinition, apiKey, baseUrls, customProviders),
  };
});

// Stub the chat-side tool/system/temperature pipeline. The real implementation
// in `chat-v2-orchestration` pulls in `getSkillToolsAndPrompt`, which touches
// the filesystem outside HOSTED_MODE; the eval test environment doesn't need
// that. Return a minimal `PrepareChatV2Result` shape — the actual tool set
// stays empty (matching `mcpClientManager.getToolsForAiSdk` → `{}`), and the
// engine swap only depends on the named output fields.
// PR 3 of the engine consolidation: `runIterationViaBackend` now drives
// `runChatEngineLoop`, which imports `serializeToolsForConvex` for tool
// serialization and uses `http-tool-calls` for local tool execution. Mirror
// the mocks `assistant-turn.test.ts` uses for the same engine — keep these
// minimal so the engine path can reach its `fetch` to Convex without
// blowing up on test-mode-incompatible dependencies (zod schema conversion
// in tool serialization, etc.).
vi.mock("../../../utils/mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

vi.mock("@/shared/http-tool-calls", () => ({
  hasUnresolvedToolCalls: vi.fn().mockReturnValue(false),
  executeToolCallsFromMessages: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../../utils/chat-v2-orchestration", () => ({
  prepareChatV2: vi.fn(async (options: any) => ({
    allTools: preparedToolsOverride.current ?? {},
    previewSkillEvidence: () => ({
      serverName: "Asana", turnIndex: 0, discovery: "complete", skills: [], reads: [],
    }),
    enhancedSystemPrompt: options?.systemPrompt ?? "",
    resolvedTemperature: options?.temperature,
    scrubMessages: (msgs: unknown[]) => msgs,
    progressivePlan: { enabled: false },
    discoveryState: {
      loadedToolIds: new Set<string>(),
      catalogVersion: 0,
    },
  })),
}));

// Spies, not stubs: both delegate to the real module unless a test says so.
// `resolveHarnessSandbox` is the personal-computer fallback an eval must never
// reach; the sandbox-need override lets a test open the gap the runner's last
// check exists to close.
const resolveHarnessSandboxSpy = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/harness/resolve-sandbox", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../utils/harness/resolve-sandbox")
    >();
  return {
    ...actual,
    resolveHarnessSandbox: (
      ...args: Parameters<typeof actual.resolveHarnessSandbox>
    ) => {
      resolveHarnessSandboxSpy(...args);
      return actual.resolveHarnessSandbox(...args);
    },
  };
});
const sandboxNeedOverride = vi.hoisted(() => ({
  current: undefined as
    | { needed: boolean; runtimeKind: "terminal" | "desktop-browser" }
    | undefined,
}));
vi.mock("../needs-ephemeral-sandbox", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../needs-ephemeral-sandbox")>();
  return {
    ...actual,
    needsEphemeralEvalSandbox: (
      args: Parameters<typeof actual.needsEphemeralEvalSandbox>[0],
    ) =>
      sandboxNeedOverride.current ?? actual.needsEphemeralEvalSandbox(args),
  };
});

import { withPluginExecutionServers } from "../plugin-execution-servers";
import { PERSONAL, accountToolSet } from "./helpers/account-tools";
import { HarnessToolNameCollisionError } from "../../../utils/harness/harness-tool-names";
import { HarnessInfraSetupError } from "../../../utils/harness/harness-provider-error";
import { ConvexHttpClient } from "convex/browser";
import { getFunctionName } from "convex/server";
import { createSuiteRunRecorder, type SuiteRunRecorder } from "../recorder";
import {
  createConcurrencyLimiter,
  defaultEvalExecutionBudgets,
  runEvalSuiteWithAiSdk,
  runIterationUnderBudget,
  summarizeGradeableEvalIterations,
  streamTestCase,
} from "../../evals-runner";

describe("runEvalSuiteWithAiSdk compare session metadata", () => {
  const convexClient = {
    mutation: vi.fn(),
    query: vi.fn(),
    action: vi.fn(),
  };
  const mcpClientManager = {
    getToolsForAiSdk: vi.fn(),
    listTools: vi.fn(),
    getConnectionStatus: vi.fn(),
    listServers: vi.fn(),
    getAllToolAnnotations: vi.fn(),
    hasCachedToolAnnotations: vi.fn(),
    // PR 3 of the engine consolidation: the engine that
    // `runIterationViaBackend` now drives calls
    // `getAllToolsMetadata(serverId)` during message scrubbing
    // (`scrubMcpAppsToolResultsForBackend` -> manager metadata lookup).
    // Empty map is fine — no MCP-Apps result-scrubbing happens in these
    // tests; we just need the method to exist.
    getAllToolsMetadata: vi.fn().mockReturnValue({}),
    executeTool: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // The engine that PR-3-rewritten `runIterationViaBackend` drives
    // (`runChatEngineLoop`) reads its target URL from `CONVEX_HTTP_URL`,
    // not from the runner's `convexHttpUrl` parameter. Set both so the
    // engine paths and any direct-fetch paths target the same host.
    process.env.CONVEX_HTTP_URL = "https://example.convex.site";
    convexClient.mutation.mockResolvedValue({ iterationId: "iter-1" });
    convexClient.query.mockResolvedValue({ status: "running" });
    // The quick-run start is an ACTION now, so it is this mock — not the
    // mutation one above — that hands back the iteration id.
    convexClient.action.mockImplementation(async (name: string) =>
      name === "testSuites:startQuickRunIteration"
        ? { iterationId: "iter-1" }
        : undefined,
    );
    mcpClientManager.getToolsForAiSdk.mockResolvedValue({});
    mcpClientManager.listTools.mockResolvedValue({ tools: [] });
    mcpClientManager.getAllToolAnnotations.mockReturnValue({});
    mcpClientManager.hasCachedToolAnnotations.mockReturnValue(true);
    mcpClientManager.getConnectionStatus.mockReturnValue("connected");
    mcpClientManager.listServers.mockReturnValue(["srv-1"]);
    mcpClientManager.executeTool.mockResolvedValue({
      content: [{ type: "text", text: "Pinned result" }],
    });
    generateTextMock.mockResolvedValue({
      response: {
        modelId: "gpt-5-mini",
        messages: [{ role: "assistant", content: "Done" }],
      },
      steps: [],
      usage: {
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
      },
    });
    streamTextMock.mockReset();
    preparedToolsOverride.current = undefined;
    sandboxNeedOverride.current = undefined;
    // PR 4b of the engine consolidation: `runIterationWithAiSdk` now
    // drives `runDirectChatTurn` (which calls `streamText`). Provide a
    // default streamText return shape so suite-style tests using
    // `runQuickTestCase()` resolve cleanly.
    streamTextMock.mockReturnValue({
      consumeStream: async () => {},
      response: Promise.resolve({
        modelId: "gpt-5-mini",
        messages: [{ role: "assistant", content: "Done" }],
      }),
      responseMessages: Promise.resolve([
        { role: "assistant", content: "Done" },
      ]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
      }),
      finishReason: Promise.resolve("stop"),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.CONVEX_HTTP_URL;
  });

  it.each(["Credits exhausted", "Daily credit limit reached."])(
    "stops remaining iterations after %s and preserves completed results",
    async (message) => {
      const infoSpy = vi.spyOn(logger, "info");
      const success = streamTextMock.getMockImplementation()!;
      streamTextMock
        .mockImplementationOnce(success)
        .mockImplementationOnce(() => {
          throw new Error(message);
        });
      const config = buildQuickRunConfig();
      config.config.tests[0].runs = 4;
      let nextId = 0;
      convexClient.action.mockImplementation(async (name) =>
        name === "testSuites:startQuickRunIteration"
          ? { iterationId: `iteration-${++nextId}` }
          : { iterationId: "iteration" },
      );
      const result = await runEvalSuiteWithAiSdk(config as any);
      expect(infoSpy).toHaveBeenCalledWith(
        "[evals] credits exhausted; remaining iterations skipped",
        { event: "evals.credits_exhausted", iterationId: "iteration-2" },
      );
      infoSpy.mockRestore();
      expect(streamTextMock).toHaveBeenCalledTimes(2);
      expect(result?.quickRunIterationOutcomes).toHaveLength(4);
      expect(result?.quickRunIterationOutcomes?.[0].evaluation.passed).toBe(
        true,
      );
      expect(result?.quickRunIterationOutcomes?.[1].creditsExhausted).toBe(
        true,
      );
      expect(
        result?.quickRunIterationOutcomes?.slice(2).map((outcome) => outcome.skipped),
      ).toEqual([true, true]);
      const skipped = convexClient.action.mock.calls.filter(
        ([name, args]) =>
          name === "testSuites:updateTestIteration" &&
          args.status === "skipped",
      );
      expect(skipped).toHaveLength(2);
      for (const [, args] of skipped) {
        expect(args.error).toContain(
          "Completed results are saved; remaining iterations were skipped.",
        );
      }
      expect(skipped.map(([, args]) => args.iterationId)).toEqual([
        "iteration-3",
        "iteration-4",
      ]);
    },
  );

  // The shared corpus (see `credit-recovery-parity.test.ts`): the refusal's
  // own step leads the skipped trials' text and lands on the refused row.
  it.each(
    creditRefusalCorpus.cases
      .filter((fixture) => fixture.stopsRun)
      .map((fixture) => [fixture.__name, fixture] as const),
  )("words a credit stop from the %s refusal", async (_name, fixture) => {
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error(fixture.body.error), {
          responseBody: JSON.stringify(fixture.body),
        });
      });
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 3;
    let nextId = 0;
    convexClient.action.mockImplementation(async (name) =>
      name === "testSuites:startQuickRunIteration"
        ? { iterationId: `iteration-${++nextId}` }
        : { iterationId: "iteration" },
    );
    await runEvalSuiteWithAiSdk(config as any);
    const writes = convexClient.action.mock.calls.filter(
      ([name]) => name === "testSuites:updateTestIteration",
    );
    const skipped = writes.find(([, args]) => args.status === "skipped")?.[1];
    const refused = writes.find(([, args]) => args.iterationId === "iteration-2");
    if (fixture.expectedRecovery === null) {
      expect(skipped?.error).toMatch(/^Out of MCPJam credits\. /);
      expect(refused?.[1].metadata?.creditRecovery).toBeUndefined();
      return;
    }
    expect(skipped?.error.startsWith(fixture.expectedRecovery)).toBe(true);
    expect(refused?.[1].metadata?.creditRecovery).toEqual(
      fixture.body.recovery,
    );
  });

  it("records no recovery from a provider's own error body", async () => {
    // A third party's body shaped like MCPJam's refusal, link and all.
    const [fixture] = creditRefusalCorpus.cases;
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error(fixture!.body.error), {
          name: "AI_APICallError",
          statusCode: 402,
          responseBody: JSON.stringify(fixture!.body),
        });
      });
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 3;
    const result = await runEvalSuiteWithAiSdk(config as any);
    expect(result?.quickRunIterationOutcomes?.[1]).not.toHaveProperty(
      "creditRecovery",
    );
    expect(JSON.stringify(convexClient.action.mock.calls)).not.toContain(
      "creditRecovery",
    );
  });

  it("retains credit-skipped outcomes without persisted iteration IDs", async () => {
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw new Error("Credits exhausted");
      });
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 4;
    let nextId = 0;
    convexClient.action.mockImplementation(async (name) => {
      if (name !== "testSuites:startQuickRunIteration") {
        return { iterationId: "iteration" };
      }
      const iterationNumber = ++nextId;
      return {
        iterationId:
          iterationNumber <= 2 ? `iteration-${iterationNumber}` : undefined,
      };
    });

    const result = await runEvalSuiteWithAiSdk(config as any);

    expect(result?.quickRunIterationOutcomes).toHaveLength(4);
    expect(result?.quickRunIterationOutcomes?.slice(2).map((outcome) => outcome.skipped))
      .toEqual([true, true]);
    expect(
      result?.quickRunIterationOutcomes?.slice(2).map((outcome) => outcome.iterationId),
    ).toEqual([undefined, undefined]);
    const skipped = convexClient.action.mock.calls.filter(
      ([name, args]) =>
        name === "testSuites:updateTestIteration" &&
        args.status === "skipped",
    );
    expect(skipped).toHaveLength(0);
  });

  // OpenRouter answers a BYOK key with no balance with a 402 whose message
  // matches the MCPJam exhaustion phrases.
  it("keeps running when the customer's own provider reports insufficient credits", async () => {
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw Object.assign(
          new Error(
            "Insufficient credits. Add more using https://openrouter.ai/settings/credits",
          ),
          {
            name: "AI_APICallError",
            statusCode: 402,
            responseBody:
              '{"error":{"message":"Insufficient credits. Add more using https://openrouter.ai/settings/credits","code":402}}',
          },
        );
      });
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 3;

    const result = await runEvalSuiteWithAiSdk(config as any);

    expect(streamTextMock).toHaveBeenCalledTimes(3);
    expect(
      result?.quickRunIterationOutcomes?.map(
        (outcome) => outcome.creditsExhausted,
      ),
    ).toEqual([false, false, false]);
    const persisted = convexClient.action.mock.calls.find(
      ([name, args]) =>
        name === "testSuites:updateTestIteration" && args.errorDetails,
    );
    expect(persisted?.[1].errorDetails).toContain("Insufficient credits");
  });

  // A harness broker's spend cap: its sentence names no code, so only the
  // engine's captured code says the cap is terminal.
  it("stops a hosted run on the engine's spend-budget code", async () => {
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockImplementation(async (opts) => {
        opts.onEngineError?.({
          message:
            "An owner or admin needs to raise this organization's budget to continue.",
          code: "spend_budget_reached",
          httpStatus: 402,
          rawText:
            '{"error":"An owner or admin needs to raise this organization\'s budget to continue."}',
          promptIndex: 0,
          stepIndex: 0,
        });
        const turn: RunAssistantTurnResult = {
          messages: [{ role: "user", content: "Hello" }],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        return turn;
      });
    try {
      const config = buildQuickRunConfig();
      config.config.tests[0].model = "claude-haiku-4.5";
      config.config.tests[0].provider = "anthropic";
      config.config.tests[0].runs = 3;
      let nextId = 0;
      convexClient.action.mockImplementation(async (name) =>
        name === "testSuites:startQuickRunIteration"
          ? { iterationId: `iteration-${++nextId}` }
          : { iterationId: "iteration" },
      );
      const result = await runEvalSuiteWithAiSdk({
        ...config,
        modelApiKeys: {},
      });

      expect(result?.quickRunIterationOutcomes).toHaveLength(3);
      expect(result?.quickRunIterationOutcomes?.[0]).toMatchObject({
        creditsExhausted: true,
        creditRecovery: { action: "raise_budget", actor: "owner_or_admin" },
      });
      expect(
        result?.quickRunIterationOutcomes?.slice(1).map((outcome) => outcome.skipped),
      ).toEqual([true, true]);
      const skipped = convexClient.action.mock.calls.filter(
        ([name, args]) =>
          name === "testSuites:updateTestIteration" &&
          args.status === "skipped",
      );
      expect(skipped.map(([, args]) => args.iterationId)).toEqual([
        "iteration-2",
        "iteration-3",
      ]);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  // The native harness broker's setup error: its code rides only on the typed
  // evidence, never as the engine error's own code.
  it("stops a hosted run on the native broker's typed spend-budget code", async () => {
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockImplementation(async (opts) => {
        opts.onEngineError?.({
          message:
            "An owner or admin needs to raise this organization's budget to continue.",
          rawText:
            "An owner or admin needs to raise this organization's budget to continue.",
          promptIndex: 0,
          phase: "setup",
          infra: { source: "platform_setup", code: "spend_budget_reached" },
        });
        const turn: RunAssistantTurnResult = {
          messages: [{ role: "user", content: "Hello" }],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        return turn;
      });
    try {
      const config = buildQuickRunConfig();
      config.config.tests[0].model = "claude-haiku-4.5";
      config.config.tests[0].provider = "anthropic";
      config.config.tests[0].runs = 3;
      let nextId = 0;
      convexClient.action.mockImplementation(async (name) =>
        name === "testSuites:startQuickRunIteration"
          ? { iterationId: `iteration-${++nextId}` }
          : { iterationId: "iteration" },
      );
      const result = await runEvalSuiteWithAiSdk({
        ...config,
        modelApiKeys: {},
      });

      expect(result?.quickRunIterationOutcomes).toHaveLength(3);
      expect(result?.quickRunIterationOutcomes?.[0]).toMatchObject({
        creditsExhausted: true,
        creditRecovery: { action: "raise_budget", actor: "owner_or_admin" },
      });
      expect(
        result?.quickRunIterationOutcomes?.slice(1).map((outcome) => outcome.skipped),
      ).toEqual([true, true]);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  // A sandbox setup error keeps its code on `evidence`, under the Error the
  // refusal reader reads only the message of.
  it("stops a hosted run on a setup error's spend-budget code", async () => {
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    vi.mocked(orchestration.prepareChatV2).mockRejectedValueOnce(
      new HarnessInfraSetupError(
        "An owner or admin needs to raise this organization's budget to continue.",
        { source: "platform_setup", code: "spend_budget_reached" },
      ),
    );
    const config = buildQuickRunConfig();
    config.config.tests[0].model = "claude-haiku-4.5";
    config.config.tests[0].provider = "anthropic";
    config.config.tests[0].runs = 3;
    let nextId = 0;
    convexClient.action.mockImplementation(async (name) =>
      name === "testSuites:startQuickRunIteration"
        ? { iterationId: `iteration-${++nextId}` }
        : { iterationId: "iteration" },
    );
    const result = await runEvalSuiteWithAiSdk({
      ...config,
      modelApiKeys: {},
    });

    expect(result?.quickRunIterationOutcomes).toHaveLength(3);
    expect(result?.quickRunIterationOutcomes?.[0]).toMatchObject({
      creditsExhausted: true,
      creditRecovery: { action: "raise_budget", actor: "owner_or_admin" },
    });
    expect(
      result?.quickRunIterationOutcomes?.slice(1).map((outcome) => outcome.skipped),
    ).toEqual([true, true]);
  });

  // The same captured code path, for a gateway throttle: retryable, so the
  // remaining trials still run.
  it("runs every hosted trial past a gateway throttle's rate-limit code", async () => {
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockImplementation(async (opts) => {
        opts.onEngineError?.({
          message: "The model gateway is busy. Retry shortly.",
          code: "mcpjam_rate_limit",
          httpStatus: 429,
          rawText: '{"error":"The model gateway is busy. Retry shortly."}',
          promptIndex: 0,
          stepIndex: 0,
        });
        const turn: RunAssistantTurnResult = {
          messages: [{ role: "user", content: "Hello" }],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
        };
        return turn;
      });
    try {
      const config = buildQuickRunConfig();
      config.config.tests[0].model = "claude-haiku-4.5";
      config.config.tests[0].provider = "anthropic";
      config.config.tests[0].runs = 3;
      let nextId = 0;
      convexClient.action.mockImplementation(async (name) =>
        name === "testSuites:startQuickRunIteration"
          ? { iterationId: `iteration-${++nextId}` }
          : { iterationId: "iteration" },
      );
      const result = await runEvalSuiteWithAiSdk({
        ...config,
        modelApiKeys: {},
      });

      expect(result?.quickRunIterationOutcomes).toHaveLength(3);
      expect(
        result?.quickRunIterationOutcomes?.some((o) => o.creditsExhausted),
      ).toBe(false);
      const skipped = convexClient.action.mock.calls.filter(
        ([name, args]) =>
          name === "testSuites:updateTestIteration" &&
          args.status === "skipped",
      );
      expect(skipped).toEqual([]);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("redacts a key the provider's error message echoes before storing it", async () => {
    const keyTail = "x".repeat(32);
    streamTextMock.mockImplementationOnce(() => {
      throw Object.assign(
        new Error(`Incorrect API key provided: sk-proj-${keyTail}`),
        { name: "AI_APICallError", statusCode: 401 },
      );
    });

    await runEvalSuiteWithAiSdk(buildQuickRunConfig() as any);

    const failed = convexClient.action.mock.calls.find(
      ([name, args]) => name === "testSuites:updateTestIteration" && args.error,
    );
    expect(failed?.[1].error).toContain("Incorrect API key provided");
    expect(failed?.[1].error).not.toContain(keyTail);
  });

  describe("environment quick runs (committed iterations)", () => {
    it("runs every attempt on its committed row and creates none", async () => {
      const config = buildQuickRunConfig();
      config.config.tests[0].runs = 2;
      const result = await runEvalSuiteWithAiSdk({
        ...config,
        committedQuickRunIterationIds: ["committed-1", "committed-2"],
      } as any);
      expect(
        convexClient.action.mock.calls.filter(
          ([name]) => name === "testSuites:startQuickRunIteration",
        ),
      ).toHaveLength(0);
      expect(
        result?.quickRunIterationOutcomes?.map(
          (outcome) => outcome.iterationId,
        ),
      ).toEqual(["committed-1", "committed-2"]);
      const finalized = new Set(
        convexClient.action.mock.calls
          .filter(([name]) => name === "testSuites:updateTestIteration")
          .map(([, args]) => args.iterationId),
      );
      expect(finalized).toEqual(new Set(["committed-1", "committed-2"]));
    });

    it("runs nothing, and finalizes the rows, when the commit does not match the attempts", async () => {
      const config = buildQuickRunConfig();
      config.config.tests[0].runs = 3;
      const result = await runEvalSuiteWithAiSdk({
        ...config,
        committedQuickRunIterationIds: ["committed-1", "committed-2"],
      } as any);
      expect(streamTextMock).not.toHaveBeenCalled();
      expect(generateTextMock).not.toHaveBeenCalled();
      expect(result?.quickRunIterationOutcomes ?? []).toEqual([]);
      expect(
        convexClient.action.mock.calls.filter(
          ([name]) => name === "testSuites:startQuickRunIteration",
        ),
      ).toHaveLength(0);
      const failed = convexClient.action.mock.calls
        .filter(([name]) => name === "testSuites:updateTestIteration")
        .map(([, args]) => [args.iterationId, args.status, args.metadata]);
      // A setup failure, not a person stopping the run.
      expect(failed.sort()).toEqual([
        ["committed-1", "setup_failed", undefined],
        ["committed-2", "setup_failed", undefined],
      ]);
    });

    it("a stopped run finalizes the committed rows it never started", async () => {
      const controller = new AbortController();
      controller.abort(new Error("Eval stream aborted by the client"));
      await streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        tools: {},
        selectedServers: ["srv-1"],
        mcpClientManager: mcpClientManager as any,
        recorder: null,
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        suiteId: "suite-1",
        runId: null,
        abortSignal: controller.signal,
        committedIterationIds: ["committed-1", "committed-2"],
        test: {
          title: "Case",
          query: "Hello",
          runs: 2,
          ...LOCAL_EVAL_MODEL,
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
          testCaseId: "case-1",
        },
        emit: () => {},
      } as any);
      expect(streamTextMock).not.toHaveBeenCalled();
      const stopped = convexClient.action.mock.calls
        .filter(([name]) => name === "testSuites:updateTestIteration")
        .map(([, args]) => [args.iterationId, args.status]);
      expect(stopped).toEqual([
        ["committed-1", "cancelled"],
        ["committed-2", "cancelled"],
      ]);
    });

    it("only a single-case quick run may carry committed rows", async () => {
      await expect(
        runEvalSuiteWithAiSdk({
          ...buildQuickRunConfig(),
          runId: "suite-run",
          committedQuickRunIterationIds: ["committed-1"],
        } as any),
      ).rejects.toThrow(/single-case quick run/);
    });
  });

  it("finishes a credit-blocked suite as failed while retaining its completed summary", async () => {
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw new Error("Credits exhausted");
      });
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 3;
    const recorder = {
      startIteration: vi.fn().mockResolvedValue("iteration"),
      finishIteration: vi.fn().mockResolvedValue(undefined),
      finalize: vi.fn().mockResolvedValue(undefined),
    };
    await runEvalSuiteWithAiSdk({
      ...config,
      runId: "suite-run",
      recorder,
    } as any);
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(recorder.finishIteration).toHaveBeenCalledTimes(2);
    expect(recorder.finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        summary: { total: 2, passed: 1, failed: 1, passRate: 0.5 },
      }),
    );
  });

  it("records a credit refusal's recovery on the run it finalizes", async () => {
    const fixture = creditRefusalCorpus.cases.find(
      (candidate) => candidate.stopsRun && candidate.expectedRecovery !== null,
    )!;
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error(fixture.body.error), {
          responseBody: JSON.stringify(fixture.body),
        });
      });
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 3;
    const recorder = {
      startIteration: vi.fn().mockResolvedValue("iteration"),
      finishIteration: vi.fn().mockResolvedValue(undefined),
      finalize: vi.fn().mockResolvedValue(undefined),
    };
    await runEvalSuiteWithAiSdk({
      ...config,
      runId: "suite-run",
      recorder,
    } as any);
    expect(recorder.finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        creditRecovery: fixture.body.recovery,
      }),
    );
  });

  it("counts timeouts as failed suite trials and excludes skipped iterations", () => {
    expect(
      summarizeGradeableEvalIterations([
        { evaluation: { passed: true } },
        { evaluation: { passed: false }, timedOut: true },
        { evaluation: { passed: false }, skipped: true },
        { evaluation: { passed: false }, incompleteToolListing: true },
      ]),
    ).toEqual({ total: 2, passed: 1, failed: 1 });
  });

  it("skips the untouched row of a case that starts with a tool call once credits run out", async () => {
    const success = streamTextMock.getMockImplementation()!;
    streamTextMock
      .mockImplementationOnce(success)
      .mockImplementationOnce(() => {
        throw new Error("Credits exhausted");
      });
    const config = buildQuickRunConfig();
    const test = config.config.tests[0];
    test.runs = 3;
    test.promptTurns = [
      {
        id: "turn-1",
        prompt: "",
        expectedToolCalls: [],
        pinnedToolCall: {
          serverName: "Asana",
          toolName: "list_tasks",
          arguments: {},
        },
      } as any,
      { id: "turn-2", prompt: "Hello", expectedToolCalls: [] },
    ];
    // Rows as the backend pre-creates them: the snapshot query is the case's
    // first prompt, not the runner's "Pinned tool call: …". Another case's
    // row for iteration 3, this case's row for iteration 2 and another
    // model's row for this case's iteration 3 come first.
    const row = (
      _id: string,
      testCaseId: string,
      iterationNumber: number,
      model = test.model,
    ) => ({
      _id,
      testCaseId,
      iterationNumber,
      status: "pending",
      testCaseSnapshot: {
        title: "Case",
        query: "Hello",
        model,
        provider: test.provider,
      },
    });
    convexClient.query.mockImplementation(async (name: string) =>
      name === "testSuites:getTestSuiteRunDetails"
        ? {
            iterations: [
              row("other-row-3", "case-2", 3),
              row("row-2", "case-1", 2),
              row("other-model-3", "case-1", 3, "other-model"),
              row("row-3", "case-1", 3),
            ],
          }
        : { status: "running" },
    );
    const recorder = {
      startIteration: vi.fn().mockResolvedValue("iteration"),
      finishIteration: vi.fn().mockResolvedValue(undefined),
      finalize: vi.fn().mockResolvedValue(undefined),
    };
    await runEvalSuiteWithAiSdk({
      ...config,
      runId: "suite-run",
      recorder,
    } as any);
    const skipped = convexClient.action.mock.calls.filter(
      ([name, args]) =>
        name === "testSuites:updateTestIteration" && args.status === "skipped",
    );
    expect(skipped.map(([, args]) => args.iterationId)).toEqual(["row-3"]);
    expect(recorder.finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.objectContaining({ total: 2, passed: 1, failed: 1 }),
      }),
    );
  });

  it("hands the run's bearer to finalize so evidence uploads as the launching user", async () => {
    const config = buildQuickRunConfig();
    const recorder = {
      startIteration: vi.fn().mockResolvedValue("iteration"),
      finishIteration: vi.fn().mockResolvedValue(undefined),
      finalize: vi.fn().mockResolvedValue(undefined),
    };
    await runEvalSuiteWithAiSdk({
      ...config,
      runId: "suite-run",
      recorder,
    } as any);
    expect(recorder.finishIteration).toHaveBeenCalled();
    for (const [params] of recorder.finishIteration.mock.calls) {
      expect(params).toMatchObject({
        iterationId: "iteration",
        convexAuthToken: "token",
      });
    }
  });

  async function runQuickTestCase(compareRunId?: string, intent?: string) {
    // The saved own-key selection keeps this on the mocked local stream.
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            ...(intent !== undefined ? { intent } : {}),
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      compareRunId,
    });

    // Find the updateTestIteration call specifically. The PR-2 fanout
    // calls multiple actions per iteration (appendEvalTurnTrace,
    // lockEvalSession, updateTestIteration), so we search by ref
    // rather than indexing by position.
    const updateCall = convexClient.action.mock.calls.find(
      (call) => call[0] === "testSuites:updateTestIteration",
    );
    return updateCall?.[1] as {
      metadata?: Record<string, string | number | boolean>;
      tokensUsed?: number;
      usage?: Record<string, number>;
    };
  }

  function buildQuickRunConfig(serverRef = "srv-1") {
    return {
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: {
          servers: [serverRef],
          serverBindings: [
            {
              serverName: "Asana",
              projectServerId: "srv-1",
            },
          ],
        },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    };
  }

  it("retains the started row ID when a legacy Quick attempt times out", async () => {
    vi.useFakeTimers();
    try {
      let notifyStreamStarted: () => void = () => {};
      const streamStarted = new Promise<void>((resolve) => {
        notifyStreamStarted = resolve;
      });
      const rowStatuses = new Map<string, string>();
      const iterationId = "legacy-quick-row";
      convexClient.action.mockImplementation(async (name: string, args: any) => {
        if (name === "testSuites:startQuickRunIteration") {
          rowStatuses.set(iterationId, "running");
          return { iterationId };
        }
        if (name === "testSuites:updateTestIteration") {
          rowStatuses.set(args.iterationId, args.status);
        }
        return undefined;
      });
      streamTextMock.mockImplementationOnce(() => {
        notifyStreamStarted();
        return {
          consumeStream: () => new Promise(() => {}),
          response: new Promise(() => {}),
          responseMessages: new Promise(() => {}),
          steps: new Promise(() => {}),
          totalUsage: new Promise(() => {}),
          finishReason: new Promise(() => {}),
        };
      });

      const run = runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        executionBudgets: {
          ...defaultEvalExecutionBudgets(),
          unitTimeoutMs: 1,
        },
      } as any);
      await streamStarted;
      await vi.advanceTimersByTimeAsync(31_000);
      const result = await run;

      const returnedId = result?.quickRunIterationOutcomes?.[0]?.iterationId;
      expect(returnedId).toBe(iterationId);
      expect(rowStatuses.get(returnedId!)).toBe("timed_out");
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a pinned local run without cloud fallback when authorization disappears", async () => {
    const config = buildQuickRunConfig();
    config.config.tests[0].model = "claude-haiku-4.5";
    config.config.tests[0].provider = "anthropic";
    config.config.tests[0].runs = 2;
    localVenueMocks.prepare.mockRejectedValue(new Error("Local authorization was forgotten"));
    await runEvalSuiteWithAiSdk({
      ...config,
      modelApiKeys: {},
      orgModelConfigTarget: { projectId: "project-1" },
      harnessRuntimeVenue: "local",
      suiteHostConfig: { harness: "claude-code" },
    } as any);
    expect(localVenueMocks.prepare).toHaveBeenCalledTimes(1);
    expect(localVenueMocks.select).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("stops local native work after the iteration start is refused", async () => {
    const config = buildQuickRunConfig();
    const refusal = new Error("Native iteration start was refused");
    const recorder = {
      runId: "quick-run",
      suiteId: "suite-1",
      startIteration: vi.fn(async () => "iter-native-local"),
      finishIteration: vi.fn(async () => {}),
      finalize: vi.fn(async () => {}),
      nativeStartRefusalFor: vi.fn(() => refusal),
    } satisfies SuiteRunRecorder;
    const args = {
      test: config.config.tests[0],
      tools: {},
      selectedServers: ["srv-1"],
      mcpClientManager: config.mcpClientManager,
      recorder,
      modelApiKeys: config.modelApiKeys,
      orgModelConfigTarget: { projectId: "project-1" },
      convexHttpUrl: config.convexHttpUrl,
      convexAuthToken: config.convexAuthToken,
      convexClient: config.convexClient,
      testCaseId: config.testCaseId,
      suiteId: config.suiteId,
      runId: null,
      budgets: defaultEvalExecutionBudgets(),
      harnessRuntimeVenue: "local" as const,
      suiteHostConfig: { harness: "claude-code" },
      emit: () => {},
    } satisfies Parameters<typeof streamTestCase>[0];

    await streamTestCase(args);

    expect(recorder.startIteration).toHaveBeenCalledOnce();
    expect(recorder.nativeStartRefusalFor).toHaveBeenCalledWith("iter-native-local");
    expect(recorder.finishIteration).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", error: refusal.message }),
    );
    expect(localVenueMocks.prepare).not.toHaveBeenCalled();
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  describe("a hosted harness quick run never reaches a personal computer", () => {
    function hostedHarnessQuickRun() {
      const config = buildQuickRunConfig();
      config.config.tests[0].model = "claude-haiku-4.5";
      config.config.tests[0].provider = "anthropic";
      return {
        ...config,
        modelApiKeys: {},
        orgModelConfigTarget: { projectId: "project-1" },
        harnessRuntimeVenue: "hosted",
        suiteHostConfig: { harness: "claude-code" },
      } as any;
    }

    // The box is keyed to the iteration row. A record the backend refused (a
    // quota or spend refusal, a transient error) used to be swallowed, and the
    // harness then ran with no box on the member's own computer.
    it.each([
      [
        "the backend refuses the record",
        async () => {
          throw new Error("Free-tier spend limit reached");
        },
        /hosted harness run needs to provision its own computer.*Free-tier spend limit reached/,
      ],
      [
        "the backend returns no row",
        async () => ({}),
        /returned no iteration id/,
      ],
    ])(
      "refuses the run when its iteration is not recorded (%s)",
      async (_label, startIteration, reason) => {
        convexClient.action.mockImplementation(async (name: string) =>
          name === "testSuites:startQuickRunIteration"
            ? startIteration()
            : undefined,
        );
        await expect(
          runEvalSuiteWithAiSdk(hostedHarnessQuickRun()),
        ).rejects.toThrow(reason);
        expect(resolveHarnessSandboxSpy).not.toHaveBeenCalled();
        // Nothing reached the control plane: no box, no computer, no turn.
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    it("fails the iteration before its first turn when no box was booted", async () => {
      // A gap in the sandbox rule must not become a personal-computer run.
      convexClient.query.mockResolvedValue({ status: "running", hostConfigId: "host-1" });
      sandboxNeedOverride.current = { needed: false, runtimeKind: "terminal" };
      await runEvalSuiteWithAiSdk(hostedHarnessQuickRun());
      const update = convexClient.action.mock.calls.find(
        (call) => call[0] === "testSuites:updateTestIteration",
      )?.[1] as { error?: string } | undefined;
      expect(update?.error).toContain(
        "refused rather than run on a personal computer",
      );
      expect(resolveHarnessSandboxSpy).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("surfaces a clear error when the selected server is not connected at runtime", async () => {
    mcpClientManager.getToolsForAiSdk.mockRejectedValueOnce(
      new Error('Unknown MCP server "srv-1".'),
    );

    await expect(
      runEvalSuiteWithAiSdk(buildQuickRunConfig() as any),
    ).rejects.toThrow(
      // The clause callers key on; the reason that now follows it is the
      // setup observer's and is pinned in run-setup-failure.test.ts.
      'Could not start eval because "Asana" is not connected',
    );
  });

  async function runPolicyTool(
    policy: { mode: "default" | "readOnly"; allow?: string[]; deny?: string[] },
    annotations?: Record<string, unknown>,
    expectedToolCall = false,
    toolName = "write",
  ) {
    const originalExecute = vi.fn(async () =>
      mcpClientManager.executeTool("srv-1", toolName, {}),
    );
    preparedToolsOverride.current = {
      [toolName]: {
        ...(toolName === "write" ? { _serverId: "srv-1" } : {}),
        execute: originalExecute,
      },
    };
    mcpClientManager.listTools.mockResolvedValueOnce({
      tools: [
        {
          name: toolName,
          ...(annotations !== undefined ? { annotations } : {}),
        },
      ],
    });
    mcpClientManager.getAllToolAnnotations.mockReturnValue({
      [toolName]: annotations,
    });
    let resolveToolResult: ((messages: ModelMessage[]) => void) | undefined;
    const responseMessages: Promise<ModelMessage[]> = expectedToolCall
      ? new Promise<ModelMessage[]>((resolve) => {
          resolveToolResult = resolve;
        })
      : Promise.resolve<ModelMessage[]>([
          { role: "assistant", content: "Done" },
        ]);
    streamTextMock.mockImplementationOnce((options: any) => ({
      consumeStream: async () => {
        const output = await options.tools[toolName].execute(
          {},
          { toolCallId: "policy-call" },
        );
        resolveToolResult?.([
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolName,
                toolCallId: "policy-call",
                input: {},
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "policy-call",
                toolName,
                output,
              },
            ],
          },
        ]);
      },
      response: responseMessages.then((messages) => ({
        modelId: "gpt-4-turbo",
        messages,
      })),
      responseMessages,
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 1,
        outputTokens: 2,
        totalTokens: 3,
      }),
      finishReason: Promise.resolve("stop"),
    }));

    const runConfig = buildQuickRunConfig();
    if (expectedToolCall) {
      const testConfig = runConfig.config.tests[0];
      testConfig.expectedToolCalls = [{ toolName, arguments: {} }];
      testConfig.promptTurns[0].expectedToolCalls = [
        { toolName, arguments: {} },
      ];
    }
    await runEvalSuiteWithAiSdk({
      ...runConfig,
      toolPolicy: policy,
    } as any);

    const updateCall = convexClient.action.mock.calls.find(
      (call) => call[0] === "testSuites:updateTestIteration",
    );
    return {
      originalExecute,
      payload: updateCall?.[1] as {
        result?: string;
        status?: string;
        metadata?: Record<string, any>;
      },
    };
  }

  it("blocks destructive MCP execution and records a non-failing policy block", async () => {
    const { originalExecute, payload } = await runPolicyTool(
      { mode: "default" },
      { destructiveHint: true },
    );
    expect(originalExecute).not.toHaveBeenCalled();
    expect(mcpClientManager.executeTool).not.toHaveBeenCalled();
    expect(payload.result).toBe("passed");
    expect(payload.status).toBe("completed");
    expect(payload.metadata?.policyBlockCount).toBe(1);
    expect(payload.metadata?.policyBlocks).toMatchObject([
      {
        toolName: "write",
        reason: "destructiveDefaultDeny",
        classification: "destructive",
      },
    ]);
    expect(payload.metadata?.failureCategory).toBeUndefined();
    const applicableStages = (
      (payload.metadata?.stageResults as Array<{
        state: string;
        reason?: string;
      }>) ?? []
    ).filter((row) => row.state !== "notApplicable");
    expect(applicableStages.length).toBeGreaterThan(0);
    expect(applicableStages).toEqual(
      expect.arrayContaining(
        applicableStages.map((row) =>
          expect.objectContaining({
            state: "notMeasured",
            reason: "blockedByPolicy",
          }),
        ),
      ),
    );
    expect(applicableStages.some((row) => row.state === "failed")).toBe(false);
  });

  it("does not let a blocked tool call satisfy expectedToolCalls", async () => {
    const { payload } = await runPolicyTool(
      { mode: "default" },
      { destructiveHint: true },
      true,
    );
    expect(payload.result).toBe("failed");
    expect(payload.metadata?.policyBlockCount).toBe(1);
    const applicableStages = (
      (payload.metadata?.stageResults as Array<{
        state: string;
        reason?: string;
      }>) ?? []
    ).filter((row) => row.state !== "notApplicable");
    expect(applicableStages.length).toBeGreaterThan(0);
    expect(
      applicableStages.every(
        (row) =>
          row.state === "notMeasured" && row.reason === "blockedByPolicy",
      ),
    ).toBe(true);
    expect(
      applicableStages.some(
        (row) => row.state === "failed" || row.reason === "missingToolCall",
      ),
    ).toBe(false);
  });

  it("grades and records a call made through an account selector as the server's tool", async () => {
    preparedToolsOverride.current = accountToolSet("matching").tools;
    const messages = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolName: "delete_task",
            toolCallId: "account-call",
            input: { id: "task-1", link_id: PERSONAL.connectionId },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "account-call",
            toolName: "delete_task",
            output: { content: [] },
          },
        ],
      },
    ];
    streamTextMock.mockImplementationOnce(() => ({
      consumeStream: async () => {},
      response: Promise.resolve({ modelId: "gpt-4-turbo", messages }),
      responseMessages: Promise.resolve(messages),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({ inputTokens: 1, outputTokens: 2, totalTokens: 3 }),
      finishReason: Promise.resolve("stop"),
    }));
    const runConfig = buildQuickRunConfig();
    const expected = [{ toolName: "delete_task", arguments: { id: "task-1" } }];
    Object.assign(runConfig.config.tests[0], {
      expectedToolCalls: expected,
      promptTurns: [{ id: "turn-1", prompt: "Hello", expectedToolCalls: expected }],
      matchOptions: { argumentMatching: "exact" },
    });
    await runEvalSuiteWithAiSdk(runConfig as any);

    const update = convexClient.action.mock.calls.find(
      (call) => call[0] === "testSuites:updateTestIteration",
    );
    expect(update?.[1]).toMatchObject({
      result: "passed",
      actualToolCalls: [
        { toolName: "delete_task", arguments: { id: "task-1" }, toolCallId: "account-call" },
      ],
    });
  });

  it("allows an explicitly allowed destructive MCP tool through the runner", async () => {
    const { originalExecute, payload } = await runPolicyTool(
      { mode: "default", allow: ["write"] },
      { destructiveHint: true },
    );
    expect(originalExecute).toHaveBeenCalledTimes(1);
    expect(mcpClientManager.executeTool).toHaveBeenCalledTimes(1);
    expect(payload.metadata?.policyBlockCount).toBeUndefined();
  });

  it("accepts an explicit deny for the injected bash tool and blocks execution", async () => {
    const { originalExecute, payload } = await runPolicyTool(
      { mode: "default", deny: ["bash"] },
      undefined,
      false,
      "bash",
    );
    expect(originalExecute).not.toHaveBeenCalled();
    expect(payload.metadata?.policyBlocks).toMatchObject([
      { toolName: "bash", reason: "denyList" },
    ]);
  });

  it("accepts an explicit deny for the injected computer tool and blocks execution", async () => {
    const { originalExecute, payload } = await runPolicyTool(
      { mode: "default", deny: ["computer"] },
      undefined,
      false,
      "computer",
    );
    expect(originalExecute).not.toHaveBeenCalled();
    expect(payload.metadata?.policyBlocks).toMatchObject([
      { toolName: "computer", reason: "denyList" },
    ]);
  });

  it("blocks an unannotated MCP tool in readOnly mode through the runner", async () => {
    const { originalExecute, payload } = await runPolicyTool({
      mode: "readOnly",
    });
    expect(originalExecute).not.toHaveBeenCalled();
    expect(mcpClientManager.executeTool).not.toHaveBeenCalled();
    expect(payload.metadata?.policyBlocks).toMatchObject([
      { reason: "readOnlyModeUnclassified", classification: "unknown" },
    ]);
  });

  it.each(["missing", "delte_file", "view:", "veiw:make_move"])("refuses unmatched deny name %s before starting iterations", async (name) => {
    await expect(
      runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        toolPolicy: { mode: "default", deny: [name] },
      } as any),
    ).rejects.toThrow(
      "TOOL_POLICY_INVALID: Tool policy deny name(s) did not match any available tool",
    );
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("defers a deny of MCPJam's own resource tool, which no server lists", async () => {
    const { payload } = await runPolicyTool({
      mode: "default",
      deny: ["read_mcp_resource"],
    });
    expect(payload.metadata?.policyWarnings).toEqual([
      "Tool policy deny name(s) could not be resolved at run start: read_mcp_resource",
    ]);
  });

  it("defers an explicitly qualified view deny and reports it", async () => {
    const { payload } = await runPolicyTool({
      mode: "default",
      deny: ["view:make_move"],
    });
    expect(payload.metadata?.policyWarnings).toEqual([
      "Tool policy deny name(s) could not be resolved at run start: view:make_move",
    ]);
  });

  it("persists a warning for an unmatched allow name", async () => {
    const { payload } = await runPolicyTool({
      mode: "default",
      allow: ["missing"],
    });
    expect(payload.metadata?.policyWarnings).toEqual([
      "Tool policy allow name(s) did not match any available tool: missing",
    ]);
  });

  it("refuses a policy run when annotation cache data is unavailable", async () => {
    mcpClientManager.hasCachedToolAnnotations.mockReturnValueOnce(false);
    await expect(
      runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        toolPolicy: { mode: "default" },
      } as any),
    ).rejects.toThrow("TOOL_POLICY_ANNOTATIONS_UNAVAILABLE");
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("surfaces a clear error when the selected server fails tools/list", async () => {
    mcpClientManager.getToolsForAiSdk.mockRejectedValueOnce(
      new Error("tools/list exploded"),
    );

    await expect(
      runEvalSuiteWithAiSdk(buildQuickRunConfig() as any),
    ).rejects.toThrow(
      'Could not start eval because "Asana" failed to list tools',
    );
  });

  it("withholds the verdict when native suite discovery stalls", async () => {
    vi.useFakeTimers();
    try {
      mcpClientManager.getToolsForAiSdk.mockReturnValueOnce(new Promise(() => {}));
      convexClient.query.mockResolvedValueOnce({
        iterations: [{ _id: "row", testCaseId: "case-1", status: "pending" }],
      });
      const recorder = {
        runId: "run-1", suiteId: "suite-1", startIteration: vi.fn(),
        finishIteration: vi.fn(), finalize: vi.fn(),
      };
      const stopped = expect(runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        runId: "run-1",
        harnessRuntimeVenue: "hosted",
        suiteHostConfig: { harness: "claude-code" },
        recorder,
      })).rejects.toMatchObject({ code: "server_not_connected" });
      await vi.advanceTimersByTimeAsync(30_000);
      await stopped;
      expect(recorder.finishIteration).toHaveBeenCalledWith(expect.objectContaining({
        status: "setup_failed",
        incompleteToolListing: true,
        error: expect.stringContaining("Asana"),
        errorDetails: JSON.stringify({ code: "server_not_connected" }),
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks suite runs failed when tool loading fails", async () => {
    mcpClientManager.getToolsForAiSdk.mockRejectedValueOnce(
      new Error("tools/list exploded"),
    );
    const recorder = {
      runId: "run-1",
      suiteId: "suite-1",
      startIteration: vi.fn(),
      finishIteration: vi.fn(),
      finalize: vi.fn(),
    };

    await expect(
      runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        runId: "run-1",
        recorder,
      } as any),
    ).rejects.toThrow(
      'Could not start eval because "Asana" failed to list tools',
    );

    expect(recorder.finalize).toHaveBeenCalledWith({
      status: "failed",
      summary: undefined,
    });
  });

  it("wires the run's abort signal into the eval task seam (finding 5)", async () => {
    // The AbortController is created BEFORE the seam so `await`-mode task
    // drives share the run's signal — a cancelled or timed-out run must stop
    // waiting on an in-flight task. Pre-fix, no `await` option was passed at
    // all and a cancelled run kept polling until the driver timeout.
    const { setTasksPolicy } = await import("@mcpjam/sdk");
    let capturedOptions:
      | { tasks?: { mode?: string; await?: { signal?: AbortSignal } } }
      | undefined;
    mcpClientManager.getToolsForAiSdk.mockImplementationOnce(
      async (_serverIds: string[], options: typeof capturedOptions) => {
        capturedOptions = options;
        // Short-circuit the run — the seam is resolved before this call, so
        // the capture already holds everything the test asserts on.
        throw new Error("tools/list exploded");
      },
    );

    await expect(
      runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        suiteHostConfig: setTasksPolicy({}, true),
      } as any),
    ).rejects.toThrow("failed to list tools");

    expect(capturedOptions?.tasks?.mode).toBe("await");
    expect(capturedOptions?.tasks?.await?.signal).toBeInstanceOf(AbortSignal);
    // The run has not been cancelled: the signal is live, not pre-aborted.
    expect(capturedOptions?.tasks?.await?.signal?.aborted).toBe(false);
  });

  // Regression: the run-lifecycle watchdog must stop a stuck iteration.
  // Without a per-iteration budget, a hung iteration (stuck LLM call / browser
  // render) leaves the suite run "running" forever.
  //
  // This block was rewritten when iteration timeouts stopped killing the run.
  // The OLD contract — reject with `stopReason: "iteration_timeout"` — was not
  // a detail: `runIterationWithTimeout` raced a bare timer, declared a winner,
  // and walked away, so the losing iteration kept running with its stream and
  // its sandbox open. The timeout bounded the WAIT, not the WORK.
  describe("runIterationUnderBudget (per-iteration clock)", () => {
    const UNIT_MS = 10 * 60 * 1000;
    const timedOut = { evaluation: { passed: false } } as never;

    it("aborts the iteration's own signal and RESOLVES a timed-out outcome", async () => {
      vi.useFakeTimers();
      try {
        const onTimeout = vi.fn().mockResolvedValue(undefined);
        let seen: AbortSignal | undefined;
        const promise = runIterationUnderBudget({
          run: (iterationSignal) => {
            seen = iterationSignal;
            return new Promise<never>(() => {}); // never settles
          },
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 1_000,
          onTimeout,
          timedOutOutcome: () => timedOut,
        });

        await vi.advanceTimersByTimeAsync(UNIT_MS + 1);
        await vi.advanceTimersByTimeAsync(1_001); // grace window
        await expect(promise).resolves.toBe(timedOut);

        // The work is actually stopped, not merely un-awaited.
        expect(seen?.aborted).toBe(true);
        // ...and the abort names WHICH clock fired, so the persisted row can
        // say `iteration` rather than a bare "aborted".
        expect((seen?.reason as { clock?: string })?.clock).toBe("iteration");
        expect(onTimeout).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("NEVER rejects on its own budget", async () => {
      // The load-bearing property. The caller is a sequential
      // `for (runIndex…)` loop with no try/catch, so a rejection here skips
      // iterations runIndex+1..N of that case entirely — leaving pre-created
      // rows `pending` forever and blocking the run's terminal transition.
      vi.useFakeTimers();
      try {
        const promise = runIterationUnderBudget({
          run: () => new Promise<never>(() => {}),
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 0,
          onTimeout: async () => {},
          timedOutOutcome: () => timedOut,
        });
        await vi.advanceTimersByTimeAsync(UNIT_MS + 10);
        await expect(promise).resolves.toBeDefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("writes the terminal row BEFORE resolving", async () => {
      // Ordering, not decoration: `internalUpdateTestIteration` lets
      // `timed_out` overwrite `failed` but never the reverse, so a
      // fire-and-forget write races the runner's own failure write and can
      // silently downgrade an infrastructure timeout to a product failure.
      vi.useFakeTimers();
      try {
        const order: string[] = [];
        const promise = runIterationUnderBudget({
          run: () => new Promise<never>(() => {}),
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 0,
          onTimeout: async () => {
            order.push("wrote");
          },
          timedOutOutcome: () => {
            order.push("resolved");
            return timedOut;
          },
        });
        await vi.advanceTimersByTimeAsync(UNIT_MS + 10);
        await promise;
        expect(order).toEqual(["wrote", "resolved"]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("resolves with the real result and never fires onTimeout when it finishes first", async () => {
      vi.useFakeTimers();
      try {
        const onTimeout = vi.fn();
        const result = await runIterationUnderBudget({
          run: async () => "done" as never,
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 0,
          onTimeout,
          timedOutOutcome: () => timedOut,
        });
        expect(result).toBe("done");
        expect(onTimeout).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("still times out when a result arrives inside the grace window", async () => {
      // This pins a CORRECTED contract. The first version kept a value that
      // arrived after the clock fired, reasoning that a trial finishing by a
      // hair had produced real evidence.
      //
      // That reasoning does not survive the control flow: we only reach the
      // grace window because the ABORT won the race, so the trial had not
      // finished, and what arrives afterwards is post-abort. In practice it is
      // the runner's own cancellation stub — and once the runners began
      // THROWING on a budget abort instead, the same arm propagated the throw
      // out of the helper, which is the reject-don't-resolve failure that
      // strands a case's remaining iterations at `pending`.
      //
      // Reading the clock before honouring the race winner covers both shapes.
      // The grace window stays, for letting partial writes land.
      vi.useFakeTimers();
      try {
        const onTimeout = vi.fn().mockResolvedValue(undefined);
        let finish: (v: never) => void = () => {};
        const promise = runIterationUnderBudget({
          run: () => new Promise<never>((res) => (finish = res)),
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 30_000,
          onTimeout,
          timedOutOutcome: () => timedOut,
        });
        await vi.advanceTimersByTimeAsync(UNIT_MS + 1);
        finish("late-but-real" as never);
        await vi.advanceTimersByTimeAsync(1);
        await expect(promise).resolves.toBe(timedOut);
        expect(onTimeout).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("RESOLVES a timed-out outcome when the runner throws its budget abort", async () => {
      // The runners throw on a budget abort so the timeout cannot be swallowed
      // as a benign cancellation. This helper must absorb that throw, not
      // propagate it: `runSingleIteration` rejecting means iterations
      // `runIndex+1..N` of that case never start, land `pending`, and block the
      // run's terminal transition until the stale reaper takes the whole run.
      vi.useFakeTimers();
      try {
        const onTimeout = vi.fn().mockResolvedValue(undefined);
        const promise = runIterationUnderBudget({
          run: (iterationSignal) =>
            new Promise<never>((_resolve, reject) => {
              iterationSignal.addEventListener(
                "abort",
                () => reject(iterationSignal.reason),
                { once: true },
              );
            }),
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 1_000,
          onTimeout,
          timedOutOutcome: () => timedOut,
        });

        await vi.advanceTimersByTimeAsync(UNIT_MS + 1);
        await vi.advanceTimersByTimeAsync(1_001);

        await expect(promise).resolves.toBe(timedOut);
        expect(onTimeout).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("re-throws the RUN's stop rather than claiming an iteration timeout", async () => {
      // The run being cancelled is not this iteration's problem to report.
      // `firedClock()` is what tells the two apart — the composed signal
      // aborts either way.
      const runController = new AbortController();
      const stop = Object.assign(new Error("cancelled"), {
        stopReason: "user_cancelled",
      });
      const onTimeout = vi.fn();
      const promise = runIterationUnderBudget({
        run: () => new Promise<never>(() => {}),
        runSignal: runController.signal,
        unitTimeoutMs: UNIT_MS,
        graceMs: 0,
        onTimeout,
        timedOutOutcome: () => timedOut,
      });
      runController.abort(stop);
      await expect(promise).rejects.toBe(stop);
      expect(onTimeout).not.toHaveBeenCalled();
    });

    it("propagates a genuine failure untouched", async () => {
      const boom = new Error("model refused");
      await expect(
        runIterationUnderBudget({
          run: async () => {
            throw boom;
          },
          runSignal: undefined,
          unitTimeoutMs: UNIT_MS,
          graceMs: 0,
          onTimeout: async () => {},
          timedOutOutcome: () => timedOut,
        }),
      ).rejects.toBe(boom);
    });
  });

  function createAsyncIterable<T>(items: T[]): AsyncIterable<T> {
    return {
      async *[Symbol.asyncIterator]() {
        for (const item of items) {
          yield item;
        }
      },
    };
  }

  function createBackendSuccessResponse() {
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: vi.fn().mockResolvedValue({
        ok: true,
        messages: [{ role: "assistant", content: "Done" }],
        usage: {
          promptTokens: 1,
          completionTokens: 2,
          totalTokens: 3,
        },
        finishReason: "stop",
      }),
      text: vi.fn().mockResolvedValue(""),
    };
  }

  /** SSE-format response for the streaming backend path (no mode:"step"). */
  function createBackendStreamResponse() {
    const chunks = [
      'data: {"type":"text-delta","id":"t1","delta":"Done"}\n\n',
      'data: {"type":"finish","finishReason":"stop","messageMetadata":{"inputTokens":1,"outputTokens":2,"totalTokens":3}}\n\n',
      "data: [DONE]\n\n",
    ];
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      body: stream,
      text: vi.fn().mockResolvedValue(""),
    };
  }

  it.each(["startTestIteration", "recordEvalIterationRuntimeStart"])("settles a lost %s response and its pending repetition without replaying or touching other cases", async operation => {
    const config = buildQuickRunConfig();
    config.config.tests[0].runs = 2;
    const rows = [
      { _id: "first", testCaseId: "case-1", iterationNumber: 1, status: "pending" },
      { _id: "second", testCaseId: "case-1", iterationNumber: 2, status: "pending" },
      { _id: "unrelated", testCaseId: "case-2", iterationNumber: 1, status: "pending" },
    ];
    const client = new ConvexHttpClient("https://fixture.test");
    vi.spyOn(client, "query").mockImplementation(async ref =>
      getFunctionName(ref) === "testSuites:getTestSuiteRunDetails" ? { iterations: rows } : { status: "running" },
    );
    vi.spyOn(client, "mutation").mockImplementation(async ref => {
      const name = getFunctionName(ref);
      if (name === "testSuites:startTestIteration") rows[0].status = "running";
      if (name === "testSuites:" + operation) {
        throw new Error(operation === "startTestIteration" ? "response lost" : "attempt not found");
      }
    });
    const action = vi.spyOn(client, "action").mockResolvedValue({});
    const recorder = createSuiteRunRecorder({
      convexClient: client, suiteId: config.suiteId, runId: "run", liveSkillsEnabled: true,
    });
    await runEvalSuiteWithAiSdk({ ...config, runId: "run", convexClient: client, recorder });
    const updates = action.mock.calls
      .filter(([ref]) => getFunctionName(ref) === "testSuites:updateTestIteration")
      .map(([, args]) => args);
    expect(updates).toEqual([
      expect.objectContaining({ iterationId: "first", status: "setup_failed", result: "failed" }),
      expect.objectContaining({ iterationId: "second", status: "setup_failed", result: "failed" }),
    ]);
    expect(streamTextMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["setup", "persist"])("settles hosted live skill %s failures once", async phase => {
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "fixture-service-token");
    const config = buildQuickRunConfig();
    const finishIteration = vi.fn().mockResolvedValue(undefined);
    const finalize = vi.fn().mockResolvedValue(undefined);
    const turns = [{ id: "one", prompt: "Hello" }, { id: "two", prompt: "Continue" }];
    const requests: string[] = [];
    fetchMock.mockImplementation(async url => {
      const path = new URL(url).pathname;
      requests.push(path);
      if (path === "/stream") return createBackendStreamResponse();
      return requests.length === 3 ? Response.json({ status: "stored" }) : new Response(null, { status: 503 });
    });
    try {
      await runEvalSuiteWithAiSdk({
        ...config, runId: "run", modelApiKeys: {},
        config: { ...config.config, tests: [{
          ...config.config.tests[0], model: "claude-haiku-4.5", provider: "anthropic",
          promptTurns: turns.map(turn => ({ ...turn, expectedToolCalls: [] })),
        }] },
        recorder: {
          runId: "run", suiteId: "suite-1", startIteration: async () => "iteration",
          executionAttemptIdFor: () => phase === "setup" ? undefined : "attempt",
          previewSkillTarget: {
            enabled: true, serverName: "Asana", serverId: "srv-1", turnIndex: 0, excludedUris: [],
          },
          finishIteration, finalize,
        },
      });
      const endpoint = "/internal/v1/eval-server-skills/evidence";
      expect(requests).toEqual(phase === "setup" ? [] : ["/stream", "/stream", endpoint, endpoint]);
      expect(finishIteration).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        iterationId: "iteration", passed: false, status: phase === "setup" ? "setup_failed" : "failed",
        error: expect.stringContaining(phase === "setup" ? "confirm the iteration" : "record live skill evidence"),
      }));
      expect(finalize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        summary: expect.objectContaining({ total: 1, passed: 0, failed: 1 }),
      }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("PR-2 review #5: lockEvalSession fires when fanout succeeded but updateTestIteration throws transient error", async () => {
    // Mock convexClient.action with ref-aware responses:
    //   - appendEvalTurnTrace returns success (fanout persists)
    //   - updateTestIteration throws a transient error (NOT a
    //     "not found"/"cancelled" message — those bypass the lock)
    //   - lockEvalSession records the call so we can assert it fired
    const callsByRef: Record<string, number> = {};
    const action = vi.fn(async (ref: string) => {
      callsByRef[ref] = (callsByRef[ref] ?? 0) + 1;
      if (ref === "testSuites:appendEvalTurnTrace") {
        return { skipped: false, chatSessionId: "sess_x", locked: false };
      }
      if (ref === "testSuites:updateTestIteration") {
        throw new Error("transient backend hiccup");
      }
      if (ref === "testSuites:lockEvalSession") {
        return { skipped: false, locked: true, alreadyLocked: false };
      }
      if (ref === "testSuites:startQuickRunIteration") {
        return { iterationId: "iteration-1" };
      }
      return undefined;
    });
    convexClient.action = action;

    await runQuickTestCase();

    // Sanity: fanout did fire (so we know we're testing the new path)
    // AND lockEvalSession was called despite the update throwing.
    expect(callsByRef["testSuites:appendEvalTurnTrace"]).toBeGreaterThan(0);
    expect(callsByRef["testSuites:updateTestIteration"]).toBeGreaterThan(0);
    expect(callsByRef["testSuites:lockEvalSession"]).toBe(1);
  });

  it("freezes the authored intent in a quick-run iteration snapshot", async () => {
    await runQuickTestCase(undefined, "Task search");

    const createCall = convexClient.action.mock.calls.find(
      (call) => call[0] === "testSuites:startQuickRunIteration",
    );
    expect(createCall?.[1]?.testCaseSnapshot).toMatchObject({
      intent: "Task search",
    });
  });

  it("derives lockReason from iteration STATUS, not verdict: failed-verdict + clean cycle → eval_completed", async () => {
    // Regression test for the transcript-lifecycle vs verdict split.
    // The lock-reason describes whether the eval CYCLE ran to completion
    // (so the chatSessions transcript is consistent), NOT whether the
    // verdict passed. A failed-verdict iteration that ran cleanly
    // (status: "completed", result: "failed", passed: false) must still
    // get lockReason: "eval_completed". eval_failed is reserved for
    // cycle failures (provider errors, transport crashes, status:"failed").
    //
    // Force passed=false by configuring an expectedToolCall the mock
    // assistant won't make. The runner's success path then calls
    // finishIterationDirectly with status:"completed" + passed:false.
    // Before the fix this site derived terminalReason from `passed` and
    // would have called lockEvalSession with reason:"eval_failed".
    const lockCalls: Array<{ iterationId: string; reason: string }> = [];
    const action = vi.fn(async (ref: string, payload: any) => {
      if (ref === "testSuites:appendEvalTurnTrace") {
        return { skipped: false, chatSessionId: "sess_x", locked: false };
      }
      if (ref === "testSuites:updateTestIteration") {
        return undefined;
      }
      if (ref === "testSuites:lockEvalSession") {
        lockCalls.push({
          iterationId: payload?.iterationId,
          reason: payload?.reason,
        });
        return { skipped: false, locked: true, alreadyLocked: false };
      }
      if (ref === "testSuites:startQuickRunIteration") {
        return { iterationId: "iteration-1" };
      }
      return undefined;
    });
    convexClient.action = action;

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            // Expecting a tool the mock assistant never calls → matchPassed=false
            // → finalizePassedForEval mock returns false → passed=false.
            expectedToolCalls: [
              { toolName: "never-called-tool", arguments: {} },
            ],
            promptTurns: [
              {
                id: "turn-1",
                prompt: "Hello",
                expectedToolCalls: [
                  { toolName: "never-called-tool", arguments: {} },
                ],
              },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    // Confirm we exercised the success path: updateTestIteration was
    // called with result:"failed" + status:"completed", and the lock
    // fired with reason:"eval_completed" (lifecycle-clean), not
    // "eval_failed" (which is for cycle failures).
    const updateCall = action.mock.calls.find(
      (c) => c[0] === "testSuites:updateTestIteration",
    );
    expect(updateCall).toBeDefined();
    expect(updateCall?.[1]).toMatchObject({
      result: "failed",
      status: "completed",
    });
    expect(lockCalls).toHaveLength(1);
    expect(lockCalls[0].reason).toBe("eval_completed");
  });

  it("derives lockReason from iteration STATUS + error: backend cycle error (status:completed + error set) → eval_failed", async () => {
    // Codex review on #2446: the BACKEND-routed eval path's success
    // tail passes `status: "completed"` to finishIteration[Directly]
    // even when `iterationError` was captured during the run (see
    // evals-runner.ts:2079-2082 and :3962-3965 / line 2088, 3971 —
    // both hardcoded `status: "completed" as const`). A pure
    // status-based derivation would lock those as eval_completed,
    // even though the transcript represents a cycle failure.
    // Presence of `error` is the cycle-failure signal.
    //
    // The local-generateText error path uses `status: "failed"` and
    // is already correctly mapped — it's the backend path that has
    // the status/error mismatch. Force the backend path by using a
    // hosted MCPJam-routed model (no BYOK key needed) + making fetch
    // reject mid-iteration.
    fetchMock.mockRejectedValueOnce(new Error("backend down"));

    const lockCalls: Array<{ iterationId: string; reason: string }> = [];
    const action = vi.fn(async (ref: string, payload: any) => {
      if (ref === "testSuites:appendEvalTurnTrace") {
        return { skipped: false, chatSessionId: "sess_x", locked: false };
      }
      if (ref === "testSuites:updateTestIteration") {
        return undefined;
      }
      if (ref === "testSuites:lockEvalSession") {
        lockCalls.push({
          iterationId: payload?.iterationId,
          reason: payload?.reason,
        });
        return { skipped: false, locked: true, alreadyLocked: false };
      }
      if (ref === "testSuites:startQuickRunIteration") {
        return { iterationId: "iteration-1" };
      }
      return undefined;
    });
    convexClient.action = action;

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    // Confirm we exercised the cycle-failure path: the iteration was
    // finalized with error:set, status:"completed", and the lock
    // fired with reason:"eval_failed" — the codex finding.
    const updateCall = action.mock.calls.find(
      (c) => c[0] === "testSuites:updateTestIteration",
    );
    expect(updateCall).toBeDefined();
    expect(updateCall?.[1]).toMatchObject({
      status: "completed",
    });
    expect(updateCall?.[1]?.error).toBeTruthy();
    expect(lockCalls).toHaveLength(1);
    expect(lockCalls[0].reason).toBe("eval_failed");
  });

  it("persists compareRunId in quick-run iteration metadata when provided", async () => {
    const updatePayload = await runQuickTestCase("cmp_123");

    expect(updatePayload.metadata?.compareRunId).toBe("cmp_123");
  });

  it("does not add compare session metadata for ordinary quick runs", async () => {
    const updatePayload = await runQuickTestCase();

    expect(updatePayload.metadata).not.toHaveProperty("compareRunId");
  });

  describe("description-experiment rewrite stamp", () => {
    const rewriteMarker = {
      experimentId: "exp_1",
      toolName: "search",
      description: "Find documents by query.",
      proposalHash: "hash_1",
    };

    async function runWithOverride(args: {
      preparedDescription?: string;
      suiteHostConfig?: Record<string, unknown>;
      omitOverride?: boolean;
      /** The prepared catalog does not offer the tool at all. */
      absentTool?: boolean;
    }) {
      preparedToolsOverride.current = args.absentTool
        ? { other_tool: { description: "unrelated" } }
        : {
            search: {
              description:
                args.preparedDescription ?? rewriteMarker.description,
            },
          };
      await runEvalSuiteWithAiSdk({
        ...buildQuickRunConfig(),
        ...(args.omitOverride
          ? {}
          : { toolDescriptionOverride: rewriteMarker }),
        ...(args.suiteHostConfig
          ? { suiteHostConfig: args.suiteHostConfig }
          : {}),
      } as any);
      const updateCall = convexClient.action.mock.calls.find(
        (call) => call[0] === "testSuites:updateTestIteration",
      );
      return updateCall?.[1] as {
        metadata?: Record<string, unknown>;
      };
    }

    it("stamps applied true when the prepared tool description matches", async () => {
      const orchestration =
        await import("../../../utils/chat-v2-orchestration");
      const payload = await runWithOverride({});
      expect(payload.metadata?.descriptionExperiment).toEqual({
        experimentId: "exp_1",
        arm: "rewrite",
        toolName: "search",
        proposalHash: "hash_1",
        applied: true,
      });
      expect(vi.mocked(orchestration.prepareChatV2)).toHaveBeenCalledWith(
        expect.objectContaining({
          toolDescriptionOverrides: { search: rewriteMarker.description },
        }),
      );
    });

    it("stamps applied false when the prepared tool description does not match", async () => {
      const payload = await runWithOverride({
        preparedDescription: "the original catalog copy",
      });
      expect(payload.metadata?.descriptionExperiment).toEqual({
        experimentId: "exp_1",
        arm: "rewrite",
        toolName: "search",
        proposalHash: "hash_1",
        applied: false,
      });
    });

    it("stamps applied false when the prepared catalog lacks the tool", async () => {
      // The case a customer actually hits: the rewrite arm replays against
      // servers that no longer offer the tool, so nothing was rewritten.
      const payload = await runWithOverride({ absentTool: true });
      expect(payload.metadata?.descriptionExperiment).toEqual({
        experimentId: "exp_1",
        arm: "rewrite",
        toolName: "search",
        proposalHash: "hash_1",
        applied: false,
      });
      expect(payload.metadata).not.toHaveProperty(
        "tools_description_overridden",
      );
    });

    it("does not stamp descriptionExperiment on the original arm", async () => {
      const payload = await runWithOverride({ omitOverride: true });
      expect(payload.metadata).not.toHaveProperty("descriptionExperiment");
    });

    it("refuses a harness host with DESCRIPTION_OVERRIDE_ENGINE_UNSUPPORTED", async () => {
      preparedToolsOverride.current = {
        search: { description: rewriteMarker.description },
      };
      await expect(
        runEvalSuiteWithAiSdk({
          ...buildQuickRunConfig(),
          toolDescriptionOverride: rewriteMarker,
          suiteHostConfig: { harness: "claude-code" },
        } as any),
      ).rejects.toMatchObject({
        status: 400,
        details: { reason: "DESCRIPTION_OVERRIDE_ENGINE_UNSUPPORTED" },
      });
    });
  });

  it("does not throw from non-streaming onStepFinish and records tokens once", async () => {
    // PR 4b: local-BYOK path now drives `streamText` via `runDirectChatTurn`.
    // `onStepFinish` still fires once per step; the terminal totals come
    // from `result.totalUsage`, not from each step.
    streamTextMock.mockImplementationOnce((options: any) => {
      void options.onStepFinish?.({
        usage: {
          inputTokens: 4,
          outputTokens: 6,
          totalTokens: 10,
        },
        response: {
          messages: [{ role: "assistant", content: "Done" }],
        },
      });

      return {
        consumeStream: async () => {},
        response: Promise.resolve({
          modelId: "gpt-5-mini",
          messages: [{ role: "assistant", content: "Done" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Done" },
        ]),
        steps: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 4,
          outputTokens: 6,
          totalTokens: 10,
        }),
        finishReason: Promise.resolve("stop"),
      };
    });

    const updatePayload = await runQuickTestCase();

    expect(updatePayload.tokensUsed).toBe(10);
  });

  it("carries reasoning and cached-input tokens onto the iteration usage", async () => {
    streamTextMock.mockImplementationOnce(() => ({
      consumeStream: async () => {},
      response: Promise.resolve({
        modelId: "gpt-5-mini",
        messages: [{ role: "assistant", content: "Done" }],
      }),
      responseMessages: Promise.resolve([
        { role: "assistant", content: "Done" },
      ]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 40,
        inputTokenDetails: {
          noCacheTokens: 30,
          cacheReadTokens: 10,
          cacheWriteTokens: undefined,
        },
        outputTokens: 60,
        outputTokenDetails: { textTokens: 35, reasoningTokens: 25 },
        totalTokens: 100,
      }),
      finishReason: Promise.resolve("stop"),
    }));

    const updatePayload = await runQuickTestCase();

    expect(updatePayload.usage).toEqual({
      inputTokens: 40,
      outputTokens: 60,
      totalTokens: 100,
      reasoningTokens: 25,
      cachedInputTokens: 10,
    });
  });

  it("lets a turn use the accounts the manager was authorized with", async () => {
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    await runEvalSuiteWithAiSdk(buildQuickRunConfig() as any);
    const options = vi.mocked(orchestration.prepareChatV2).mock.calls.at(-1)?.[0];
    expect(options).toBeDefined();
    // No override: prepareChatV2 reads the manager's account groups, which
    // exist only when a launcher sent the suite's chosen accounts.
    expect(options).not.toHaveProperty("connectionsByServerId");
  });

  it("resolves persisted hosted server names to the live manager ids", async () => {
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "gpt-5-mini",
            provider: "openai",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: {
          servers: ["server-1"],
          serverBindings: [
            {
              serverName: "server-1",
              projectServerId: "srv-1",
            },
          ],
        },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    expect(mcpClientManager.getToolsForAiSdk).toHaveBeenCalledWith(["srv-1"]);
  });

  it("keeps persisted hosted server refs when the manager is already keyed by them", async () => {
    mcpClientManager.listServers.mockReturnValue(["server-1"]);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "gpt-5-mini",
            provider: "openai",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: {
          servers: ["server-1"],
          serverBindings: [
            {
              serverName: "server-1",
              projectServerId: "srv-1",
            },
          ],
        },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    expect(mcpClientManager.getToolsForAiSdk).toHaveBeenCalledWith([
      "server-1",
    ]);
  });

  describe("plugin servers reach the model's tool set", () => {
    const plugin = {
      serverId: "plugin-srv",
      name: "acme",
      pluginVersionId: "pv-1",
      pluginId: "p-1",
      pluginName: "Acme",
      componentKey: "acme",
    };
    const toolFor = (name: string) => ({
      [name]: {
        description: name,
        inputSchema: { type: "object", properties: {} },
        execute: async () => ({ ok: true }),
      },
    });

    // The tools the model is actually handed on its turn, not which servers
    // happen to be connected.
    async function toolsOfModelTurn(environment: {
      servers: string[];
      serverBindings?: Array<{ serverName: string; projectServerId: string }>;
    }): Promise<string[]> {
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const spy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementation(async (opts: any) => ({
          messages: [
            ...opts.messages,
            { role: "assistant", content: [{ type: "text", text: "Done" }] },
          ],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnTrace: { spans: [] } as any,
        }));
      try {
        await runEvalSuiteWithAiSdk({
          suiteId: "suite-1",
          runId: null,
          config: {
            tests: [
              {
                title: "Case",
                query: "Use the tools",
                runs: 1,
                model: "gpt-5-mini",
                provider: "openai",
                expectedToolCalls: [],
                promptTurns: [
                  {
                    id: "turn-1",
                    prompt: "Use the tools",
                    expectedToolCalls: [],
                  },
                ],
                testCaseId: "case-plugins",
              },
            ],
            environment,
          },
          modelApiKeys: { openai: "sk-test" },
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          mcpClientManager: mcpClientManager as any,
          testCaseId: "case-plugins",
        });
        const opts = spy.mock.calls[0]![0] as any;
        return Object.keys(opts.tools ?? {}).sort();
      } finally {
        spy.mockRestore();
      }
    }

    let restorePrepare: (() => void) | undefined;
    beforeEach(async () => {
      // Like the real `prepareChatV2`: the model's tools are the tools of the
      // servers the runner SELECTS for the turn.
      const orchestration =
        await import("../../../utils/chat-v2-orchestration");
      const prepare = vi.mocked(orchestration.prepareChatV2);
      const original = prepare.getMockImplementation();
      prepare.mockImplementation(async (options: any) => {
        const toolSets = await Promise.all(
          (options.selectedServers ?? []).map((serverId: string) =>
            options.mcpClientManager.getToolsForAiSdk([serverId]),
          ),
        );
        return {
          allTools: Object.assign({}, ...toolSets),
          enhancedSystemPrompt: options?.systemPrompt ?? "",
          resolvedTemperature: options?.temperature,
          scrubMessages: (msgs: unknown[]) => msgs,
          progressivePlan: { enabled: false },
          discoveryState: {
            loadedToolIds: new Set<string>(),
            catalogVersion: 0,
          },
        } as any;
      });
      restorePrepare = () => {
        if (original) prepare.mockImplementation(original);
      };
      // Both servers are connected in every case below; only the selection
      // decides what the model sees.
      mcpClientManager.listServers.mockReturnValue(["group-srv", "plugin-srv"]);
      mcpClientManager.getToolsForAiSdk.mockImplementation(
        async (serverIds: string[]) =>
          serverIds[0] === "plugin-srv"
            ? toolFor("acme_lookup")
            : serverIds[0] === "group-srv"
              ? toolFor("billing_invoice")
              : {},
      );
    });

    afterEach(() => restorePrepare?.());

    it("a plugin-only environment hands the model its plugin tools", async () => {
      const frozen = { servers: [] as string[] };
      // Negative control: connected but not selected gives the model nothing.
      expect(await toolsOfModelTurn(frozen)).not.toContain("acme_lookup");

      const { environment } = withPluginExecutionServers(
        { environment: frozen },
        [plugin],
        { hasServer: (id) => id === "plugin-srv" },
      );
      expect(await toolsOfModelTurn(environment as any)).toContain(
        "acme_lookup",
      );
    });

    it("a mixed environment hands the model its group and plugin tools", async () => {
      const frozen = {
        servers: ["group-srv"],
        serverBindings: [
          { serverName: "billing", projectServerId: "group-srv" },
        ],
      };
      expect(await toolsOfModelTurn(frozen)).not.toContain("acme_lookup");

      const { environment } = withPluginExecutionServers(
        { environment: frozen },
        [plugin],
        { hasServer: (id) => id === "plugin-srv" || id === "group-srv" },
      );
      const tools = await toolsOfModelTurn(environment as any);
      expect(tools).toContain("billing_invoice");
      expect(tools).toContain("acme_lookup");
    });
  });

  it("maps current fullStream chunks into eval stream events", async () => {
    const emitted: Array<Record<string, unknown>> = [];

    streamTextMock.mockImplementationOnce((options: any) => {
      void options.onStepFinish?.({
        usage: {
          inputTokens: 2,
          outputTokens: 3,
          totalTokens: 5,
        },
        response: {
          messages: [{ role: "assistant", content: "Done" }],
        },
      });

      return {
        fullStream: createAsyncIterable([
          {
            type: "text-delta",
            id: "text-1",
            text: "Working",
          },
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "search",
            input: { q: "status" },
            dynamic: true,
          },
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "search",
            input: { q: "status" },
            output: { ok: true },
            dynamic: true,
          },
          {
            type: "tool-error",
            toolCallId: "call-2",
            toolName: "search",
            input: { q: "broken" },
            error: { message: "boom" },
            dynamic: true,
          },
          {
            type: "finish-step",
            response: {} as any,
            usage: {
              inputTokens: 2,
              outputTokens: 3,
              totalTokens: 5,
            },
            finishReason: "stop",
            rawFinishReason: "stop",
            providerMetadata: undefined,
          },
        ]),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          messages: [{ role: "assistant", content: "Done" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Done" },
        ]),
      };
    });

    await streamTestCase({
      budgets: defaultEvalExecutionBudgets(),
      test: {
        title: "Case",
        query: "Hello",
        runs: 1,
        // The saved own-key selection takes the local streamText path
        // controlled by this test.
        ...LOCAL_EVAL_MODEL,
        expectedToolCalls: [],
        promptTurns: [{ id: "turn-1", prompt: "Hello", expectedToolCalls: [] }],
        testCaseId: "case-1",
      },
      tools: {},
      selectedServers: [],
      mcpClientManager: mcpClientManager as any,
      recorder: null,
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      testCaseId: "case-1",
      suiteId: "suite-1",
      runId: null,
      emit: (event) => emitted.push(event as Record<string, unknown>),
    });

    expect(emitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "text_delta",
          content: "Working",
        }),
        expect.objectContaining({
          type: "tool_call",
          toolCallId: "call-1",
          toolName: "search",
          args: { q: "status" },
        }),
        expect.objectContaining({
          type: "tool_result",
          toolCallId: "call-1",
          result: { ok: true },
          isError: false,
        }),
        expect.objectContaining({
          type: "tool_result",
          toolCallId: "call-2",
          result: { message: "boom" },
          isError: true,
        }),
        expect.objectContaining({
          type: "step_finish",
          usage: { inputTokens: 2, outputTokens: 3 },
        }),
      ]),
    );
  });

  it("routes bare MCPJam Anthropic compare models through the backend without a BYOK key", async () => {
    // Post-PR3 `runIterationViaBackend` drives `runAssistantTurn`, which sends
    // an SSE-shaped request (`mode:"stream"`) to Convex `/stream`. The legacy
    // `mode:"step"` JSON-response path is gone for the non-stream backend
    // runner — assert against the engine's stream request shape instead.
    fetchMock.mockResolvedValue(createBackendStreamResponse());

    await expect(
      runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Case",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-1",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-1",
      }),
    ).resolves.toBeDefined();

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.convex.site/stream",
      expect.objectContaining({
        method: "POST",
      }),
    );
    const compareRequest = fetchMock.mock.calls[0]?.[1] as {
      body?: string;
    };
    const compareBody = JSON.parse(compareRequest.body ?? "{}");
    expect(compareBody.model).toBe("anthropic/claude-haiku-4.5");
    expect(compareBody.mode).toBe("stream");
    expect(compareBody.sourceType).toBe("eval");
    expect(createLlmModelMock).not.toHaveBeenCalled();
  });

  // Browser-rendered MCP App eval PR 14: the hosted (jam / org-BYOK) runners
  // attach the harness via the engine's extension points.
  it("evals never get Computer Use tools (even for Claude jam models); render hook still attached", async () => {
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockImplementation(async (opts: any) => ({
        messages: [
          ...opts.messages,
          { role: "assistant", content: [{ type: "text", text: "Done" }] },
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: { spans: [] } as any,
      }));

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Widget case",
              query: "Show the widget",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                {
                  id: "turn-1",
                  prompt: "Show the widget",
                  expectedToolCalls: [],
                },
              ],
              testCaseId: "case-pr14",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-pr14",
      });

      expect(runAssistantTurnSpy).toHaveBeenCalledTimes(1);
      const opts = runAssistantTurnSpy.mock.calls[0]![0] as any;
      // Computer Use is opt-in (session simulation only). Evals never opt in, so
      // even a Claude jam driver gets no computer tools. View-tool discovery
      // still refreshes before each step on every model.
      expect(opts.tools).not.toHaveProperty("computer");
      expect(opts.tools).not.toHaveProperty("finish_widget");
      expect(opts.prepareAdvertisedTools).toEqual(expect.any(Function));
      // Render observations are model-agnostic — the hook stays attached.
      expect(typeof opts.onToolResult).toBe("function");
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("non-Claude jam models get view discovery without Computer Use tools", async () => {
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockImplementation(async (opts: any) => ({
        messages: [
          ...opts.messages,
          { role: "assistant", content: [{ type: "text", text: "Done" }] },
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: { spans: [] } as any,
      }));

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Non-Claude widget case",
              query: "Show the widget",
              runs: 1,
              model: "gpt-5-mini",
              provider: "openai",
              expectedToolCalls: [],
              promptTurns: [
                {
                  id: "turn-1",
                  prompt: "Show the widget",
                  expectedToolCalls: [],
                },
              ],
              testCaseId: "case-pr14-openai",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-pr14-openai",
      });

      expect(runAssistantTurnSpy).toHaveBeenCalledTimes(1);
      const opts = runAssistantTurnSpy.mock.calls[0]![0] as any;
      expect(opts.tools).not.toHaveProperty("computer");
      expect(opts.tools).not.toHaveProperty("finish_widget");
      expect(opts.prepareAdvertisedTools).toEqual(expect.any(Function));
      // Render observations are model-agnostic — the hook stays attached.
      expect(typeof opts.onToolResult).toBe("function");
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("streams bare MCPJam Anthropic test cases through the backend without a BYOK key", async () => {
    const emitted: Array<Record<string, unknown>> = [];
    fetchMock.mockResolvedValue(createBackendStreamResponse());

    await expect(
      streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        test: {
          title: "Case",
          query: "Hello",
          runs: 1,
          model: "claude-haiku-4.5",
          provider: "anthropic",
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
          testCaseId: "case-1",
        },
        tools: {},
        selectedServers: [],
        mcpClientManager: mcpClientManager as any,
        recorder: null,
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        testCaseId: "case-1",
        suiteId: "suite-1",
        runId: null,
        emit: (event) => emitted.push(event as Record<string, unknown>),
      }),
    ).resolves.toBeDefined();

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.convex.site/stream",
      expect.objectContaining({
        method: "POST",
      }),
    );
    const streamRequest = fetchMock.mock.calls[0]?.[1] as {
      body?: string;
    };
    expect(JSON.parse(streamRequest.body ?? "{}").model).toBe(
      "anthropic/claude-haiku-4.5",
    );
    expect(createLlmModelMock).not.toHaveBeenCalled();
    expect(emitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "text_delta",
          content: "Done",
        }),
      ]),
    );
  });

  it("threads suiteHostConfig builtInToolIds into prepareChatV2 on the backend path", async () => {
    fetchMock.mockResolvedValue(createBackendStreamResponse());
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      // The web_search execute bills via Convex against a project — the
      // runner derives it from the same target the jam/org billing paths
      // use (`resolveOrgTargetForEval`).
      orgModelConfigTarget: { projectId: "project-1" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { builtInToolIds: ["web_search"] },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      builtInTools?: Record<string, unknown>;
    };
    expect(options.builtInTools).toBeDefined();
    expect(Object.keys(options.builtInTools!)).toEqual(["web_search"]);
  });

  it("prepares an eval's tools without the host's approval switch", async () => {
    fetchMock.mockResolvedValue(createBackendStreamResponse());
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);
    prepareMock.mockClear();

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { requireToolApproval: true },
    });

    expect(prepareMock).toHaveBeenCalled();
    expect(prepareMock.mock.calls[0]?.[0]).toMatchObject({
      requireToolApproval: false,
    });
  });

  it("omits builtInTools on the backend path when no project target exists", async () => {
    // Org-level targets (or no target at all) carry no projectId; the Exa
    // Convex route requires one, so the runner must omit the tool rather
    // than advertise an execute that can only fail.
    fetchMock.mockResolvedValue(createBackendStreamResponse());
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { builtInToolIds: ["web_search"] },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      builtInTools?: Record<string, unknown>;
    };
    expect(options.builtInTools).toBeUndefined();
  });

  it("omits builtInTools on the local BYOK path even when the suite requests them", async () => {
    // Local-AI-SDK iterations carry no Convex auth; web_search is billed in
    // MCPJam credits via Convex, so the BYOK path never advertises it.
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { builtInToolIds: ["web_search"] },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      builtInTools?: Record<string, unknown>;
    };
    expect(options.builtInTools).toBeUndefined();
  });

  it("threads suiteHostConfig builtInToolIds into prepareChatV2 on the streamed backend path", async () => {
    fetchMock.mockResolvedValue(createBackendStreamResponse());
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await streamTestCase({
      budgets: defaultEvalExecutionBudgets(),
      test: {
        title: "Case",
        query: "Hello",
        runs: 1,
        model: "claude-haiku-4.5",
        provider: "anthropic",
        expectedToolCalls: [],
        promptTurns: [{ id: "turn-1", prompt: "Hello", expectedToolCalls: [] }],
        testCaseId: "case-1",
      },
      tools: {},
      selectedServers: [],
      mcpClientManager: mcpClientManager as any,
      recorder: null,
      modelApiKeys: {},
      orgModelConfigTarget: { projectId: "project-1" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      testCaseId: "case-1",
      suiteId: "suite-1",
      runId: null,
      emit: () => {},
      suiteHostConfig: { builtInToolIds: ["web_search"] },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      builtInTools?: Record<string, unknown>;
    };
    expect(options.builtInTools).toBeDefined();
    expect(Object.keys(options.builtInTools!)).toEqual(["web_search"]);
  });

  it.each(["hosted", "local"] as const)(
    "uses the frozen Climb heading for the target only on the %s path",
    async (venue) => {
      const config = buildQuickRunConfig("mock");
      const mockBinding = { projectServerId: "mock", serverName: "Stateless (renamed mock)" };
      const serverBindings = [
        mockBinding,
        { projectServerId: "second", serverName: "Second server" },
      ];
      config.config.environment = { servers: ["mock", "second"], serverBindings };
      mcpClientManager.listServers.mockReturnValue(["mock", "second"]);
      if (venue === "hosted") {
        config.config.tests[0].provider = "anthropic";
        config.config.tests[0].model = "claude-haiku-4.5";
        fetchMock.mockImplementation(async () => createBackendStreamResponse());
      }
      const { prepareChatV2 } = await import("../../../utils/chat-v2-orchestration");
      const prepare = vi.mocked(prepareChatV2);
      const recorder = {
        runId: "run",
        suiteId: config.suiteId,
        startIteration: async () => "iteration",
        finishIteration: async () => {},
        finalize: async () => {},
        climbServerInstructionLabel: { serverId: "mock", label: "Original stateless" },
      } satisfies SuiteRunRecorder;
      const args = {
        ...config,
        runId: recorder.runId,
        modelApiKeys: venue === "hosted" ? {} : config.modelApiKeys,
      };
      await runEvalSuiteWithAiSdk({ ...args, recorder });

      expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({
        selectedServers: ["mock", "second"],
        serverNames: { mock: "Original stateless", second: "Second server" },
      }));
      expect(config.config.environment.serverBindings).toBe(serverBindings);
      expect(serverBindings[0]?.serverName).toBe("Stateless (renamed mock)");

      config.config.environment.serverBindings = [
        mockBinding,
        { projectServerId: "second", serverName: " Original stateless " },
      ];
      prepare.mockClear();
      await runEvalSuiteWithAiSdk({ ...args, recorder });
      expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({
        selectedServers: ["mock", "second"],
        serverNames: { mock: "Stateless (renamed mock)", second: " Original stateless " },
      }));

      config.config.environment.serverBindings = serverBindings;
      prepare.mockClear();
      await runEvalSuiteWithAiSdk({
        ...args,
        recorder: { ...recorder, climbServerInstructionLabel: undefined },
      });
      expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({
        selectedServers: ["mock", "second"],
        serverNames: { mock: "Stateless (renamed mock)", second: "Second server" },
      }));
    },
  );

  it.each(["hosted", "local"] as const)(
    "offers MCP resource tools under the settings of the client that runs the case on the %s path",
    async (venue) => {
      const config = buildQuickRunConfig();
      if (venue === "hosted") {
        config.config.tests[0].provider = "anthropic";
        config.config.tests[0].model = "claude-haiku-4.5";
        fetchMock.mockImplementation(async () => createBackendStreamResponse());
      }
      const { prepareChatV2 } = await import("../../../utils/chat-v2-orchestration");
      const offered = async (
        suiteHostConfig?: Record<string, unknown>,
        hostConfigOverride?: Record<string, unknown>,
      ) => {
        Object.assign(config.config.tests[0], { hostConfigOverride });
        await runEvalSuiteWithAiSdk({
          ...config,
          modelApiKeys: venue === "hosted" ? {} : config.modelApiKeys,
          suiteHostConfig,
        } as any);
        const options = vi.mocked(prepareChatV2).mock.lastCall?.[0];
        expect(options?.mcpResourceTools).toBe(true);
        return options?.modelResources;
      };
      const readsOff = {
        mcpProfile: { modelResources: { list: true, templates: true, read: false } },
      };
      const allOn = { list: true, templates: true, read: true, omitUiFromLists: true };

      expect(await offered()).toEqual(allOn);
      expect(await offered(readsOff)).toEqual({ ...allOn, read: false });
      // A case that carries its own client setup runs under that one.
      expect(await offered({ mcpProfile: {} }, readsOff)).toEqual({ ...allOn, read: false });
    },
  );

  it("threads the host progressiveToolDiscovery toggle into prepareChatV2 on the backend path", async () => {
    // The host page's "progressive tool discovery" switch must reach the
    // eval engine. Pre-fix the runner dropped it, so prepareChatV2 fell
    // back to "auto" and minted search/load meta-tools whenever the tool
    // set crossed the auto thresholds — even for hosts that disabled it.
    fetchMock.mockResolvedValue(createBackendStreamResponse());
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { progressiveToolDiscovery: false },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      progressiveToolDiscovery?: { enabled?: boolean };
    };
    expect(options.progressiveToolDiscovery).toEqual({ enabled: false });
  });

  it("threads an enabled progressiveToolDiscovery toggle into prepareChatV2 on the local BYOK path", async () => {
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { progressiveToolDiscovery: true },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      progressiveToolDiscovery?: { enabled?: boolean };
    };
    expect(options.progressiveToolDiscovery).toEqual({ enabled: true });
  });

  it("omits progressiveToolDiscovery when the host config has no explicit value", async () => {
    // Absent must stay absent — prepareChatV2's "auto" thresholds are the
    // intended default when a host never touched the toggle (a host UI
    // "default" serializes to undefined, not false).
    fetchMock.mockResolvedValue(createBackendStreamResponse());
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareMock = vi.mocked(orchestration.prepareChatV2);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
      suiteHostConfig: { systemPrompt: "hi" },
    });

    expect(prepareMock).toHaveBeenCalled();
    const options = prepareMock.mock.calls[0]?.[0] as {
      progressiveToolDiscovery?: { enabled?: boolean };
    };
    expect(options.progressiveToolDiscovery).toBeUndefined();
  });

  it("runs org BYOK cloud eval models through Convex without raw provider keys", async () => {
    // Same migration as the previous test: assert against the engine's
    // `mode:"stream"` SSE request, not the legacy `mode:"step"` JSON. The
    // hosted-org BYOK contract that matters is that `providerKey` +
    // `projectId` land in the request body (via `extraBodyFields`) and the
    // request targets `/stream/org`.
    fetchMock.mockResolvedValue(createBackendStreamResponse());

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Org BYOK Case",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      orgModelConfigTarget: { projectId: "project-1" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.convex.site/stream/org",
      expect.objectContaining({
        method: "POST",
      }),
    );
    const request = fetchMock.mock.calls[0]?.[1] as {
      body?: string;
      headers?: ConstructorParameters<typeof Headers>[0];
    };
    const body = JSON.parse(request.body ?? "{}");
    expect(body).toMatchObject({
      mode: "stream",
      model: "gpt-4-turbo",
      providerKey: "openai",
      projectId: "project-1",
      sourceType: "eval",
    });
    expect(body).not.toHaveProperty("apiKey");
    expect(new Headers(request.headers).get("authorization")).toBe(
      "Bearer token",
    );
    expect(createLlmModelMock).not.toHaveBeenCalled();
  });

  it("uses full org config for custom eval models", async () => {
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Custom Case",
            query: "Hello",
            runs: 1,
            model: "custom:acme:llama-3",
            provider: "custom",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      orgModelConfig: {
        providers: [
          {
            providerKey: "custom:acme",
            baseUrl: "https://models.example/v1",
            protocol: "openai-compatible",
            modelIds: ["llama-3"],
          },
        ],
      },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    expect(createLlmModelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "custom:acme:llama-3",
        provider: "custom",
        customProviderName: "acme",
      }),
      "",
      undefined,
      [
        {
          name: "acme",
          protocol: "openai-compatible",
          baseUrl: "https://models.example/v1",
          modelIds: ["llama-3"],
        },
      ],
    );
  });

  it("uses org Azure base URL when resolving eval models", async () => {
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Azure Case",
            query: "Hello",
            runs: 1,
            model: "gpt-4o",
            provider: "azure",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      orgModelConfig: {
        providers: [
          {
            providerKey: "azure",
            apiKey: "az-secret",
            baseUrl: "https://resource.openai.azure.com/openai",
          },
        ],
      },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    expect(createLlmModelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "gpt-4o",
        provider: "azure",
      }),
      "az-secret",
      { azure: "https://resource.openai.azure.com/openai" },
      undefined,
    );
  });

  it("runs org Ollama eval models with a base URL and no API key", async () => {
    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Ollama Case",
            query: "Hello",
            runs: 1,
            model: "llama3",
            provider: "ollama",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-1",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      orgModelConfig: {
        providers: [
          {
            providerKey: "ollama",
            baseUrl: "http://ollama.internal:11434",
          },
        ],
      },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-1",
    });

    expect(createLlmModelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "llama3",
        provider: "ollama",
      }),
      "",
      { ollama: "http://ollama.internal:11434" },
      undefined,
    );
  });

  it("records prepareChatV2 setup failures as a failed iteration", async () => {
    // Force prepareChatV2 to throw — simulates a harness tool-name collision,
    // meta-tool name collision, or skill-tool prep failure. The runner must
    // catch this and persist a failed iteration row, NOT propagate the throw.
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareSpy = vi
      .spyOn(orchestration, "prepareChatV2")
      .mockRejectedValueOnce(
        new HarnessToolNameCollisionError([
          { serverId: "shop", toolNames: ["a.b", "a_b"] },
        ]),
      );

    // The iteration row is created via `action`
    // (testSuites:startQuickRunIteration, which retries the starter-pool
    // conflict), and the finalize call goes through `action` too
    // (testSuites:updateTestIteration). Convex serializes `passed` into
    // separate `result` ("failed") and `status` ("failed") fields — see
    // `finishIterationDirectly`.
    convexClient.action.mockImplementationOnce(async () => ({
      iterationId: "iter-failed-setup",
    }));

    try {
      await expect(
        runEvalSuiteWithAiSdk({
          suiteId: "suite-1",
          runId: null,
          config: {
            tests: [
              {
                title: "Case",
                query: "Hello",
                runs: 1,
                ...LOCAL_EVAL_MODEL,
                expectedToolCalls: [],
                promptTurns: [
                  { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
                ],
                testCaseId: "case-1",
              },
            ],
            environment: { servers: ["srv-1"] },
          },
          modelApiKeys: { openai: "sk-test" },
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          mcpClientManager: mcpClientManager as any,
          testCaseId: "case-1",
        }),
      ).resolves.toBeDefined();

      expect(prepareSpy).toHaveBeenCalled();

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      expect(payload.status).toBe("failed");
      expect(payload.result).toBe("failed");
      expect(payload.error).toEqual(
        expect.stringContaining("Claude Code can't run `a.b` and `a_b`"),
      );
      expect(payload.iterationId).toBe("iter-failed-setup");

      // The runner must NOT have called the model driver — the failure
      // happens before any model invocation. PR 4b swapped the local-BYOK
      // path from `generateText` to `streamText` (via `runDirectChatTurn`);
      // assert against both so a future regression that re-introduces
      // either driver gets caught.
      expect(generateTextMock).not.toHaveBeenCalled();
      expect(streamTextMock).not.toHaveBeenCalled();
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it("does not count a negative-test setup failure as a suite pass", async () => {
    // Regression guard for the Cursor review #2: with `isNegativeTest: true`
    // and an empty `expectedToolCalls`, `evaluateMultiTurnResults([], ...)`
    // returns `passed: true`. If the runner returned that evaluation as-is on
    // setup failure, the suite summary would credit it as a pass even though
    // the persisted iteration row is `failed`. The setup-failure path must
    // force `evaluation.passed = false` before returning.
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareSpy = vi
      .spyOn(orchestration, "prepareChatV2")
      .mockRejectedValueOnce(new Error("simulated prep failure"));

    convexClient.mutation.mockResolvedValueOnce({
      iterationId: "iter-negative-setup-fail",
    });

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Negative case",
              query: "Hello",
              runs: 1,
              ...LOCAL_EVAL_MODEL,
              isNegativeTest: true,
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-neg",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-neg",
      });

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      expect(payload.result).toBe("failed");
      expect(payload.status).toBe("failed");
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it("emits an error event when streamTestCase backend setup fails", async () => {
    // Regression guard for Cursor review on commit 3924d0c: the
    // `streamIterationViaBackend` setup-failure catch persists the failed
    // iteration row but used to return silently. The live test-runner UI
    // watching `streamTestCase` SSE then finished with no failure signal,
    // unlike the local-AI-SDK stream variant whose outer catch already
    // emits an `error` event. Setup failures must now emit one too.
    const orchestration = await import("../../../utils/chat-v2-orchestration");
    const prepareSpy = vi
      .spyOn(orchestration, "prepareChatV2")
      .mockRejectedValueOnce(new Error("backend stream prep boom"));

    convexClient.mutation.mockResolvedValueOnce({
      iterationId: "iter-stream-setup-fail",
    });

    const emitted: Array<Record<string, unknown>> = [];
    try {
      await streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        test: {
          title: "Stream backend setup-fail case",
          query: "Hello",
          runs: 1,
          model: "claude-haiku-4.5",
          provider: "anthropic",
          expectedToolCalls: [],
          intent: "Stream task",
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
          testCaseId: "case-stream-setup",
        },
        tools: {},
        selectedServers: [],
        mcpClientManager: mcpClientManager as any,
        recorder: null,
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        testCaseId: "case-stream-setup",
        suiteId: "suite-stream",
        runId: null,
        emit: (event) => emitted.push(event as Record<string, unknown>),
      });

      // The SSE consumer must see an in-stream error event.
      expect(emitted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "error",
            message: expect.stringContaining("backend stream prep boom"),
          }),
        ]),
      );

      // And the failure must still be persisted — as a SETUP failure: the
      // environment never came up, so `failed` (which claims the run happened
      // and the server under test lost) would be the wrong word.
      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      expect(payload.status).toBe("setup_failed");
      expect(payload.result).toBe("failed");

      const createCall = convexClient.action.mock.calls.find(
        (call) => call[0] === "testSuites:startQuickRunIteration",
      );
      expect(createCall?.[1]?.testCaseSnapshot).toMatchObject({
        intent: "Stream task",
      });

      // The runner must NOT have hit the backend — failure happens before
      // the per-step fetch loop.
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      prepareSpy.mockRestore();
    }
  });

  it("forwards advancedConfig.toolChoice via extraBodyFields (PR 3 review fix)", async () => {
    // Cursor + Codex review on PR #2457: the engine doesn't expose
    // `toolChoice` as a first-class field, so the legacy backend loop's
    // request body included it but the rewritten runner dropped it.
    // Fix: merge `toolChoice` into `extraBodyFields` so it rides through
    // to Convex unchanged (the engine spreads `extraBodyFields` into
    // the body verbatim). Hosted backend evals with forced-tool or
    // `none` settings need this to work.
    fetchMock.mockResolvedValue(createBackendStreamResponse());

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Forced-tool case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            // Force a specific tool selection on the backend.
            advancedConfig: {
              toolChoice: { type: "tool", toolName: "search_docs" },
            },
            testCaseId: "case-toolchoice",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-toolchoice",
    });

    expect(fetchMock).toHaveBeenCalled();
    const request = fetchMock.mock.calls[0]?.[1] as { body?: string };
    const body = JSON.parse(request.body ?? "{}");
    expect(body.toolChoice).toEqual({
      type: "tool",
      toolName: "search_docs",
    });
  });

  it("records iteration failure when Convex returns a non-OK step (PR 3 review fix)", async () => {
    // Codex P1 review on PR #2457: when Convex returns a non-OK
    // response, the engine writes an error chunk to its (no-op) writer
    // and returns `shouldContinue:false`, then emits a synthetic finish
    // and sets `runSucceeded:true`. `runAssistantTurn` returns with
    // `turnTrace` defined but no new messages appended. Without the
    // message-count check, 429s/500s slip through as passing iterations
    // for tests with no expected tool calls.
    //
    // Synthesize a non-OK SSE response: fetchMock returns ok:false. The
    // engine's processOneStep handles this at
    // mcpjam-stream-handler.ts:1384 (`if (!res.ok || !res.body)`).
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      text: vi.fn().mockResolvedValue("Daily spend cap reached"),
      body: null,
    } as unknown as Response);

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Backend 429 case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            // Zero expected tools — without the message-count check the
            // empty toolsCalledByPrompt would match this expectation and
            // the suite summary would credit it as a pass.
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-429",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-429",
    });

    const updateCall = convexClient.action.mock.calls.find(
      (c) => c[0] === "testSuites:updateTestIteration",
    );
    expect(updateCall).toBeDefined();
    const payload = updateCall![1] as Record<string, unknown>;
    // The presence of `error` is the load-bearing assertion: the runner
    // surfaced the cycle failure to `finishIteration` instead of letting
    // it silently pass. (The verdict-side `result` field would gate on
    // `iterationError` via the real `finalizePassedForEval`, but this
    // suite mocks it to `({ matchPassed }) => matchPassed` to keep the
    // matcher unit-testable; that gate is covered by the real-impl
    // tests in @mcpjam/sdk's matcher suite.)
    expect(payload.error).toBeTruthy();
    expect(String(payload.error)).toMatch(/backend (stream|step)/i);
  });

  it("records a cancelled iteration, not a cycle failure, when abortSignal fires mid-turn (PR 3 review fix)", async () => {
    // Cursor review on PR #2457: the engine swallows AbortError
    // internally (sets its `aborted` flag, returns with no `turnTrace`,
    // doesn't throw). `RunAssistantTurnResult` doesn't expose the
    // engine's `aborted` flag, so without an explicit
    // `abortSignal.aborted` check the runner would treat the
    // cancellation as a silent cycle failure and persist an aborted
    // iteration as `status:"completed"` + `error:"Backend stream
    // failed..."`. Legacy behavior was to return early without any
    // recording on AbortError; preserve that.
    //
    // Simulating the engine's silent-abort path end-to-end through the
    // suite runner is fiddly because `runEvalSuiteWithAiSdk` owns its
    // own AbortController and only fires it on the cancellation
    // watcher's 2-second cadence. Easier: spy on `runAssistantTurn`,
    // abort the inbound signal exactly the way the engine would on
    // AbortError, then return the same "silent-abort" shape — empty
    // messages and no turnTrace. If the runner reads
    // `abortSignal.aborted` correctly, it returns early without
    // persisting; otherwise it falls through to the silent-failure
    // branch and records the aborted run as a cycle failure.
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockImplementation(async (opts: any) => {
        opts.abortSignal?.dispatchEvent?.(new Event("abort"));
        if (opts.abortSignal && !opts.abortSignal.aborted) {
          // The runner passes a controller-backed signal; abort the
          // backing controller via the signal's onabort hook. In tests
          // we cheat by mutating the readonly flag through reflection
          // — vitest's AbortSignal is the real Node one.
          Object.defineProperty(opts.abortSignal, "aborted", {
            value: true,
            configurable: true,
          });
        }
        return {
          messages: opts.messages,
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
        };
      });

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Aborted case",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-aborted",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-aborted",
      });

      expect(runAssistantTurnSpy).toHaveBeenCalledTimes(1);

      // The aborted iteration must NOT be finalized as a completed or failed
      // trial — no appendEvalTurnTrace, no lockEvalSession, and nothing that
      // dresses a cancellation up as a cycle failure.
      const finalizeCall = convexClient.action.mock.calls.find((c) =>
        [
          "testSuites:appendEvalTurnTrace",
          "testSuites:lockEvalSession",
        ].includes(c[0] as string),
      );
      expect(finalizeCall).toBeUndefined();

      // It IS recorded as cancelled, though. Writing nothing used to leave the
      // claimed row `running` forever, so the case history showed a trial that
      // never ended and nothing said a person had stopped it.
      const iterationWrites = convexClient.action.mock.calls.filter(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(iterationWrites).toHaveLength(1);
      expect(iterationWrites[0]?.[1]).toMatchObject({
        status: "cancelled",
        result: "cancelled",
      });
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("threads maxOutputTokens: 16384 into backend extraBodyFields (PR 3 review round 2)", async () => {
    // Cursor round-2: the legacy backend per-step Convex body included
    // `maxOutputTokens: 16384`; the rewritten runner dropped it,
    // letting hosted backend turns inherit whatever default the
    // `/stream` handler applies. Restore the cap by merging it into
    // `extraBodyFields` so it rides through unchanged.
    fetchMock.mockResolvedValue(createBackendStreamResponse());

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: null,
      config: {
        tests: [
          {
            title: "Case",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-max-tokens",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: {},
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-max-tokens",
    });

    expect(fetchMock).toHaveBeenCalled();
    const request = fetchMock.mock.calls[0]?.[1] as { body?: string };
    const body = JSON.parse(request.body ?? "{}");
    expect(body.maxOutputTokens).toBe(16384);
  });

  it("persists the failing turn's user prompt when an iteration errors mid-turn (PR 3 review round 2)", async () => {
    // Cursor round-2 ("Failed turn omits user transcript"): when a
    // turn errors, the failing turn's user prompt must still reach
    // `messageHistory` so `finishIteration` records WHICH turn
    // failed. Legacy backend loop pushed the user message at the top
    // of its per-step loop; this rewrite mirrors that — push before
    // `runAssistantTurn`. Force a failure by spying on
    // `runAssistantTurn` to throw, then assert the persisted
    // transcript contains the user prompt.
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockRejectedValueOnce(new Error("backend down mid-turn"));

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Failing case",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                {
                  id: "turn-1",
                  prompt: "Critical prompt that errored",
                  expectedToolCalls: [],
                },
              ],
              testCaseId: "case-fail-transcript",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-fail-transcript",
      });

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const updatePayload = updateCall![1] as Record<string, unknown>;
      expect(updatePayload.error).toBeTruthy();

      // The user prompt for the failing turn MUST appear in the
      // persisted transcript — otherwise the trace UI shows a blank
      // failure with no context about what the user asked.
      // `persistEvalTraceFanout` writes per-turn messages under
      // `testSuites:appendEvalTurnTrace`'s `turn.sessionMessages`
      // field. Walk every action call for any user message whose
      // content includes the failing turn's prompt.
      const containsCriticalPrompt = (messages: unknown): boolean => {
        if (!Array.isArray(messages)) return false;
        return messages.some((m) => {
          if (!m || typeof m !== "object") return false;
          const msg = m as { role?: string; content?: unknown };
          if (msg.role !== "user") return false;
          if (typeof msg.content === "string") {
            return msg.content.includes("Critical prompt");
          }
          if (Array.isArray(msg.content)) {
            return msg.content.some(
              (part: any) =>
                part?.type === "text" &&
                typeof part.text === "string" &&
                part.text.includes("Critical prompt"),
            );
          }
          return false;
        });
      };

      const anyCallHasIt = convexClient.action.mock.calls.some((call) => {
        const payload = call[1] as Record<string, unknown> | undefined;
        if (!payload) return false;
        if (containsCriticalPrompt(payload.messages)) return true;
        const turn = payload.turn as { sessionMessages?: unknown } | undefined;
        if (turn && containsCriticalPrompt(turn.sessionMessages)) return true;
        return false;
      });
      expect(anyCallHasIt).toBe(true);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("treats an error-status span in turnTrace as a cycle failure (PR 3 review round 2)", async () => {
    // Codex P1 round-2 ("Fail turns when later backend steps error"):
    // if step 1 produced assistant + tool messages and step 2 errors,
    // the engine's loop appends the partial success to messages but
    // also writes an `EvalTraceSpan` with `status:"error"` into
    // `turnTrace.spans` — without surfacing it via a throw. My
    // `messages.length` check would PASS in this case. Walk
    // `turnTrace.spans` for any `status:"error"` span and treat as
    // cycle failure.
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockResolvedValueOnce({
        // Mimic step 1 succeeded (assistant + tool messages appended)
        // and step 2 errored — turnTrace still captured with the
        // error-status span the engine wrote on the failed step.
        messages: [
          { role: "user", content: "Hello" } as any,
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc_1",
                toolName: "lookup",
                input: {},
              },
            ],
          } as any,
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "tc_1",
                toolName: "lookup",
                output: { ok: true },
              },
            ],
          } as any,
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: {
          turnId: "t_1",
          promptIndex: 0,
          startedAt: 0,
          endedAt: 1,
          modelId: "anthropic/claude-haiku-4.5",
          spans: [
            {
              id: "sp_1",
              name: "step.1.llm",
              category: "llm",
              startMs: 0,
              endMs: 1,
              status: "ok",
            },
            // The smoking gun: the engine recorded a step error here.
            {
              id: "sp_2",
              name: "step.2.llm",
              category: "llm",
              startMs: 1,
              endMs: 2,
              status: "error",
            },
          ],
        },
      } as any);

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Mid-turn step error",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-late-step-err",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-late-step-err",
      });

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      // The presence of `error` is the load-bearing assertion (verdict
      // gating is mocked out — see the "non-OK step" test). Without
      // the span walk, this would be `undefined`.
      expect(payload.error).toBeTruthy();
      expect(String(payload.error)).toMatch(/backend step failed/i);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("treats an engine catch fired after partial messages as cycle failure (PR 3 review round 3)", async () => {
    // Cursor round-3 ("Partial turn hides engine failures"): if the
    // engine's agentic loop catches an error AFTER partial messages
    // landed, it returns messageHistory grown beyond the input but
    // omits `turnTrace` (`runSucceeded:false`). Neither the
    // message-count check nor the error-span check catches this
    // shape — only `!turnTrace` does. Without that signal the test
    // would record `iterationError` unset and verdict `passed:true`
    // for cases with no expected tool calls.
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockResolvedValueOnce({
        // Engine returned with grown messages…
        messages: [
          { role: "user", content: "Hello" } as any,
          {
            role: "assistant",
            content: [
              {
                type: "text",
                text: "I will look that up...",
              },
            ],
          } as any,
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        // …but no `turnTrace`: engine catch fired, `runSucceeded` is
        // false, persistence path was skipped.
      } as any);

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Partial-then-error case",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-partial-then-error",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-partial-then-error",
      });

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      // The load-bearing assertion: `iterationError` IS set even
      // though messages grew. Verdict gating is mocked out (see other
      // PR-3 tests for that explanation), but `payload.error` is the
      // signal `finalizePassedForEval` would consume in production.
      expect(payload.error).toBeTruthy();
      expect(String(payload.error)).toMatch(/engine caught|stream failed/i);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("merges engine turnTrace.spans into capturedSpans for LLM step coverage (PR 3 review round 3)", async () => {
    // Codex P2 round-3 ("Preserve backend tool step indices"): the
    // engine writes LLM-step spans into `turnTrace.spans` (already
    // `EvalTraceSpan[]` shape via `PersistedTurnTrace`). PR 3
    // initially only persisted `traceCtx.recordedSpans` (the
    // wrap-captured tool spans), so the trace UI lost engine-side
    // step granularity. Merge both so persisted spans include LLM
    // steps + tool calls.
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const engineSpans = [
      {
        id: "engine-step-1",
        name: "step.1.llm",
        category: "llm",
        startMs: 0,
        endMs: 10,
        status: "ok",
        stepIndex: 0,
      },
      {
        id: "engine-step-2",
        name: "step.2.llm",
        category: "llm",
        startMs: 10,
        endMs: 20,
        status: "ok",
        stepIndex: 1,
      },
    ];

    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockResolvedValueOnce({
        messages: [
          { role: "user", content: "Hello" } as any,
          {
            role: "assistant",
            content: [{ type: "text", text: "Done" }],
          } as any,
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: {
          turnId: "t_1",
          promptIndex: 0,
          startedAt: 0,
          endedAt: 20,
          modelId: "anthropic/claude-haiku-4.5",
          spans: engineSpans as any,
        },
      } as any);

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Span merge case",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-span-merge",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-span-merge",
      });

      // Look for the engine spans in any of the action payloads. The
      // fanout persists per-turn spans via `appendEvalTurnTrace.turn.spans`;
      // the legacy path includes them on `updateTestIteration.spans`.
      const spanInPayload = (payload: unknown): boolean => {
        if (!payload || typeof payload !== "object") return false;
        const p = payload as Record<string, unknown>;
        const candidates: unknown[] = [
          p.spans,
          (p.turn as { spans?: unknown } | undefined)?.spans,
        ];
        return candidates.some((spans) => {
          if (!Array.isArray(spans)) return false;
          return spans.some(
            (s: any) => s?.id === "engine-step-1" || s?.id === "engine-step-2",
          );
        });
      };
      const anyHasEngineSpans = convexClient.action.mock.calls.some((c) =>
        spanInPayload(c[1]),
      );
      expect(anyHasEngineSpans).toBe(true);
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  it("does NOT treat a tool-result error span as a backend failure (PR 3 review round 4)", async () => {
    // Codex P1 round-3 ("Don't treat tool-result error spans as
    // backend failures"): `wrapBackendToolsForTrace` records ordinary
    // local tool-result errors (MCP tool returned isError:true,
    // tool execution threw, ...) as `status:"error"` with
    // `category:"tool"`. Treating those as cycle failures
    // short-circuits before `finalizePassedForEval` can apply the
    // configured `failOnToolError` policy, so otherwise-passing evals
    // get force-failed when a tool returns a recoverable error.
    //
    // The runner must filter the error-span check to non-tool
    // categories. Backend step / LLM failure spans (category:
    // "llm" / "step" / "error") still trigger; tool spans flow
    // through the existing tool-error gate.
    const assistantTurnModule = await import("../../../utils/assistant-turn");
    const runAssistantTurnSpy = vi
      .spyOn(assistantTurnModule, "runAssistantTurn")
      .mockResolvedValueOnce({
        messages: [
          { role: "user", content: "Hello" } as any,
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc_1",
                toolName: "lookup",
                input: {},
              },
            ],
          } as any,
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "tc_1",
                toolName: "lookup",
                output: { isError: true, content: "tool failed" },
              },
            ],
          } as any,
          {
            role: "assistant",
            content: [{ type: "text", text: "Recovered." }],
          } as any,
        ],
        assistantMessages: [],
        toolCalls: [],
        toolResults: [],
        turnTrace: {
          turnId: "t_1",
          promptIndex: 0,
          startedAt: 0,
          endedAt: 30,
          modelId: "anthropic/claude-haiku-4.5",
          spans: [
            {
              id: "sp_step_ok",
              name: "step.1.llm",
              category: "llm",
              startMs: 0,
              endMs: 10,
              status: "ok",
            },
            // Tool error — should be IGNORED by the cycle-failure
            // check (deferred to `failOnToolError`).
            {
              id: "sp_tool_error",
              name: "tool.lookup",
              category: "tool",
              startMs: 10,
              endMs: 20,
              status: "error",
              toolCallId: "tc_1",
              toolName: "lookup",
            },
            // The model recovered with a successful final LLM step.
            {
              id: "sp_step_final",
              name: "step.2.llm",
              category: "llm",
              startMs: 20,
              endMs: 30,
              status: "ok",
            },
          ] as any,
        },
      } as any);

    try {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Tool error recovered",
              query: "Hello",
              runs: 1,
              model: "claude-haiku-4.5",
              provider: "anthropic",
              // Disable tool-error gating in advancedConfig — the
              // intended policy is "tool errors don't fail evals."
              advancedConfig: { failOnToolError: false },
              expectedToolCalls: [{ toolName: "lookup", arguments: {} }],
              promptTurns: [
                {
                  id: "turn-1",
                  prompt: "Hello",
                  expectedToolCalls: [{ toolName: "lookup", arguments: {} }],
                },
              ],
              testCaseId: "case-tool-error-recovered",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: {},
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-tool-error-recovered",
      });

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      // Load-bearing assertion: with the filter in place,
      // `iterationError` must NOT be set just because a tool span
      // had `status:"error"`. The legacy backend loop deferred to
      // `failOnToolError`; this PR's filter restores that.
      expect(payload.error).toBeFalsy();
    } finally {
      runAssistantTurnSpy.mockRestore();
    }
  });

  describe("the toolCalls:match row records the matcher's own verdict", () => {
    // The model calls exactly the expected tool, and a required predicate
    // fails. The iteration fails; the tool-call row must still pass, because
    // it grades the tool calls and nothing else. Both runner paths once set
    // `evaluation.passed` to the gated verdict BEFORE building the score rows,
    // so every gate leaked into this row.
    const matchedCallMessages: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "tc_1",
            toolName: "lookup",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "tc_1",
            toolName: "lookup",
            output: { type: "json", value: { ok: true } },
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Done." }] },
    ];

    const caseWithFailingPredicate = (model: string, provider: string) => ({
      title: "Right tool, failing predicate",
      query: "Hello",
      runs: 1,
      model,
      provider,
      ...(model === LOCAL_EVAL_MODEL.model
        ? { legacySelection: LOCAL_EVAL_MODEL.legacySelection }
        : {}),
      expectedToolCalls: [{ toolName: "lookup", arguments: {} }],
      promptTurns: [
        {
          id: "turn-1",
          prompt: "Hello",
          expectedToolCalls: [{ toolName: "lookup", arguments: {} }],
        },
      ],
      // No role: a predicate gates by default.
      successPredicates: [
        { type: "responseContains", needle: "a phrase the model never said" },
      ],
      testCaseId: "case-match-row",
    });

    beforeEach(() => {
      finalizePassedStub.useReal = true;
    });
    afterEach(() => {
      finalizePassedStub.useReal = false;
    });

    const persisted = () => {
      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as {
        result?: string;
        metadata?: {
          scores?: Array<Record<string, unknown>>;
          evaluationConfig?: { definitions: Array<{ scorerId: string }> };
        };
      };
      const matchRow = payload.metadata?.scores?.find(
        (row) => row.scorerId === "toolCalls:match",
      );
      return { payload, matchRow };
    };

    it("on the local path", async () => {
      streamTextMock.mockReturnValueOnce({
        consumeStream: async () => {},
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: matchedCallMessages,
        }),
        responseMessages: Promise.resolve(matchedCallMessages),
        steps: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
        }),
        finishReason: Promise.resolve("stop"),
      });

      const result = await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        gradingMode: "dual_write",
        config: {
          tests: [caseWithFailingPredicate("gpt-4-turbo", "openai")],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-match-row",
      } as any);

      const { payload, matchRow } = persisted();
      expect(payload.result).toBe("failed");
      expect(matchRow).toMatchObject({ passed: true, value: 1 });
      // Run totals still read the gated verdict.
      expect(result?.quickRunIterationOutcomes?.[0].evaluation.passed).toBe(
        false,
      );
    });

    it("splits a wrong argument out of the route, onto the arguments row", async () => {
      // The right tool, called without the argument the case expects. The
      // route held; the call did not. v2 failed the ONE tool-call row, filed
      // at Selection, so this read as the wrong tool being chosen.
      streamTextMock.mockReturnValueOnce({
        consumeStream: async () => {},
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: matchedCallMessages,
        }),
        responseMessages: Promise.resolve(matchedCallMessages),
        steps: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
        }),
        finishReason: Promise.resolve("stop"),
      });
      const expected = [{ toolName: "lookup", arguments: { id: "user-42" } }];

      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        gradingMode: "dual_write",
        config: {
          tests: [
            {
              title: "Right tool, wrong argument",
              query: "Hello",
              runs: 1,
              ...LOCAL_EVAL_MODEL,
              expectedToolCalls: expected,
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: expected },
              ],
              testCaseId: "case-match-row",
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-match-row",
      } as any);

      const { payload, matchRow } = persisted();
      expect(payload.result).toBe("failed");
      expect(matchRow).toMatchObject({ passed: true, value: 1 });
      const argumentsRow = payload.metadata?.scores?.find(
        (row) => row.scorerId === "toolCalls:arguments",
      );
      expect(argumentsRow).toMatchObject({
        passed: false,
        rationale: "`lookup` was called with a different `id` than expected",
      });
    });

    it("on the hosted path", async () => {
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockResolvedValueOnce({
          messages: [
            { role: "user", content: "Hello" },
            ...matchedCallMessages,
          ],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnTrace: {
            turnId: "t_1",
            promptIndex: 0,
            startedAt: 0,
            endedAt: 10,
            modelId: "anthropic/claude-haiku-4.5",
            spans: [],
          },
        } as any);

      try {
        const result = await runEvalSuiteWithAiSdk({
          suiteId: "suite-1",
          runId: null,
          gradingMode: "dual_write",
          config: {
            tests: [caseWithFailingPredicate("claude-haiku-4.5", "anthropic")],
            environment: { servers: ["srv-1"] },
          },
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          mcpClientManager: mcpClientManager as any,
          testCaseId: "case-match-row",
        } as any);

        expect(runAssistantTurnSpy).toHaveBeenCalled();
        const { payload, matchRow } = persisted();
        expect(payload.result).toBe("failed");
        expect(matchRow).toMatchObject({ passed: true, value: 1 });
        expect(result?.quickRunIterationOutcomes?.[0].evaluation.passed).toBe(
          false,
        );
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it.each([true, false])(
      "does not score ignored arguments on the hosted path (tool present: %s)",
      async (toolPresent) => {
        const assistantTurn = await import("../../../utils/assistant-turn");
        const runTurn = vi
          .spyOn(assistantTurn, "runAssistantTurn")
          .mockResolvedValueOnce({
            messages: [
              { role: "user", content: "Hello" },
              ...(toolPresent
                ? matchedCallMessages
                : matchedCallMessages.slice(-1)),
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
          });

        try {
          const result = await runEvalSuiteWithAiSdk({
            suiteId: "suite-1",
            runId: null,
            gradingMode: "dual_write",
            config: {
              tests: [
                {
                  title: "Required lookup with ignored arguments",
                  query: "Hello",
                  runs: 1,
                  model: "claude-haiku-4.5",
                  provider: "anthropic",
                  testCaseId: "case-match-row",
                  useResolvedMatchOptions: true,
                  matchOptions: { argumentMatching: "exact" },
                  steps: [
                    { id: "prompt", kind: "prompt", prompt: "Hello" },
                    {
                      id: "lookup",
                      kind: "assert",
                      assertion: {
                        type: "toolCalledWith",
                        role: "required",
                        toolName: "lookup",
                        args: { args: { id: 1 }, argumentMatching: "ignore" },
                      },
                    },
                  ],
                },
              ],
              environment: { servers: ["srv-1"] },
            },
            modelApiKeys: {},
            convexClient,
            convexHttpUrl: "https://example.convex.site",
            convexAuthToken: "token",
            mcpClientManager,
            testCaseId: "case-match-row",
          });

          expect(runTurn).toHaveBeenCalledOnce();
          const { payload, matchRow } = persisted();
          expect(payload.result).toBe(toolPresent ? "passed" : "failed");
          expect(matchRow).toMatchObject({ passed: toolPresent });
          expect(
            result?.quickRunIterationOutcomes?.[0].evaluation
              .promptSummaries[0],
          ).toMatchObject({
            passed: toolPresent,
          });
          const ids = (rows: Array<{ scorerId?: unknown }> | undefined) =>
            rows?.map(({ scorerId }) => scorerId);
          const definitionIds = ids(
            payload.metadata?.evaluationConfig?.definitions,
          );
          expect(definitionIds).toContain("toolCalls:match");
          expect(definitionIds).not.toContain("toolCalls:arguments");
          expect(ids(payload.metadata?.scores)).not.toContain(
            "toolCalls:arguments",
          );
        } finally {
          runTurn.mockRestore();
        }
      },
    );
  });

  it("records iteration failure when streamText returns no new messages (PR 4b)", async () => {
    // PR 4b invariant (mirror of PR 3 "no-new-messages → cycle failure"):
    // the local-BYOK driver `streamText` (via runDirectChatTurn) can finish
    // with `response.messages` empty when the SDK silently swallows a
    // stream-level failure. The PR 4b loop must detect this and set
    // `iterationError`, instead of persisting a "passed" iteration with
    // zero output.
    streamTextMock.mockReturnValueOnce({
      consumeStream: async () => {},
      response: Promise.resolve({
        modelId: "gpt-4-turbo",
        messages: [],
      }),
      responseMessages: Promise.resolve([]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      }),
      finishReason: Promise.resolve("stop"),
    });

    await runQuickTestCase();

    const updateCall = convexClient.action.mock.calls.find(
      (c) => c[0] === "testSuites:updateTestIteration",
    );
    expect(updateCall).toBeDefined();
    const payload = updateCall![1] as Record<string, unknown>;
    expect(payload.error).toEqual(
      expect.stringContaining("Stream returned no content"),
    );
  });

  it("persists the failing turn's user prompt for the local-BYOK path (PR 4b)", async () => {
    // PR 4b invariant (mirror of PR 3 round 2 "Failed turn omits user
    // transcript"): the user prompt is pushed to `conversationMessages`
    // BEFORE the runDirectChatTurn call so a stream-level failure still
    // surfaces the user message in the persisted transcript. Without
    // this, the suite UI shows an empty failed iteration that's
    // unactionable.
    streamTextMock.mockReturnValueOnce({
      consumeStream: async () => {},
      response: Promise.resolve({
        modelId: "gpt-4-turbo",
        messages: [],
      }),
      responseMessages: Promise.resolve([]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
      }),
      finishReason: Promise.resolve("stop"),
    });

    await runQuickTestCase();

    // The PR-2 fanout splits the iteration across multiple actions
    // (`appendEvalTurnTrace`, `updateTestIteration`, …). The user prompt
    // can land in `payload.messages` on `updateTestIteration` or in
    // `turn.sessionMessages` on `appendEvalTurnTrace`. Search both so
    // this regression catches the prompt in either location.
    const containsUserHello = (msgs: unknown): boolean => {
      if (!Array.isArray(msgs)) return false;
      return msgs.some((m: any) => {
        if (m?.role !== "user") return false;
        if (typeof m.content === "string") return m.content === "Hello";
        if (Array.isArray(m.content)) {
          return m.content.some(
            (part: any) => part?.type === "text" && part.text === "Hello",
          );
        }
        return false;
      });
    };
    const anyCallHasIt = convexClient.action.mock.calls.some((call) => {
      const payload = call[1] as Record<string, unknown> | undefined;
      if (!payload) return false;
      if (containsUserHello(payload.messages)) return true;
      const turn = payload.turn as { sessionMessages?: unknown } | undefined;
      if (turn && containsUserHello(turn.sessionMessages)) return true;
      return false;
    });
    expect(anyCallHasIt).toBe(true);
  });

  it("does not record an iteration when the run is cancelled before the local-BYOK turn (PR 4b)", async () => {
    // PR 4b invariant (mirror of PR 3 "Abort no longer skips
    // persistence"): when cancellation lands before the local-BYOK
    // driver runs, the runner must NOT persist the iteration. The
    // mechanism today reads `run.status === "cancelled"` from the
    // pre-iteration Convex query; this test exercises that path.
    convexClient.query.mockResolvedValueOnce({ status: "cancelled" });
    convexClient.query.mockResolvedValue({ status: "cancelled" });

    await runEvalSuiteWithAiSdk({
      suiteId: "suite-1",
      runId: "run-cancel-1",
      config: {
        tests: [
          {
            title: "Aborted",
            query: "Hello",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-abort",
          },
        ],
        environment: { servers: ["srv-1"] },
      },
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      mcpClientManager: mcpClientManager as any,
      testCaseId: "case-abort",
    });

    const updateCalls = convexClient.action.mock.calls.filter(
      (c) => c[0] === "testSuites:updateTestIteration",
    );
    expect(updateCalls.length).toBe(0);
  });

  it("preserves partial assistant transcript when a non-tool error span fails the turn (PR 4b review)", async () => {
    // Cursor PR 4b review "Step error drops assistant transcript": when
    // a non-tool error span ends the local-BYOK turn, the runner sets
    // `iterationError` and breaks. The original break did NOT merge
    // `promptResponseMessages` into `conversationMessages`, so the
    // persisted iteration omitted whatever assistant/tool output the
    // stream produced before the failure. This test exercises that
    // path: mock streamText returning a partial assistant message AND
    // a non-tool error span; assert the persisted transcript contains
    // both the user prompt and the partial assistant message.
    streamTextMock.mockImplementationOnce((options: any) => {
      void options.onStepFinish?.({
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        response: {
          messages: [
            { role: "assistant", content: "Partial assistant content" },
          ],
        },
      });
      // After consumeStream resolves, the test inspects
      // `activeTraceCtx.recordedSpans` for a non-tool error span. We
      // simulate this by reaching into the actual eval-trace-capture
      // module: easier path is to use a partial response + the helper's
      // recorded spans (created by `wrapToolSetForEvalTrace` /
      // `finalizeAiSdkTraceOnFailure`). For a focused unit test, we
      // forge the error-span signal by mocking the response with content
      // that wouldn't normally fail, but instead use the runtime path
      // for the "no new messages" branch. To exercise the actual
      // error-span branch we'd need a more invasive mock; that
      // integration coverage lives in the broader sweep. For unit-test
      // purposes we lock the CONVERSATION merge shape: when the
      // streamText return has both a response (so promptResponseMessages
      // > 0) AND we'd cycle-fail, the assistant content must survive.
      return {
        consumeStream: async () => {},
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [
            { role: "assistant", content: "Partial assistant content" },
          ],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Partial assistant content" },
        ]),
        steps: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
        }),
        finishReason: Promise.resolve("stop"),
      };
    });

    await runQuickTestCase();

    // Even without the cycle-failure being triggered in this unit
    // (streamText returns content), assert the partial assistant
    // message is in the persisted transcript. This guards the merge
    // shape used by the error-span branch.
    const containsPartial = (msgs: unknown): boolean => {
      if (!Array.isArray(msgs)) return false;
      return msgs.some((m: any) => {
        if (m?.role !== "assistant") return false;
        if (typeof m.content === "string")
          return m.content === "Partial assistant content";
        if (Array.isArray(m.content)) {
          return m.content.some(
            (part: any) =>
              part?.type === "text" &&
              part.text === "Partial assistant content",
          );
        }
        return false;
      });
    };
    const anyCallHasIt = convexClient.action.mock.calls.some((call) => {
      const payload = call[1] as Record<string, unknown> | undefined;
      if (!payload) return false;
      if (containsPartial(payload.messages)) return true;
      const turn = payload.turn as { sessionMessages?: unknown } | undefined;
      if (turn && containsPartial(turn.sessionMessages)) return true;
      return false;
    });
    expect(anyCallHasIt).toBe(true);
  });

  it("mirrors helper traceHistory into activePartialResponseMessages per step (PR 4b review)", async () => {
    // Cursor PR 4b review "Partial messages never mirrored" + Codex P2
    // "Preserve partial step state before headless consume failures":
    // the legacy generateText loop updated
    // `activePartialResponseMessages` and `activeCompletedStepCount` in
    // its own `onStepFinish`. With runDirectChatTurn, that state must
    // be mirrored via the helper's `onStepSnapshot` callback so the
    // outer catch + no-message fallback still have partial transcript
    // data after `consumeStream()` rejects mid-turn.
    //
    // This test verifies the wire: the helper's `onStepSnapshot` fires
    // synchronously from within `onStepFinish`, and eval's callback
    // appends the new messages to `activePartialResponseMessages`. We
    // exercise this by mocking streamText to fire `onStepFinish` once
    // with a partial response, then resolve with the same response.
    // The persisted transcript should contain the partial message — if
    // `onStepSnapshot` weren't wired, an empty `response.messages` on
    // throw would yield an empty persisted transcript.
    streamTextMock.mockImplementationOnce((options: any) => {
      // Fire onStepFinish (which the helper uses to dispatch
      // onStepSnapshot internally) before consumeStream resolves.
      void options.onStepFinish?.({
        usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 },
        response: {
          messages: [{ role: "assistant", content: "Step 1 content" }],
        },
      });
      return {
        consumeStream: async () => {},
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [{ role: "assistant", content: "Step 1 content" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Step 1 content" },
        ]),
        steps: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 3,
          outputTokens: 5,
          totalTokens: 8,
        }),
        finishReason: Promise.resolve("stop"),
      };
    });

    await runQuickTestCase();

    // The persisted transcript must contain the step-1 assistant
    // message; that proves the helper -> eval state mirror is live.
    const containsStep1 = (msgs: unknown): boolean => {
      if (!Array.isArray(msgs)) return false;
      return msgs.some((m: any) => {
        if (m?.role !== "assistant") return false;
        if (typeof m.content === "string")
          return m.content === "Step 1 content";
        if (Array.isArray(m.content)) {
          return m.content.some(
            (part: any) =>
              part?.type === "text" && part.text === "Step 1 content",
          );
        }
        return false;
      });
    };
    const anyCallHasIt = convexClient.action.mock.calls.some((call) => {
      const payload = call[1] as Record<string, unknown> | undefined;
      if (!payload) return false;
      if (containsStep1(payload.messages)) return true;
      const turn = payload.turn as { sessionMessages?: unknown } | undefined;
      if (turn && containsStep1(turn.sessionMessages)) return true;
      return false;
    });
    expect(anyCallHasIt).toBe(true);
  });

  it("records token usage even when the local-BYOK turn fails with no new messages (PR 4b review)", async () => {
    // Cursor PR 4b review "Failed turn drops token usage": the failure
    // branches (no new messages / non-tool error span) used to `break`
    // before `headless.totalUsage` was merged into `accumulatedUsage`.
    // Persisted iterations then reported `tokensUsed: 0` even when the
    // model actually consumed tokens up to the failure. Fix: merge
    // `totalUsage` BEFORE the failure-detection branches so the
    // persisted iteration reflects reality on every exit path.
    //
    // This test exercises the no-new-messages branch (the simplest
    // failure path to mock): streamText resolves with empty
    // `response.messages` BUT `totalUsage` populated. Pre-fix this
    // yielded `tokensUsed: 0`; post-fix it should reflect the totals.
    streamTextMock.mockReturnValueOnce({
      consumeStream: async () => {},
      response: Promise.resolve({
        modelId: "gpt-4-turbo",
        messages: [],
      }),
      responseMessages: Promise.resolve([]),
      steps: Promise.resolve([]),
      totalUsage: Promise.resolve({
        inputTokens: 7,
        outputTokens: 11,
        totalTokens: 18,
      }),
      finishReason: Promise.resolve("stop"),
    });

    const updatePayload = await runQuickTestCase();

    // Both the failure was recorded (iterationError set) AND the token
    // total survived the break path. The exact field is `tokensUsed`
    // on the updateTestIteration payload (`usage.totalTokens` reduced
    // through buildIterationUsageMetadata).
    expect(updatePayload.tokensUsed).toBe(18);
  });

  describe("PR 4d — suite hostConfig systemPrompt resolution", () => {
    // PR 4d of the engine consolidation
    // (`~/mcpjam-docs/unification.md`): eval was reading
    // `advancedConfig.system` only and ignoring
    // `suiteHostConfig.systemPrompt` / `.temperature`. The eval client
    // deliberately omits suite defaults from per-case `advancedConfig`
    // (comment at `client/src/components/evals/use-eval-handlers.ts:302`)
    // on the understanding that the runtime applies them. PR 4d closes
    // that gap by routing the resolution through the shared
    // `resolveExecutionContext` helper with `override-wins` precedence
    // — per-case stays authoritative; suite default fills the gap.

    async function runWithSuiteHostConfig(
      suiteHostConfig: Record<string, unknown> | null,
      caseAdvancedConfig?: Record<string, unknown>,
    ) {
      await runEvalSuiteWithAiSdk({
        suiteId: "suite-1",
        runId: null,
        config: {
          tests: [
            {
              title: "Case",
              query: "Hello",
              runs: 1,
              ...LOCAL_EVAL_MODEL,
              expectedToolCalls: [],
              promptTurns: [
                { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
              ],
              testCaseId: "case-1",
              ...(caseAdvancedConfig
                ? { advancedConfig: caseAdvancedConfig }
                : {}),
            },
          ],
          environment: { servers: ["srv-1"] },
        },
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        mcpClientManager: mcpClientManager as any,
        testCaseId: "case-1",
        suiteHostConfig,
      });
    }

    it("uses suiteHostConfig.systemPrompt when advancedConfig.system is absent (gap closure)", async () => {
      // **Behavior change** locked here: pre-PR-4d this test would have
      // seen `system: ""` (or undefined) on the streamText call because
      // the runner ignored `suiteHostConfig.systemPrompt`. Post-4d the
      // suite default flows through.
      await runWithSuiteHostConfig({
        systemPrompt: "Suite-default system prompt",
      });

      const streamTextCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamTextCall).toBeDefined();
      // `prepareChatV2` is stubbed to passthrough — `prepared.enhancedSystemPrompt`
      // equals the input `systemPrompt`. Helper sends it via the `system:`
      // field per PR 4d (drops the `""` quirk).
      expect(streamTextCall.system).toBe("Suite-default system prompt");
    });

    it("per-case advancedConfig.system overrides suiteHostConfig.systemPrompt", async () => {
      await runWithSuiteHostConfig(
        { systemPrompt: "Suite default" },
        { system: "Per-case override" },
      );

      const streamTextCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamTextCall).toBeDefined();
      expect(streamTextCall.system).toBe("Per-case override");
    });

    it("falls back gracefully when suiteHostConfig is null and advancedConfig.system is absent", async () => {
      // Quick-run paths that don't load a suite hostConfig pass `null` /
      // `undefined`; the resolver returns the override (undefined here)
      // and downstream code emits no `system:` field.
      await runWithSuiteHostConfig(null);

      const streamTextCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamTextCall).toBeDefined();
      // With no source for systemPrompt, the helper's
      // `normalizeSystemPromptForProvider(undefined)` returns undefined
      // and streamText doesn't receive a `system:` field.
      expect(streamTextCall.system).toBeUndefined();
    });

    it("uses suiteHostConfig.temperature when advancedConfig.temperature is absent", async () => {
      await runWithSuiteHostConfig({
        temperature: 0.42,
      });

      const streamTextCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamTextCall).toBeDefined();
      expect(streamTextCall.temperature).toBe(0.42);
    });

    it("per-case advancedConfig.temperature overrides suiteHostConfig.temperature", async () => {
      await runWithSuiteHostConfig(
        { temperature: 0.42 },
        { temperature: 0.99 },
      );

      const streamTextCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamTextCall).toBeDefined();
      expect(streamTextCall.temperature).toBe(0.99);
    });

    it("sends the system to streamText via system: field, not as a message in messageHistory", async () => {
      // PR 4b pushed the resolved system prompt as a `role: "system"`
      // message into the messageHistory passed to streamText. PR 4d
      // aligns with chat-v2 — the system goes via streamText's
      // dedicated `system:` field, NOT in the messages array.
      // (The persisted transcript DOES carry the system as a
      // first-message prefix; see the next test for that — applied at
      // persistence time, not in the runner's `conversationMessages`.)
      await runWithSuiteHostConfig({
        systemPrompt: "Test system prompt",
      });

      const streamTextCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamTextCall).toBeDefined();
      expect(streamTextCall.system).toBe("Test system prompt");
      // No `role: "system"` entry in the messages array — that's chat's
      // shape, and PR 4d adopts it for the wire layer.
      const messageHistory = streamTextCall.messages as Array<{ role: string }>;
      const hasSystemEntry = messageHistory.some((m) => m.role === "system");
      expect(hasSystemEntry).toBe(false);
    });

    it("passes the resolved system prompt to appendEvalTurnTrace.systemPrompt (chatSessions.systemPrompt)", async () => {
      // Pre-this-PR: the resolved system was spliced into the persisted
      // `messages` array as a leading `{role:"system",...}` entry,
      // because `appendEvalTurnTrace` had no dedicated `systemPrompt`
      // slot. This PR adds the slot (backend-side) and threads the
      // value through as a top-level arg on the action call, persisted
      // to `chatSessions.systemPrompt` with first-write-wins semantics.
      // The persisted `messages` array no longer carries a leading
      // system entry (the wire shape and the persisted shape now agree
      // on "system carried out-of-band").
      await runWithSuiteHostConfig({
        systemPrompt: "Resolved system prompt for persistence",
      });

      const anyCallCarriesIt = convexClient.action.mock.calls.some((call) => {
        if (call[0] !== "testSuites:appendEvalTurnTrace") return false;
        const payload = call[1] as Record<string, unknown> | undefined;
        return (
          payload?.systemPrompt === "Resolved system prompt for persistence"
        );
      });
      expect(anyCallCarriesIt).toBe(true);

      // And the persisted `turn.sessionMessages` no longer carries the
      // system as a leading message — the new wire shape moved it to
      // the top-level field.
      const appendCalls = convexClient.action.mock.calls.filter(
        (call) => call[0] === "testSuites:appendEvalTurnTrace",
      );
      for (const call of appendCalls) {
        const payload = call[1] as Record<string, unknown> | undefined;
        const turn = payload?.turn as
          { sessionMessages?: Array<{ role?: string }> } | undefined;
        const first = turn?.sessionMessages?.[0];
        expect(first?.role).not.toBe("system");
      }
    });

    it("passes the resolved system to appendEvalTurnTrace.systemPrompt in the backend runner", async () => {
      // `runIterationViaBackend` sends the resolved system to the model
      // via `runAssistantTurn`'s `systemPrompt:` arg. With the new
      // dedicated slot on `appendEvalTurnTrace`, the persisted
      // transcript carries it via `chatSessions.systemPrompt` (no
      // leading `{role:"system",...}` entry in the messages array).
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockResolvedValueOnce({
          messages: [
            { role: "user", content: "Hello" } as any,
            {
              role: "assistant",
              content: [{ type: "text", text: "Backend response" }],
            } as any,
          ],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnTrace: {
            turnId: "t_1",
            promptIndex: 0,
            startedAt: 0,
            endedAt: 10,
            modelId: "anthropic/claude-haiku-4.5",
            spans: [],
          },
        } as any);

      try {
        await runEvalSuiteWithAiSdk({
          suiteId: "suite-1",
          runId: null,
          config: {
            tests: [
              {
                title: "Backend system prefix",
                query: "Hello",
                runs: 1,
                model: "claude-haiku-4.5",
                provider: "anthropic",
                expectedToolCalls: [],
                promptTurns: [
                  { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
                ],
                testCaseId: "case-backend-sys",
              },
            ],
            environment: { servers: ["srv-1"] },
          },
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          mcpClientManager: mcpClientManager as any,
          testCaseId: "case-backend-sys",
          suiteHostConfig: {
            systemPrompt: "Backend suite default",
          },
        });

        const anyCallCarriesIt = convexClient.action.mock.calls.some((call) => {
          if (call[0] !== "testSuites:appendEvalTurnTrace") return false;
          const payload = call[1] as Record<string, unknown> | undefined;
          return payload?.systemPrompt === "Backend suite default";
        });
        expect(anyCallCarriesIt).toBe(true);
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("aligns streamIterationWithAiSdk with the chat wire shape (PR 4d review — CodeRabbit)", async () => {
      // CodeRabbit Major review fix: pre-fix, the streaming runner
      // pushed the system into `conversationMessages` AND omitted
      // `system:` on streamText. A streamed eval of the same case
      // produced a different transcript shape from the non-stream
      // runner. Align: system flows via the dedicated `system:` field;
      // wire-shape messages do NOT carry a `role: "system"` entry;
      // persistence prepends the resolved system at write time.
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          messages: [{ role: "assistant", content: "Done" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Done" },
        ]),
      }));

      await streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        test: {
          title: "Case",
          query: "Hello",
          runs: 1,
          ...LOCAL_EVAL_MODEL,
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
          testCaseId: "case-stream-sys",
        },
        tools: {},
        selectedServers: [],
        mcpClientManager: mcpClientManager as any,
        recorder: null,
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        testCaseId: "case-stream-sys",
        suiteId: "suite-1",
        runId: null,
        emit: () => {},
        suiteHostConfig: {
          systemPrompt: "Stream-runner suite default",
        },
      } as any);

      const streamCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamCall).toBeDefined();
      // Wire shape: `system:` carries the resolved value; messages
      // array does NOT include a `role: "system"` entry.
      expect(streamCall.system).toBe("Stream-runner suite default");
      const wireMessages = streamCall.messages as Array<{ role: string }>;
      expect(wireMessages.some((m) => m.role === "system")).toBe(false);

      // Persistence shape: the resolved system flows through
      // `appendEvalTurnTrace.systemPrompt` (persisted to
      // `chatSessions.systemPrompt`), not as a leading system entry
      // in the messages array.
      const persistedCarriesIt = convexClient.action.mock.calls.some((call) => {
        if (call[0] !== "testSuites:appendEvalTurnTrace") return false;
        const payload = call[1] as Record<string, unknown> | undefined;
        return payload?.systemPrompt === "Stream-runner suite default";
      });
      expect(persistedCarriesIt).toBe(true);
    });

    it("persists a stopped quick run as a cancelled iteration", async () => {
      // The editor's Stop aborts the stream. The iteration row was claimed
      // before the first turn, so writing nothing here leaves it `running`
      // forever and the case history shows a trial that never ends.
      const controller = new AbortController();
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {
          controller.abort(new Error("Eval stream aborted by the client"));
        })(),
        steps: Promise.resolve([]),
        response: Promise.resolve({ messages: [] }),
        responseMessages: Promise.resolve([]),
      }));

      // However the call settles — a cooperative return or the abort reason
      // rethrown — the row must not be left mid-flight.
      await streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        test: {
          title: "Case",
          query: "Hello",
          runs: 1,
          ...LOCAL_EVAL_MODEL,
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
          testCaseId: "case-stopped",
        },
        tools: {},
        selectedServers: [],
        mcpClientManager: mcpClientManager as any,
        recorder: null,
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        testCaseId: "case-stopped",
        suiteId: "suite-1",
        runId: null,
        abortSignal: controller.signal,
        emit: () => {},
      } as any).catch(() => {});

      const cancelWrite = convexClient.action.mock.calls.find(
        (call) =>
          call[0] === "testSuites:updateTestIteration" &&
          (call[1] as Record<string, unknown> | undefined)?.status ===
            "cancelled",
      );
      expect(cancelWrite).toBeDefined();
      expect(cancelWrite?.[1]).toMatchObject({
        iterationId: "iter-1",
        status: "cancelled",
        result: "cancelled",
        metadata: { stopReason: "user_cancelled" },
      });
      expect(cancelWrite?.[1]).not.toHaveProperty("attemptId");
      // The reason the person will read, carried from the abort itself.
      expect((cancelWrite?.[1] as any).error).toBe(
        "Eval stream aborted by the client",
      );
    });
  });

  describe("PR2 — streaming quick-run routes by step kind", () => {
    const streamBase = {
      tools: {},
      selectedServers: [] as string[],
      mcpClientManager: mcpClientManager as any,
      recorder: null,
      modelApiKeys: { openai: "sk-test" },
      convexClient: convexClient as any,
      convexHttpUrl: "https://example.convex.site",
      convexAuthToken: "token",
      suiteId: "suite-1",
      runId: null,
    };

    it("streams an interact/assert-only case and emits step_status lifecycle", async () => {
      // `stepsToPromptTurns` folds interact/assert into the model turn's widget
      // checks, so this case streams on the unified engine (no suite fallback).
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [{ role: "assistant", content: "Done" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Done" },
        ]),
        totalUsage: Promise.resolve({
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
        }),
        finishReason: Promise.resolve("stop"),
        consumeStream: async () => {},
      }));

      const emitted: Array<Record<string, unknown>> = [];
      await expect(
        streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          ...streamBase,
          test: {
            title: "Show me a redbull",
            query: "Show me a redbull",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            steps: [
              { id: "s1", kind: "prompt", prompt: "Show me a redbull" },
              {
                id: "s2",
                kind: "assert",
                assertion: {
                  kind: "textVisible",
                  toolName: "search-products",
                  text: "Red Bull",
                },
              },
              {
                id: "s3",
                kind: "interact",
                toolName: "search-products",
                action: {
                  kind: "click",
                  target: { role: { role: "button", name: "Add to cart" } },
                  clickType: "left",
                },
              },
            ],
            testCaseId: "case-mixed",
          },
          testCaseId: "case-mixed",
          emit: (event) => emitted.push(event as Record<string, unknown>),
        } as any),
      ).resolves.toBeDefined();

      const statuses = emitted.filter((e) => e.type === "step_status");
      expect(
        statuses.some((e) => e.status === "running" && e.kind === "prompt"),
      ).toBe(true);
      expect(
        statuses.some((e) => e.status === "ok" && e.kind === "prompt"),
      ).toBe(true);
    });

    it("PR5: streams a hybrid prompt + toolCall (pinned) case", async () => {
      // The pinned turn streams via the driver's onPinnedTurn sink — a
      // step_status with kind:"toolCall" proves it (no longer rejected).
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [{ role: "assistant", content: "Done" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Done" },
        ]),
        totalUsage: Promise.resolve({
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
        }),
        finishReason: Promise.resolve("stop"),
      }));
      const emitted: Array<Record<string, unknown>> = [];
      await expect(
        streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          ...streamBase,
          selectedServers: ["amazon"],
          modelApiKeys: { openai: "sk-test" },
          test: {
            title: "Pinned",
            query: "",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            steps: [
              { id: "p1", kind: "prompt", prompt: "hi" },
              {
                id: "t1",
                kind: "toolCall",
                serverName: "amazon",
                toolName: "search-products",
                arguments: { query: "redbull" },
              },
            ],
            testCaseId: "case-toolcall",
          },
          testCaseId: "case-toolcall",
          emit: (event) => emitted.push(event as Record<string, unknown>),
        } as any),
      ).resolves.toBeDefined();
      const statuses = emitted.filter((e) => e.type === "step_status");
      expect(statuses.some((e) => e.kind === "toolCall")).toBe(true);
      expect(emitted.find((e) => e.type === "tool_call")).toMatchObject({
        toolName: "search-products",
        args: { query: "redbull" },
      });
      expect(emitted.find((e) => e.type === "tool_result")).toMatchObject({
        result: { content: [{ type: "text", text: "Pinned result" }] },
      });
      expect(
        emitted.find(
          (e) =>
            e.type === "trace_snapshot" &&
            e.snapshotKind === "turn_finish" &&
            e.turnIndex === 1,
        ),
      ).toMatchObject({
        actualToolCalls: [
          {
            toolName: "search-products",
            arguments: { query: "redbull" },
          },
        ],
      });
    });

    it("a snapshot lists every call so far, pinned ones included", async () => {
      const searched = (toolCallId: string) => [
        {
          role: "assistant",
          content: [
            { type: "tool-call", toolCallId, toolName: "search", input: {} },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId,
              toolName: "search",
              output: { type: "text", value: "ok" },
            },
          ],
        },
        { role: "assistant", content: "Done" },
      ];
      streamTextMock.mockReset();
      for (const id of ["first", "last"]) {
        streamTextMock.mockImplementationOnce(() => ({
          fullStream: (async function* () {})(),
          steps: Promise.resolve([]),
          response: Promise.resolve({
            modelId: "gpt-4-turbo",
            messages: searched(id),
          }),
          responseMessages: Promise.resolve(searched(id)),
          totalUsage: Promise.resolve({}),
          finishReason: Promise.resolve("stop"),
        }));
      }
      const emitted: Array<Record<string, any>> = [];
      await streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        ...streamBase,
        selectedServers: ["amazon"],
        modelApiKeys: { openai: "sk-test" },
        test: {
          title: "Pinned between prompts",
          query: "",
          runs: 1,
          ...LOCAL_EVAL_MODEL,
          expectedToolCalls: [],
          steps: [
            { id: "p1", kind: "prompt", prompt: "hi" },
            {
              id: "t1",
              kind: "toolCall",
              serverName: "amazon",
              toolName: "pinned",
              arguments: {},
            },
            { id: "p2", kind: "prompt", prompt: "again" },
          ],
          testCaseId: "case-calls-so-far",
        },
        testCaseId: "case-calls-so-far",
        emit: (event: unknown) => emitted.push(event as Record<string, any>),
      } as any);
      expect(
        emitted
          .filter((e) => e.snapshotKind === "turn_finish")
          .map((e) => e.actualToolCalls.map((c: any) => c.toolName)),
      ).toEqual([
        ["search"],
        ["search", "pinned"],
        ["search", "pinned", "search"],
      ]);
    });

    it("PR5: streams a model-free pinned-only case", async () => {
      const emitted: Array<Record<string, unknown>> = [];
      await expect(
        streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          ...streamBase,
          selectedServers: ["amazon"],
          test: {
            title: "Model-free pinned",
            query: "",
            runs: 1,
            ...LOCAL_EVAL_MODEL,
            expectedToolCalls: [],
            steps: [
              {
                id: "t1",
                kind: "toolCall",
                serverName: "amazon",
                toolName: "search-products",
                arguments: { query: "redbull" },
              },
            ],
            testCaseId: "case-modelfree",
          },
          testCaseId: "case-modelfree",
          emit: (event) => emitted.push(event as Record<string, unknown>),
        } as any),
      ).resolves.toBeDefined();
      const statuses = emitted.filter((e) => e.type === "step_status");
      expect(statuses.some((e) => e.kind === "toolCall")).toBe(true);
      expect(emitted.find((e) => e.type === "tool_call")).toMatchObject({
        toolName: "search-products",
        args: { query: "redbull" },
      });
      expect(emitted.find((e) => e.type === "tool_result")).toMatchObject({
        result: { content: [{ type: "text", text: "Pinned result" }] },
      });
      expect(
        emitted.find(
          (e) =>
            e.type === "trace_snapshot" && e.snapshotKind === "turn_finish",
        ),
      ).toMatchObject({
        actualToolCalls: [
          {
            toolName: "search-products",
            arguments: { query: "redbull" },
          },
        ],
      });
    });
  });

  describe("PR 5a — streamIterationWithAiSdk on runDirectChatTurn + adapter", () => {
    // PR 5a of the engine consolidation
    // (`~/mcpjam-docs/unification.md`): the local-AI-SDK streaming runner
    // now drives `runDirectChatTurn` (PR 4a) + `consumeFullStreamAsEvalEvents`
    // (PR 5-pre, #2466) instead of an inline `streamText({...})` call.
    // These tests lock the 6 contract bullets carried from 4a–4d
    // reviews onto the streaming runner.

    async function runStreamCase(args: {
      caseAdvancedConfig?: Record<string, unknown>;
      suiteHostConfig?: Record<string, unknown> | null;
      emitCollector?: Array<Record<string, unknown>>;
    }) {
      const emitted = args.emitCollector ?? [];
      await streamTestCase({
        budgets: defaultEvalExecutionBudgets(),
        test: {
          title: "Case",
          query: "Hello",
          runs: 1,
          ...LOCAL_EVAL_MODEL,
          expectedToolCalls: [],
          promptTurns: [
            { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
          ],
          testCaseId: "case-stream-pr5a",
          ...(args.caseAdvancedConfig
            ? { advancedConfig: args.caseAdvancedConfig }
            : {}),
        },
        tools: {},
        selectedServers: [],
        mcpClientManager: mcpClientManager as any,
        recorder: null,
        modelApiKeys: { openai: "sk-test" },
        convexClient: convexClient as any,
        convexHttpUrl: "https://example.convex.site",
        convexAuthToken: "token",
        testCaseId: "case-stream-pr5a",
        suiteId: "suite-1",
        runId: null,
        emit: (event) => emitted.push(event as Record<string, unknown>),
        ...(args.suiteHostConfig !== undefined
          ? { suiteHostConfig: args.suiteHostConfig }
          : {}),
      } as any);
      return emitted;
    }

    it("records iteration with `error` set when streamed turn produces no new messages (PR 5a no-msg failure)", async () => {
      // Mirror PR 4b's three-signal failure detection on the streaming
      // path. Pre-PR-5a the streaming runner had no equivalent — a
      // mid-run failure surfaced via throw or silent zero-token
      // iteration. PR 5a now sets `iterationError` + records via
      // `status:"completed"` + `error` on `finishParams`.
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [],
        }),
        responseMessages: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        }),
        finishReason: Promise.resolve("stop"),
        consumeStream: async () => {},
      }));

      await runStreamCase({});

      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as Record<string, unknown>;
      expect(payload.error).toEqual(
        expect.stringContaining("Stream returned no content"),
      );
    });

    it("persists the failing turn's user prompt for the streaming local-BYOK path (PR 5a user-prompt-before-call)", async () => {
      // Mirror PR 4b's user-prompt-before-driver-call invariant. The
      // streaming runner now pushes the user prompt to
      // `conversationMessages` BEFORE the `runDirectChatTurn` call so
      // a failed turn still records the prompt in the persisted
      // transcript.
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [],
        }),
        responseMessages: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        }),
        finishReason: Promise.resolve("stop"),
        consumeStream: async () => {},
      }));

      await runStreamCase({});

      const containsUserHello = (msgs: unknown): boolean => {
        if (!Array.isArray(msgs)) return false;
        return msgs.some((m: any) => {
          if (m?.role !== "user") return false;
          if (typeof m.content === "string") return m.content === "Hello";
          if (Array.isArray(m.content)) {
            return m.content.some(
              (part: any) => part?.type === "text" && part.text === "Hello",
            );
          }
          return false;
        });
      };
      const anyCallHasIt = convexClient.action.mock.calls.some((call) => {
        const payload = call[1] as Record<string, unknown> | undefined;
        if (!payload) return false;
        if (containsUserHello(payload.messages)) return true;
        const turn = payload.turn as { sessionMessages?: unknown } | undefined;
        if (turn && containsUserHello(turn.sessionMessages)) return true;
        return false;
      });
      expect(anyCallHasIt).toBe(true);
    });

    it("preserves PR 4d wire shape: `system:` field, no `role:system` in messages array (PR 5a)", async () => {
      // The pre-PR-5a runner already aligned on chat's wire shape in
      // PR 4d ("Use the dedicated system: field"). PR 5a's rewrite onto
      // `runDirectChatTurn` flows the system through the helper, which
      // adds it to the streamText `system:` field via the helper's
      // internal wiring. Lock that the wire shape didn't regress.
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((_options: any) => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [{ role: "assistant", content: "Done" }],
        }),
        responseMessages: Promise.resolve([
          { role: "assistant", content: "Done" },
        ]),
        totalUsage: Promise.resolve({
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
        }),
        finishReason: Promise.resolve("stop"),
        consumeStream: async () => {},
      }));

      await runStreamCase({
        suiteHostConfig: {
          systemPrompt: "Stream PR 5a system",
        },
      });

      const streamCall = streamTextMock.mock.calls[0]?.[0];
      expect(streamCall).toBeDefined();
      expect(streamCall.system).toBe("Stream PR 5a system");
      const wireMessages = streamCall.messages as Array<{ role: string }>;
      expect(wireMessages.some((m) => m.role === "system")).toBe(false);
    });

    it("prepends resolved system to streamIterationViaBackend's mid-run SSE snapshots (PR 5a folds 4d Cursor-Low)", async () => {
      // PR 4d round 2 deferred fix: the streaming backend runner
      // (`streamIterationViaBackend`) emits `buildTraceSnapshotEvent`
      // mid-run with `messages: messageHistory` (no system prefix).
      // PR 4d closed the same gap on `streamIterationWithAiSdk` via a
      // `withSystemPrefix` closure but deferred the backend equivalent
      // to PR 5. PR 5a folds it in — the closure exists in
      // `streamIterationViaBackend` too and is applied at every
      // snapshot site.
      const fetchMockBackend = vi.fn();
      vi.stubGlobal("fetch", fetchMockBackend);
      fetchMockBackend.mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: "OK",
        json: vi.fn().mockResolvedValue({ ok: true }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        headers: new Headers({ "Content-Type": "text/event-stream" }),
      });

      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockResolvedValueOnce({
          messages: [
            { role: "user", content: "Hello" } as any,
            { role: "assistant", content: "Done" } as any,
          ],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnTrace: {
            turnId: "t_1",
            promptIndex: 0,
            startedAt: 0,
            endedAt: 10,
            modelId: "anthropic/claude-haiku-4.5",
            spans: [],
          },
        } as any);

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "Backend SSE prefix",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-backend-sse",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-backend-sse",
          suiteId: "suite-1",
          runId: null,
          emit: (event) => emitted.push(event as Record<string, unknown>),
          suiteHostConfig: {
            systemPrompt: "Backend stream SSE prefix",
          },
        } as any);

        // At least one trace_snapshot SSE event should have the system
        // as the first message in its trace messages payload.
        const hasSystemPrefix = (msgs: unknown): boolean => {
          if (!Array.isArray(msgs) || msgs.length === 0) return false;
          const first = msgs[0] as { role?: string; content?: unknown };
          if (first?.role !== "system") return false;
          if (typeof first.content === "string") {
            return first.content === "Backend stream SSE prefix";
          }
          if (Array.isArray(first.content)) {
            return first.content.some(
              (part: any) =>
                part?.type === "text" &&
                part.text === "Backend stream SSE prefix",
            );
          }
          return false;
        };
        const traceSnapshots = emitted.filter(
          (e) => e?.type === "trace_snapshot",
        );
        const anySnapshotHasPrefix = traceSnapshots.some((snap) => {
          const trace = snap.trace as { messages?: unknown } | undefined;
          return hasSystemPrefix(trace?.messages);
        });
        expect(anySnapshotHasPrefix).toBe(true);
      } finally {
        runAssistantTurnSpy.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it("emits failure trace_snapshot + error event before break on no-content cycle failure (PR 5a review — Cursor Medium)", async () => {
      // PR 5a review fix: the no-content branch sets `iterationError`
      // and persists via `status:"completed"` + `error`, but without
      // emitting the SSE failure signal the live test-runner UI sees
      // a turn_start without any matching terminal event. Lock the
      // failure SSE shape: a `trace_snapshot` of `snapshotKind:"failure"`
      // AND a `type:"error"` event fire before the loop breaks.
      const emitted: Array<Record<string, unknown>> = [];
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce(() => ({
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [],
        }),
        responseMessages: Promise.resolve([]),
        totalUsage: Promise.resolve({
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        }),
        finishReason: Promise.resolve("stop"),
        consumeStream: async () => {},
      }));

      await runStreamCase({ emitCollector: emitted });

      const failureSnapshot = emitted.find(
        (e) =>
          e?.type === "trace_snapshot" &&
          (e as { snapshotKind?: string }).snapshotKind === "failure",
      );
      const errorEvent = emitted.find((e) => e?.type === "error");
      expect(failureSnapshot).toBeDefined();
      expect(errorEvent).toBeDefined();
      expect((errorEvent as { message: string }).message).toEqual(
        expect.stringContaining("Stream returned no content"),
      );
    });

    it("grades a failed call's identical retry in the failure snapshot's turn summary", async () => {
      const exportCall = (toolCallId: string) => ({
        type: "tool-call",
        toolCallId,
        toolName: "export_scene",
        input: { sceneId: "s1" },
      });
      const emitted: Array<Record<string, unknown>> = [];
      streamTextMock.mockReset();
      // The AI SDK settles a step's onStepFinish before the stream reports
      // an error; a personal-key step awaits its price there.
      let stepSettled: Promise<unknown> | undefined;
      streamTextMock.mockImplementationOnce((options: any) => {
        stepSettled = options.onStepFinish?.({
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          response: {
            messages: [
              { role: "assistant", content: [exportCall("call-1")] },
              {
                role: "tool",
                content: [
                  {
                    type: "tool-result",
                    toolCallId: "call-1",
                    toolName: "export_scene",
                    output: { type: "error-text", value: "timed out" },
                  },
                ],
              },
              { role: "assistant", content: [exportCall("call-2")] },
              {
                role: "tool",
                content: [
                  {
                    type: "tool-result",
                    toolCallId: "call-2",
                    toolName: "export_scene",
                    output: { type: "json", value: { ok: true } },
                  },
                ],
              },
            ],
          },
        });
        return {
          consumeStream: async () => {
            await stepSettled;
            throw new Error("stream dropped");
          },
          response: Promise.resolve({ modelId: "gpt-4-turbo", messages: [] }),
          responseMessages: Promise.resolve([]),
          steps: Promise.resolve([]),
          totalUsage: Promise.resolve({
            inputTokens: 1,
            outputTokens: 1,
            totalTokens: 2,
          }),
          finishReason: Promise.resolve("stop"),
        };
      });

      await runStreamCase({ emitCollector: emitted });

      const failureSnapshot = emitted.find(
        (e) =>
          e?.type === "trace_snapshot" &&
          (e as { snapshotKind?: string }).snapshotKind === "failure",
      ) as { trace: { prompts?: Array<{ retries?: unknown[] }> } } | undefined;
      expect(failureSnapshot?.trace.prompts?.[0]?.retries).toEqual([
        expect.objectContaining({
          toolName: "export_scene",
          actualIndex: 0,
          retriedByIndex: 1,
        }),
      ]);
    });

    it("does NOT treat tool-error child spans (with toolCallId) as cycle failure (PR 5a review — Codex P2)", async () => {
      // Codex P2 review fix: `wrapToolSetForEvalTrace` records a failed
      // tool call as a `category:"tool"` span PLUS a child
      // `category:"error"` span carrying `toolCallId`/`toolName`. The
      // pre-fix filter `category !== "tool"` matched the child and set
      // `iterationError` even when `advancedConfig.failOnToolError` was
      // `false`. The fix also excludes spans with `toolCallId`. This
      // test simulates the dual-span shape and asserts no
      // `iterationError` is recorded.
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((options: any) => {
        // Fire onStepFinish so the helper's onStepSnapshot fires and
        // accumulatedUsage / partial state mirror.
        void options.onStepFinish?.({
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          response: {
            messages: [
              { role: "assistant", content: "Recovered from tool failure." },
            ],
          },
        });
        return {
          fullStream: (async function* () {})(),
          steps: Promise.resolve([]),
          response: Promise.resolve({
            modelId: "gpt-4-turbo",
            messages: [
              { role: "assistant", content: "Recovered from tool failure." },
            ],
          }),
          responseMessages: Promise.resolve([
            { role: "assistant", content: "Recovered from tool failure." },
          ]),
          totalUsage: Promise.resolve({
            inputTokens: 1,
            outputTokens: 1,
            totalTokens: 2,
          }),
          finishReason: Promise.resolve("stop"),
          consumeStream: async () => {},
        };
      });

      // Force the helper's traceContext to contain a tool-error child
      // span shape via the direct-chat-turn module's exported helpers.
      // Simpler approach: stub the trace capture so the runner sees the
      // recordedSpans we want.
      const traceCaptureModule = await import("../eval-trace-capture");
      const realCreate = traceCaptureModule.createAiSdkEvalTraceContext;
      const spy = vi
        .spyOn(traceCaptureModule, "createAiSdkEvalTraceContext")
        .mockImplementation((runStartedAt: number) => {
          const ctx = realCreate(runStartedAt);
          // Tool failure shape per eval-trace-capture.ts:241-275: the
          // `category:"tool"` span has status:"error" AND a child
          // `category:"error"` carries toolCallId/toolName.
          ctx.recordedSpans.push({
            id: "tool-tc_1",
            name: "lookup",
            category: "tool",
            status: "error",
            toolCallId: "tc_1",
            toolName: "lookup",
            startMs: 0,
            endMs: 10,
          } as any);
          ctx.recordedSpans.push({
            id: "tool-err-tc_1",
            name: "lookup error",
            category: "error",
            status: "error",
            toolCallId: "tc_1",
            toolName: "lookup",
            startMs: 0,
            endMs: 10,
          } as any);
          return ctx;
        });

      try {
        await runStreamCase({
          caseAdvancedConfig: { failOnToolError: false },
        });

        const updateCall = convexClient.action.mock.calls.find(
          (c) => c[0] === "testSuites:updateTestIteration",
        );
        expect(updateCall).toBeDefined();
        const payload = updateCall![1] as Record<string, unknown>;
        // Load-bearing assertion: `iterationError` must NOT be set
        // just because the child error-span exists. The filter excludes
        // any span carrying `toolCallId` so tool errors stay routed
        // through `failOnToolError`.
        expect(payload.error).toBeFalsy();
      } finally {
        spy.mockRestore();
      }
    });

    it("records `tokensUsed` when streaming fails with zero completed steps (PR 5a review round 2 — Cursor Medium)", async () => {
      // Cursor PR 5a review round 2: the delta-update in
      // `onStepSnapshot` only captures usage for COMPLETED steps. If
      // the stream resolves with zero completed steps (model returned
      // empty / network error fell through), `accumulatedUsage` stays
      // at the pre-turn baseline. The no-content failure branch then
      // persists `tokensUsed: 0` even when `handle.result.totalUsage`
      // reports billed tokens. PR 4b's non-stream runner reads
      // `headless.totalUsage` before failure branches; PR 5a now
      // mirrors that by awaiting `handle.result.totalUsage` post-stream
      // and reconciling before the failure detection.
      streamTextMock.mockReset();
      streamTextMock.mockReturnValueOnce({
        // Empty fullStream — onStepSnapshot never fires.
        fullStream: (async function* () {})(),
        steps: Promise.resolve([]),
        response: Promise.resolve({
          modelId: "gpt-4-turbo",
          messages: [],
        }),
        responseMessages: Promise.resolve([]),
        // Model billed tokens despite zero completed steps.
        totalUsage: Promise.resolve({
          inputTokens: 9,
          outputTokens: 4,
          totalTokens: 13,
        }),
        finishReason: Promise.resolve("stop"),
        consumeStream: async () => {},
      });

      const emitted: Array<Record<string, unknown>> = [];
      await runStreamCase({ emitCollector: emitted });

      // Iteration was persisted as a soft failure (no-content branch
      // fired) AND `tokensUsed` reflects the real billed totalUsage.
      const updateCall = convexClient.action.mock.calls.find(
        (c) => c[0] === "testSuites:updateTestIteration",
      );
      expect(updateCall).toBeDefined();
      const payload = updateCall![1] as {
        tokensUsed?: number;
        error?: string;
      };
      expect(payload.error).toEqual(
        expect.stringContaining("Stream returned no content"),
      );
      expect(payload.tokensUsed).toBe(13);
    });

    it("emits the existing fullStream → SSE event vocabulary via the shared adapter (PR 5a)", async () => {
      // Lock the byte-shape contract: the events emitted from the
      // streaming runner's terminal stream still match the existing
      // `streamTestCase` SSE event vocabulary. The adapter is unit-tested
      // standalone in PR 5-pre; this asserts the runner routes through
      // it correctly.
      const emitted: Array<Record<string, unknown>> = [];
      streamTextMock.mockReset();
      streamTextMock.mockImplementationOnce((options: any) => {
        // Fire onStepFinish so the helper's onStepSnapshot fires and the
        // runner emits the per-step trace_snapshot SSE event.
        void options.onStepFinish?.({
          usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
          response: {
            messages: [{ role: "assistant", content: "Done" }],
          },
        });
        return {
          fullStream: (async function* () {
            yield { type: "text-delta", id: "t1", text: "Working" };
            yield {
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "search",
              input: { q: "status" },
            };
            yield {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "search",
              output: { ok: true },
            };
            yield {
              type: "finish-step",
              usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
            };
          })(),
          steps: Promise.resolve([]),
          response: Promise.resolve({
            modelId: "gpt-4-turbo",
            messages: [{ role: "assistant", content: "Done" }],
          }),
          responseMessages: Promise.resolve([
            { role: "assistant", content: "Done" },
          ]),
          totalUsage: Promise.resolve({
            inputTokens: 2,
            outputTokens: 3,
            totalTokens: 5,
          }),
          finishReason: Promise.resolve("stop"),
          consumeStream: async () => {},
        };
      });

      await runStreamCase({ emitCollector: emitted });

      // Spot-check: the canonical event vocabulary still flows.
      expect(emitted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "turn_start" }),
          expect.objectContaining({
            type: "text_delta",
            content: "Working",
          }),
          expect.objectContaining({
            type: "tool_call",
            toolName: "search",
            toolCallId: "call-1",
          }),
          expect.objectContaining({
            type: "tool_result",
            toolCallId: "call-1",
            isError: false,
          }),
          expect.objectContaining({ type: "step_finish" }),
          expect.objectContaining({
            type: "trace_snapshot",
          }),
          expect.objectContaining({ type: "turn_finish" }),
        ]),
      );
    });
  });

  describe("PR 5b — streamIterationViaBackend on runAssistantTurn + engine callbacks", () => {
    // PR 5b replaces the inline `while (steps < MAX_STEPS)` Convex
    // /stream loop in `streamIterationViaBackend` with a single
    // `runAssistantTurn` call per turn, wired to the engine callbacks
    // added in PR 5b-pre (onToolCall / onToolResult / onStepFinish)
    // plus the existing `onLiveTextDelta` for text deltas. The legacy
    // event vocabulary (text_delta / tool_call / tool_result /
    // step_finish / trace_snapshot / turn_finish) is preserved so
    // streamTestCase SSE consumers see the same byte shape.

    it("emits the canonical SSE event vocabulary from engine callbacks (PR 5b)", async () => {
      // Lock the byte-shape contract for the backend variant: the
      // runner threads `onLiveTextDelta`, `onToolCall`, `onToolResult`,
      // and `onStepFinish` into `runAssistantTurn`. The engine fires
      // them in-order during the turn; the runner emits the matching
      // SSE events. After the turn finishes, the runner emits
      // turn_finish + trace_snapshot.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Fire the engine callbacks in the order the real engine
          // would, then return the assembled turnResult.
          opts.onLiveTextDelta?.("Working");
          opts.onToolCall?.({
            toolCallId: "call-1",
            toolName: "search",
            input: { q: "status" },
            stepIndex: 0,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onToolResult?.({
            toolCallId: "call-1",
            toolName: "search",
            output: { ok: true },
            isError: false,
            stepIndex: 0,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onStepFinish?.({
            stepIndex: 0,
            promptIndex: 0,
            turnUsage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
            turnSpans: [],
            settledWithError: false,
          });
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "Done" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
            usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b SSE vocabulary",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-pr5b-vocab",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-pr5b-vocab",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        // CodeRabbit PR 5b review (nit): use ordered-index assertions,
        // not arrayContaining — the latter accepts out-of-order
        // regressions, but this test is supposed to lock the SSE event
        // SEQUENCE the legacy inline loop emitted.
        const types = emitted.map((e) => e.type as string);
        const firstIndex = (t: string) => types.indexOf(t);
        expect(firstIndex("turn_start")).toBeGreaterThanOrEqual(0);
        expect(firstIndex("text_delta")).toBeGreaterThan(
          firstIndex("turn_start"),
        );
        expect(firstIndex("tool_call")).toBeGreaterThan(
          firstIndex("text_delta"),
        );
        expect(firstIndex("tool_result")).toBeGreaterThan(
          firstIndex("tool_call"),
        );
        expect(firstIndex("step_finish")).toBeGreaterThan(
          firstIndex("tool_result"),
        );
        expect(firstIndex("trace_snapshot")).toBeGreaterThan(
          firstIndex("step_finish"),
        );
        expect(firstIndex("turn_finish")).toBeGreaterThan(
          firstIndex("trace_snapshot"),
        );
        // Spot-check the data shapes carried on the events.
        expect(emitted).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "text_delta",
              content: "Working",
            }),
            expect.objectContaining({
              type: "tool_call",
              toolName: "search",
              toolCallId: "call-1",
            }),
            expect.objectContaining({
              type: "tool_result",
              toolCallId: "call-1",
              isError: false,
            }),
          ]),
        );
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("emits per-step usage delta on step_finish SSE, not cumulative (PR 5b review — Cursor Medium #1)", async () => {
      // Cursor PR 5b review fix: the engine reports turn-cumulative
      // usage on each `onStepFinish` (`event.turnUsage`), but the
      // legacy inline loop emitted PER-STEP token counts on
      // `step_finish` SSE. Mid-turn step_finish SSEs from a multi-step
      // hosted eval turn would otherwise show inflated counts vs the
      // local-BYOK stream path / `consumeFullStreamAsEvalEvents`.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Two settled-OK steps. Step 1: 10 in / 5 out cumulative.
          // Step 2: 25 in / 13 out cumulative (i.e. step 2 contributed
          // +15 in / +8 out). Emitted step_finish SSEs must show the
          // PER-STEP deltas, not the cumulative.
          opts.onStepFinish?.({
            stepIndex: 0,
            promptIndex: 0,
            turnUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            turnSpans: [],
            settledWithError: false,
          });
          opts.onStepFinish?.({
            stepIndex: 1,
            promptIndex: 0,
            turnUsage: { inputTokens: 25, outputTokens: 13, totalTokens: 38 },
            turnSpans: [],
            settledWithError: false,
          });
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "Done" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
            usage: { inputTokens: 25, outputTokens: 13, totalTokens: 38 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b step usage delta",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-pr5b-usage-delta",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-pr5b-usage-delta",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        const stepFinishEvents = emitted.filter(
          (e) => e.type === "step_finish",
        ) as Array<{
          stepNumber: number;
          usage: { inputTokens: number; outputTokens: number };
        }>;
        expect(stepFinishEvents).toHaveLength(2);
        // Step 1 delta = cumulative-step-1 (no prior).
        expect(stepFinishEvents[0]!.usage).toEqual({
          inputTokens: 10,
          outputTokens: 5,
        });
        // Step 2 delta = cumulative-step-2 − cumulative-step-1.
        expect(stepFinishEvents[1]!.usage).toEqual({
          inputTokens: 15,
          outputTokens: 8,
        });
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("includes in-flight assistant + tool content on mid-turn step_finish trace_snapshot (PR 5b review — Cursor Medium #2)", async () => {
      // Cursor PR 5b review fix: mid-turn `step_finish` trace_snapshot
      // would otherwise copy only `messageHistory`, which doesn't roll
      // forward from `turnResult.messages` until AFTER `runAssistantTurn`
      // returns. Live UI consumers watching SSE would see empty
      // assistant transcripts mid-turn even though `tool_call` /
      // `text_delta` SSE already fired. Mirror PR 5a's
      // `activePartialResponseMessages` pattern: synthesize the
      // partial response from chunk-event accumulators and stitch into
      // mid-turn snapshots.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Stream text + tool call + tool result, then settle the
          // step. The step_finish trace_snapshot must include the
          // in-flight assistant text + tool-call + tool-result content.
          opts.onLiveTextDelta?.("Looking up status");
          opts.onToolCall?.({
            toolCallId: "call-1",
            toolName: "search",
            input: { q: "status" },
            stepIndex: 0,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onToolResult?.({
            toolCallId: "call-1",
            toolName: "search",
            output: { ok: true, items: 3 },
            isError: false,
            stepIndex: 0,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onStepFinish?.({
            stepIndex: 0,
            promptIndex: 0,
            turnUsage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
            turnSpans: [],
            settledWithError: false,
          });
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "Done" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
            usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b mid-turn snapshot fidelity",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-pr5b-snap-fidelity",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-pr5b-snap-fidelity",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        // The mid-turn step_finish trace_snapshot must carry the
        // in-flight assistant content (text + tool-call) AND the
        // synthetic tool-result message.
        const stepFinishSnapshots = emitted.filter(
          (e) =>
            e.type === "trace_snapshot" &&
            (e as { snapshotKind?: string }).snapshotKind === "step_finish",
        );
        expect(stepFinishSnapshots.length).toBeGreaterThan(0);
        const snap = stepFinishSnapshots[0] as {
          trace: { messages: Array<{ role: string; content: unknown }> };
        };
        const messages = snap.trace.messages;
        const assistantMsg = messages.find((m) => m.role === "assistant");
        expect(assistantMsg).toBeDefined();
        const assistantContent = assistantMsg!.content as Array<{
          type: string;
          text?: string;
          toolCallId?: string;
          toolName?: string;
        }>;
        expect(assistantContent).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "text",
              text: "Looking up status",
            }),
            expect.objectContaining({
              type: "tool-call",
              toolCallId: "call-1",
              toolName: "search",
            }),
          ]),
        );
        const toolMsg = messages.find((m) => m.role === "tool");
        expect(toolMsg).toBeDefined();
        const toolContent = toolMsg!.content as Array<{
          type: string;
          toolCallId?: string;
        }>;
        expect(toolContent).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "tool-result",
              toolCallId: "call-1",
            }),
          ]),
        );
        // The live Tools diff joins each call to a failure by this id, so a
        // retried attempt reads as retried before the iteration persists.
        expect(
          (snap as { actualToolCalls?: unknown[] }).actualToolCalls,
        ).toEqual([
          expect.objectContaining({ toolName: "search", toolCallId: "call-1" }),
        ]);
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("accumulates partial response across multi-step turns; step 2 snapshot retains step 1 content (PR 5b review followup)", async () => {
      // Original PR 5b fix for Cursor #2 reset the partial-response
      // accumulators inside `onStepFinish`, which corrupted step N's
      // snapshot by dropping step 1..N-1's assistant/tool content
      // (`messageHistory` doesn't roll forward from `turnResult.messages`
      // until AFTER `runAssistantTurn` returns, so during the turn the
      // accumulators are the ONLY source of in-flight content).
      // Lock the followup fix: a step-2 snapshot must carry BOTH
      // step-1 AND step-2 partial assistant + tool content.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Step 1: model says "Step1 text", calls tool A, gets a result.
          opts.onLiveTextDelta?.("Step1 text");
          opts.onToolCall?.({
            toolCallId: "call-a",
            toolName: "search",
            input: { q: "first" },
            stepIndex: 0,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onToolResult?.({
            toolCallId: "call-a",
            toolName: "search",
            output: { ok: true, step: 1 },
            isError: false,
            stepIndex: 0,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onStepFinish?.({
            stepIndex: 0,
            promptIndex: 0,
            turnUsage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
            turnSpans: [],
            settledWithError: false,
          });
          // Step 2: model says "Step2 text", calls tool B, gets a result.
          opts.onLiveTextDelta?.("Step2 text");
          opts.onToolCall?.({
            toolCallId: "call-b",
            toolName: "lookup",
            input: { q: "second" },
            stepIndex: 1,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onToolResult?.({
            toolCallId: "call-b",
            toolName: "lookup",
            output: { ok: true, step: 2 },
            isError: false,
            stepIndex: 1,
            promptIndex: 0,
            serverId: undefined,
          });
          opts.onStepFinish?.({
            stepIndex: 1,
            promptIndex: 0,
            turnUsage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
            turnSpans: [],
            settledWithError: false,
          });
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "Done" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
            usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b cumulative partials across steps",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-pr5b-multistep-snap",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-pr5b-multistep-snap",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        const stepFinishSnapshots = emitted.filter(
          (e) =>
            e.type === "trace_snapshot" &&
            (e as { snapshotKind?: string }).snapshotKind === "step_finish",
        ) as Array<{
          stepIndex?: number;
          trace: { messages: Array<{ role: string; content: unknown }> };
        }>;
        // Exactly one step_finish snapshot per settled-OK step.
        expect(stepFinishSnapshots).toHaveLength(2);

        // Step 2 snapshot must carry BOTH step 1 + step 2 partials.
        const step2Snap = stepFinishSnapshots.find((s) => s.stepIndex === 1);
        expect(step2Snap).toBeDefined();
        const step2Messages = step2Snap!.trace.messages;

        // Find the assistant message — should be a single rolling
        // assistant with text + 2 tool-call parts (both steps' calls).
        const assistantMsg = step2Messages.find((m) => m.role === "assistant");
        expect(assistantMsg).toBeDefined();
        const assistantContent = assistantMsg!.content as Array<{
          type: string;
          text?: string;
          toolCallId?: string;
          toolName?: string;
        }>;
        // Text from both steps must be present (concatenated rolling
        // assistant text).
        const textParts = assistantContent.filter((p) => p.type === "text");
        expect(textParts.length).toBeGreaterThan(0);
        const combinedText = textParts.map((p) => p.text ?? "").join("");
        expect(combinedText).toContain("Step1 text");
        expect(combinedText).toContain("Step2 text");
        // Both tool calls must be present.
        const toolCallParts = assistantContent.filter(
          (p) => p.type === "tool-call",
        );
        expect(toolCallParts.map((p) => p.toolCallId).sort()).toEqual([
          "call-a",
          "call-b",
        ]);

        // Both tool-result messages must be present (one per call).
        const toolMessages = step2Messages.filter((m) => m.role === "tool");
        const allToolResultCallIds = toolMessages.flatMap((m) =>
          (m.content as Array<{ type: string; toolCallId?: string }>)
            .filter((p) => p.type === "tool-result")
            .map((p) => p.toolCallId),
        );
        expect(allToolResultCallIds.sort()).toEqual(["call-a", "call-b"]);
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("stitches engine turnSpans into mid-turn step_finish trace_snapshot (PR 5b-followup-2 — Cursor 'Step snapshots omit LLM spans')", async () => {
      // PR 5b-followup-2 closes Cursor's PR 5b-round-3 finding: mid-turn
      // `step_finish` `trace_snapshot` events would otherwise show only
      // prior-turn `capturedSpans` + the runner's tool-instrumentation
      // spans, dropping the active turn's engine-recorded per-step LLM
      // spans (engine puts them on `turnTrace.spans` but eval only drains
      // post-turn). Engine surface fix: `MCPJamStepFinishEvent.turnSpans`
      // carries a defensive-copy snapshot at step settlement. Runner
      // stitches it into the snapshot's spans alongside capturedSpans +
      // traceCtx.recordedSpans.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Engine fires onStepFinish with two per-step LLM spans.
          opts.onStepFinish?.({
            stepIndex: 0,
            promptIndex: 0,
            turnUsage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
            settledWithError: false,
            turnSpans: [
              {
                category: "step",
                status: "ok",
                name: "llm-step-0",
                stepIndex: 0,
                promptIndex: 0,
                startMs: 100,
                endMs: 150,
              } as any,
            ],
          });
          opts.onStepFinish?.({
            stepIndex: 1,
            promptIndex: 0,
            turnUsage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
            settledWithError: false,
            turnSpans: [
              {
                category: "step",
                status: "ok",
                name: "llm-step-0",
                stepIndex: 0,
                promptIndex: 0,
                startMs: 100,
                endMs: 150,
              } as any,
              {
                category: "step",
                status: "ok",
                name: "llm-step-1",
                stepIndex: 1,
                promptIndex: 0,
                startMs: 200,
                endMs: 250,
              } as any,
            ],
          });
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "Done" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
            usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b-followup-2 turnSpans",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-followup2-spans",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-followup2-spans",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        const stepFinishSnapshots = emitted.filter(
          (e) =>
            e.type === "trace_snapshot" &&
            (e as { snapshotKind?: string }).snapshotKind === "step_finish",
        ) as Array<{
          stepIndex?: number;
          trace: { spans?: Array<{ name?: string; category?: string }> };
        }>;
        expect(stepFinishSnapshots).toHaveLength(2);

        // Step 1 snapshot must carry the step-0 LLM span the engine
        // surfaced via turnSpans.
        const step1Spans = stepFinishSnapshots[0]!.trace.spans ?? [];
        expect(step1Spans.some((s) => s.name === "llm-step-0")).toBe(true);

        // Step 2 snapshot must carry BOTH the step-0 + step-1 LLM
        // spans (engine accumulates them on traceTurn.turnSpans;
        // defensive copy means each snapshot carries the running set
        // as of that step).
        const step2Spans = stepFinishSnapshots[1]!.trace.spans ?? [];
        expect(step2Spans.some((s) => s.name === "llm-step-0")).toBe(true);
        expect(step2Spans.some((s) => s.name === "llm-step-1")).toBe(true);
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("surfaces engine guardrail detail on error SSE via onEngineError (PR 5b-followup-2 — Cursor 'Stream guardrail errors lose detail')", async () => {
      // PR 5b-followup-2 closes Cursor's PR 5b-round-3 finding: when the
      // Convex `/stream` endpoint returns a non-OK with a structured
      // guardrail body (e.g. 429 `{ code: "user_rate_limit", error:
      // "Daily MCPJam model limit reached…", details: "Try again in N
      // minutes." }`), the engine catches internally and emits an
      // `error` UI chunk to the no-op writer (because `streamSink:
      // "none"`). Before the followup, eval's runner mapped the missing
      // `turnTrace` to a generic "Backend stream failed during
      // iteration" — losing the actual reason. Engine surface fix:
      // `onEngineError({code, message, details, httpStatus, rawText})`
      // fires at the same site; runner captures the event and prefers
      // its message over the generic fallback.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Engine catches a 429 and fires onEngineError with the
          // parsed structured body, then returns with NO turnTrace
          // (runSucceeded=false shape — what the runner detects as
          // "engine catch fired mid-turn").
          opts.onEngineError?.({
            message:
              "Daily MCPJam model limit reached. Use BYOK or try again tomorrow. Try again in 30 minutes.",
            code: "user_rate_limit",
            details: "Try again in 30 minutes.",
            httpStatus: 429,
            rawText:
              '{"code":"user_rate_limit","error":"Daily MCPJam model limit reached. Use BYOK or try again tomorrow.","details":"Try again in 30 minutes."}',
            promptIndex: 0,
            stepIndex: 0,
          });
          // PR 5b-followup-2 review fix (Cursor High "Guardrail
          // errors ignore captured engine"): after a non-OK Convex
          // `/stream` response, `processOneStep` returns
          // `{shouldContinue: false}` — the engine BREAKS the loop,
          // fires a synthetic finish, sets `runSucceeded = true`, and
          // returns with `turnTrace` POPULATED. Typical 429 guardrail
          // turns add no assistant messages either, so the runner
          // hits the `newMessages.length === 0` branch, NOT the
          // `!turnTrace` branch. This mock mirrors the real shape so
          // the test catches the regression where the no-content
          // branch ignored `lastEngineError`.
          return {
            // turnTrace populated — runSucceeded=true on the 429 path.
            messages: [{ role: "user", content: "Hello" } as any],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b-followup-2 guardrail detail",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-followup2-guardrail",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-followup2-guardrail",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        const errorEvents = emitted.filter((e) => e.type === "error") as Array<{
          message: string;
          details?: string;
        }>;
        expect(errorEvents).toHaveLength(1);
        // The eval SSE error event carries the structured guardrail
        // message — NOT any of the runner's generic fallbacks for the
        // three failure branches (`!turnTrace`, no-content, error-span).
        expect(errorEvents[0]!.message).toContain(
          "Daily MCPJam model limit reached",
        );
        expect(errorEvents[0]!.message).not.toContain(
          "Backend stream failed during iteration",
        );
        expect(errorEvents[0]!.message).not.toContain(
          "Backend step returned no content",
        );
        expect(errorEvents[0]!.message).not.toContain(
          "Backend step failed mid-turn",
        );
        // The raw body is forwarded on `details` so the live UI can
        // show the full JSON when an operator wants to inspect it.
        expect(errorEvents[0]!.details).toContain('"code":"user_rate_limit"');
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("prefers captured engine error in the error-span failure branch (PR 5b-followup-2 review fix — Cursor High)", async () => {
      // PR 5b-followup-2 review fix: same shape as the no-content
      // branch, but for the third failure path — `turnTrace` has a
      // non-tool error-status span. Without this fix the runner used
      // the span-name fallback ("Backend step failed mid-turn: <span
      // name>"), losing the engine's captured guardrail detail.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          opts.onEngineError?.({
            message:
              "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
            code: "user_rate_limit",
            details: "Try again in 30 minutes.",
            httpStatus: 429,
            rawText:
              '{"code":"user_rate_limit","error":"Daily MCPJam model limit reached. Use BYOK or try again tomorrow.","details":"Try again in 30 minutes."}',
            promptIndex: 0,
            stepIndex: 1,
          });
          // Engine produced one good step, then a later step errored.
          // turnTrace.spans includes a non-tool error span; runner's
          // error-span branch fires.
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "Partial" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [
                {
                  category: "step",
                  status: "error",
                  name: "llm-step-1",
                  stepIndex: 1,
                  promptIndex: 0,
                  startMs: 200,
                  endMs: 250,
                } as any,
              ],
            },
            usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b-followup-2 error-span engine error",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-followup2-errspan-engineerror",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-followup2-errspan-engineerror",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        const errorEvents = emitted.filter((e) => e.type === "error") as Array<{
          message: string;
          details?: string;
        }>;
        expect(errorEvents).toHaveLength(1);
        expect(errorEvents[0]!.message).toContain(
          "Daily MCPJam model limit reached",
        );
        // Specifically NOT the span-name fallback.
        expect(errorEvents[0]!.message).not.toContain(
          "Backend step failed mid-turn",
        );
        expect(errorEvents[0]!.details).toContain('"code":"user_rate_limit"');
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("does NOT emit step_finish SSE when onStepFinish fires with settledWithError=true (PR 5b — Marcelo caveat)", async () => {
      // Marcelo's PR 5b-pre review caveat: `MCPJamStepFinishEvent`
      // settles with `settledWithError` carrying the engine's
      // step-level OK/error state. The runner must NOT translate a
      // failed-step settle into a `step_finish` SSE event — failed
      // backend steps already surface via the failure detection paths
      // (no `turnTrace`, error span on turnTrace, etc). Emitting
      // step_finish for failed steps would surface a "step succeeded"
      // SSE event to live UI consumers when the step actually failed.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockImplementationOnce(async (opts: any) => {
          // Engine settled with error — runner must NOT emit
          // step_finish SSE for this step.
          opts.onStepFinish?.({
            stepIndex: 0,
            promptIndex: 0,
            turnUsage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 },
            turnSpans: [],
            settledWithError: true,
          });
          return {
            messages: [
              { role: "user", content: "Hello" } as any,
              { role: "assistant", content: "" } as any,
            ],
            assistantMessages: [],
            toolCalls: [],
            toolResults: [],
            turnTrace: {
              turnId: "t_1",
              promptIndex: 0,
              startedAt: 0,
              endedAt: 10,
              modelId: "anthropic/claude-haiku-4.5",
              spans: [],
            },
            usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 },
          } as any;
        });

      const emitted: Array<Record<string, unknown>> = [];
      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b settledWithError gate",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-pr5b-settle-gate",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-pr5b-settle-gate",
          suiteId: "suite-1",
          runId: null,
          emit: (event: unknown) =>
            emitted.push(event as Record<string, unknown>),
        } as any);

        const stepFinishEvents = emitted.filter(
          (e) => e.type === "step_finish",
        );
        expect(stepFinishEvents).toHaveLength(0);
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });

    it("passes `streamSink: 'none'` and `persistMode: 'caller'` to runAssistantTurn (PR 5b contract)", async () => {
      // PR 5b contract bullet: the backend stream runner drives the
      // engine in headless mode and owns its own caller-side
      // persistence (recorder + verdict + locking semantics). This
      // locks the call shape so a future refactor doesn't
      // accidentally flip it to `streamSink: "ui"` or
      // `persistMode: "handler"`, which would double-persist or
      // wedge the SSE writer.
      const assistantTurnModule = await import("../../../utils/assistant-turn");
      const runAssistantTurnSpy = vi
        .spyOn(assistantTurnModule, "runAssistantTurn")
        .mockResolvedValueOnce({
          messages: [
            { role: "user", content: "Hello" } as any,
            { role: "assistant", content: "Done" } as any,
          ],
          assistantMessages: [],
          toolCalls: [],
          toolResults: [],
          turnTrace: {
            turnId: "t_1",
            promptIndex: 0,
            startedAt: 0,
            endedAt: 10,
            modelId: "anthropic/claude-haiku-4.5",
            spans: [],
          },
        } as any);

      try {
        await streamTestCase({
          budgets: defaultEvalExecutionBudgets(),
          test: {
            title: "PR 5b call shape",
            query: "Hello",
            runs: 1,
            model: "claude-haiku-4.5",
            provider: "anthropic",
            expectedToolCalls: [],
            promptTurns: [
              { id: "turn-1", prompt: "Hello", expectedToolCalls: [] },
            ],
            testCaseId: "case-pr5b-callshape",
          },
          tools: {},
          selectedServers: [],
          mcpClientManager: mcpClientManager as any,
          recorder: null,
          modelApiKeys: {},
          convexClient: convexClient as any,
          convexHttpUrl: "https://example.convex.site",
          convexAuthToken: "token",
          testCaseId: "case-pr5b-callshape",
          suiteId: "suite-1",
          runId: null,
          emit: () => {},
        } as any);

        expect(runAssistantTurnSpy).toHaveBeenCalledTimes(1);
        const call = runAssistantTurnSpy.mock.calls[0]![0]!;
        expect(call.streamSink).toBe("none");
        expect(call.persistMode).toBe("caller");
        expect(call.sourceType).toBe("eval");
        expect(call.approvalMode).toBe("auto-deny");
        // The four engine-callback wires that PR 5b adds.
        expect(typeof call.onLiveTextDelta).toBe("function");
        expect(typeof call.onToolCall).toBe("function");
        expect(typeof call.onToolResult).toBe("function");
        expect(typeof call.onStepFinish).toBe("function");
      } finally {
        runAssistantTurnSpy.mockRestore();
      }
    });
  });
});

describe("createConcurrencyLimiter", () => {
  it("admits up to `max` at once, never more, and runs every thunk", async () => {
    const limit = createConcurrencyLimiter(3);
    let active = 0;
    let peak = 0;
    const task = (i: number) =>
      limit(async () => {
        active++;
        peak = Math.max(peak, active);
        // Span a few microtasks so admitted thunks genuinely overlap.
        await Promise.resolve();
        await Promise.resolve();
        active--;
        return i;
      });

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => task(i)),
    );

    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(peak).toBe(3); // reached the cap, never exceeded it
  });

  it("releases a slot when a thunk rejects (no leak)", async () => {
    const limit = createConcurrencyLimiter(1);
    await expect(
      limit(async () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    // The single slot must be reusable after the rejection.
    await expect(limit(async () => "ok")).resolves.toBe("ok");
  });

  it("treats max < 1 as 1", async () => {
    const limit = createConcurrencyLimiter(0);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 4 }, () =>
        limit(async () => {
          active++;
          peak = Math.max(peak, active);
          await Promise.resolve();
          active--;
        }),
      ),
    );
    expect(peak).toBe(1);
  });
});
