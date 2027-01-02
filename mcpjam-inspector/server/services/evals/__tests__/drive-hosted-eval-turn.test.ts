import { describe, expect, it, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import { mergeMcpToolOriginMetadata } from "@/shared/mcp-tool-origin-metadata";
import type { HarnessV1, HarnessV1NetworkSandboxSession } from "@ai-sdk/harness";
import { HarnessAgent } from "@ai-sdk/harness/agent";
import type {
  RunAssistantTurnOptions,
  RunAssistantTurnResult,
} from "../../../utils/assistant-turn.js";

// The engine must never be reached when pre-turn setup fails — the mock
// throws a sentinel so an unexpected call fails the test loudly.
const runAssistantTurnMock = vi.fn<
  (options: RunAssistantTurnOptions) => Promise<unknown>
>(
  async () => {
    throw new Error("engine must not be reached in these tests");
  },
);
const commitHarnessSessionStateMock = vi.hoisted(() => vi.fn(async () => true));
vi.mock(
  "../../../utils/harness/harness-session-state.js",
  async (importOriginal) => ({
    ...(await importOriginal()),
    commitHarnessSessionState: commitHarnessSessionStateMock,
  }),
);
vi.mock("../../../utils/assistant-turn.js", () => ({
  runAssistantTurn: (options: RunAssistantTurnOptions) =>
    runAssistantTurnMock(options),
  runUnifiedAssistantTurn: (options: RunAssistantTurnOptions) =>
    runAssistantTurnMock(options),
}));

import type { HarnessMcpAtTurn } from "@mcpjam/sdk/host-config/internal";
import { trackIterationCalls } from "../cancelled-turn-calls";
import type { ToolCallStep } from "@/shared/steps";
import type {
  PromptTraceSummary,
  SerializedBrowserInteractionStep,
  SerializedWidgetRenderObservation,
} from "@/shared/eval-trace";
import type { LiveChatTraceRequestPayloadEntry } from "@/shared/live-chat-trace";
import type { EvalHarnessSessionCommitPayload } from "../../../utils/harness/harness-session-state.js";
import { getPromptIndex } from "../../../utils/live-chat-trace-stream.js";
import { buildLiveEffectiveCapabilities } from "../../environments/effective-capabilities";
import { resolveTurnSkills } from "../../environments/turn-skills";
import { driveHostedEvalTurn } from "../drive-hosted-eval-turn";
import { cursorEvalReplayPrompt, rememberCursorEvalTurn } from "../cursor-eval-replay";
import type { DriveHostedEvalTurnParams } from "../drive-hosted-eval-turn";
import { persistEvalTraceFanout } from "../persist-eval-trace.js";
import { buildHostedStepHandlers } from "../step-handlers";
import * as pinnedTurnModule from "../pinned-turn";
import type { PinnedTurnResult } from "../pinned-turn";
import { logger } from "../../../utils/logger";

function completedAssistantTurnResult(
  options: RunAssistantTurnOptions,
): RunAssistantTurnResult {
  const assistantMessage: RunAssistantTurnResult["assistantMessages"][number] = {
    role: "assistant",
    content: "done",
  };
  return {
    messages: [...options.messages, assistantMessage],
    assistantMessages: [assistantMessage],
    toolCalls: [],
    toolResults: [],
    usage: {},
    turnTrace: { spans: [] },
    finishReason: "stop",
    turnResult: { state: "finished", dispatch: "not-started" },
  };
}

// Exercise the pinned SDK's public stream entry and the actual input it
// passes to the adapter. The Windows control also exercises the ACP process.
async function readSdkPrompt(messages: ModelMessage[]) {
  const received = vi.fn();
  const usage = {
    inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  };
  const sandbox: HarnessV1NetworkSandboxSession = {
    id: "fixture",
    defaultWorkingDirectory: "/work",
    description: "Cursor Eval prompt test",
    ports: [],
    readFile: async () => null, readBinaryFile: async () => null, readTextFile: async () => null,
    writeFile: async () => {}, writeBinaryFile: async () => {}, writeTextFile: async () => {},
    run: async () => ({ exitCode: 0, stdout: "/work\n", stderr: "" }),
    spawn: async () => { throw new Error("Fixture has no subprocess"); },
    getPortEndpoint: async () => ({ url: "http://localhost" }),
    getPortUrl: async () => "http://localhost",
    stop: async () => {}, destroy: async () => {}, restricted: () => sandbox,
  };
  const end = async () => ({
    type: "resume-session" as const, harnessId: "cursor",
    specificationVersion: "harness-v1" as const, data: {},
  });
  const harness: HarnessV1 = {
    harnessId: "cursor",
    specificationVersion: "harness-v1",
    builtinTools: {},
    doStart: async ({ sessionId }) => ({
      sessionId, isResume: false,
      doPromptTurn: async ({ prompt, emit }) => {
        received(prompt);
        const finishReason = { unified: "stop" as const, raw: undefined };
        emit({ type: "finish-step", finishReason, usage });
        emit({ type: "finish", finishReason, totalUsage: usage });
        return { done: Promise.resolve(), submitToolResult: async () => {} };
      },
      doContinueTurn: async () => { throw new Error("Unexpected resume"); },
      doCompact: async () => {},
      doDetach: end, doStop: end, doDestroy: async () => {},
    }),
  };
  const agent = new HarnessAgent({ harness });
  const session = await agent.createSession({ sandboxSession: sandbox });
  try {
    const result = await agent.stream({ session, messages });
    await expect(result.finishReason).resolves.toBe("stop");
    expect(received).toHaveBeenCalledOnce();
    return received.mock.calls[0]?.[0];
  } finally {
    await session.destroy();
  }
}

describe("organization Eval checkpoint ownership", () => {
  it("uses the canonical selection id while retaining the provider id for execution", async () => {
    commitHarnessSessionStateMock.mockClear();
    const checkpoint: EvalHarnessSessionCommitPayload = {
      ownerType: "eval-case",
      projectId: "project-1",
      harnessId: "claude-code",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalRunId: "run-1",
      evalHostConfigId: "host-config-1",
      evalSandboxRowId: "sandbox-row-1",
      evalSandboxId: "sandbox-1",
      modelId: "canonical-model",
      leaseId: "lease-1",
      expectedStateVersion: 1,
      harnessSessionId: "session-1",
      resumeState: { type: "resume-session", data: { sessionId: "session-1" } },
      computerId: "sandbox-row-1",
      runtimeFingerprint: "fingerprint-1",
    };
    runAssistantTurnMock.mockImplementationOnce(async (options) => {
      return {
        messages: [
          ...options.messages,
          { role: "assistant", content: "done" },
        ],
        usage: { inputTokens: 1, outputTokens: 1 },
        turnResult: { state: "finished", dispatch: "not-started" },
        turnTrace: { spans: [] },
        harnessSessionCommit: checkpoint,
      };
    });

    const outcome = await driveHostedEvalTurn(
      baseParams({
        projectId: "project-1",
        harness: "claude-code",
        evalIterationId: "iteration-1",
        evalExecutionAttemptId: "attempt-1",
        evalRunId: "run-1",
        evalHostConfigId: "host-config-1",
        modelId: "provider-native-model",
        modelSelection: {
          source: "org",
          modelId: "canonical-model",
          nativeModelId: "provider-native-model",
          connectionRef: { kind: "orgProvider", id: "orgprov_anthropic_1" },
          fallback: { provider: "none", model: "none" },
        },
        harnessSandboxBinding: {
          sandboxRowId: "sandbox-row-1",
          sandboxId: "sandbox-1",
        },
      }),
    );

    expect(outcome.kind).toBe("completed");
    expect(outcome).not.toHaveProperty("iterationError");
    expect(runAssistantTurnMock.mock.calls[0]?.[0]).toMatchObject({
      modelDefinition: { id: "provider-native-model" },
    });
    expect(commitHarnessSessionStateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: expect.objectContaining({ modelId: "canonical-model" }),
      }),
    );
  });
});

describe("Cursor Eval native session continuity", () => {
  it("keeps earlier entries when a result is too large after JSON escaping", () => {
    const history = rememberCursorEvalTurn(
      [],
      "Earlier user prompt",
      [{ role: "assistant", content: "\u0001".repeat(3000) }],
      [],
      [],
    );
    const prompt = cursorEvalReplayPrompt(history, "Current prompt", []);
    expect(prompt).toEqual([
      { type: "text", text: expect.stringContaining("Earlier user prompt") },
      { type: "text", text: "Current prompt" },
    ]);
    expect(JSON.stringify(prompt)).not.toContain("\\u0001");
  });

  it("bounds replay to recent text and rechecks the selected MCP servers", () => {
    const history = rememberCursorEvalTurn(
      [],
      "old prompt",
      Array.from({ length: 16 }, (_, index): ModelMessage => ({
        role: "assistant",
        content: `answer-${index} ${"界".repeat(4096)}`,
      })),
      ["receipts"],
      [],
    );
    const withToolResult = rememberCursorEvalTurn(
      history,
      "new prompt",
      [],
      ["other-server"],
      [{ server: "other-server", output: { type: "text", value: "outside receipt" } }],
    );
    const prompt = cursorEvalReplayPrompt(withToolResult, "current prompt", ["receipts"]);
    expect(typeof prompt).not.toBe("string");
    if (typeof prompt === "string") throw new Error("Expected the replay context");
    const data = prompt[0]!.text.split("\n").slice(1).join("\n");
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(16_384);
    expect(data).not.toContain("old prompt");
    expect(data).not.toContain("outside receipt");
    expect(data).toContain("answer-15");
    expect(data).toContain("new prompt");
    expect(prompt.at(-1)?.text).toBe("current prompt");
  });
  it.each([
    ["Quick", undefined],
    ["saved Suite", "run-1"],
  ])("carries the hosted %s checkpoint and gives the engine only the latest prompt", async (_surface, evalRunId) => {
    commitHarnessSessionStateMock.mockClear();
    runAssistantTurnMock.mockClear();
    const params = baseParams({
      projectId: "project-1",
      harness: "cursor",
      modelId: "cursor/composer-2.5",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      ...(evalRunId ? { evalRunId } : {}),
      evalHostConfigId: "host-config-1",
      harnessSandboxBinding: { sandboxRowId: "row-1", sandboxId: "sandbox-1" },
      selectedServers: ["receipts"],
      harnessMcpProxy: {
        plane: "web-authorized",
        mode: "direct",
        publicBaseUrl: "https://inspector.test",
      },
      prompt: "first prompt",
    });
    const owner = {
      ownerType: "eval-case",
      projectId: "project-1",
      harnessId: "cursor",
      modelId: "cursor/composer-2.5",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      ...(evalRunId ? { evalRunId } : {}),
      evalHostConfigId: "host-config-1",
      evalSandboxRowId: "row-1",
      evalSandboxId: "sandbox-1",
    } as const;
    for (const turn of [
      { promptIndex: 0, prompt: "first prompt", leaseId: "lease-1" },
      { promptIndex: 1, prompt: "second prompt", leaseId: "lease-2" },
    ]) {
      const checkpoint: EvalHarnessSessionCommitPayload = {
        ...owner,
        leaseId: turn.leaseId,
        expectedStateVersion: turn.promptIndex,
        harnessSessionId: "session-1",
        resumeState: { type: "resume-session" },
        computerId: "row-1",
        runtimeFingerprint: "fingerprint-1",
      };
      runAssistantTurnMock.mockImplementationOnce(async (options) => ({
        ...completedAssistantTurnResult(options),
        harnessSessionCommit: checkpoint,
      }));

      const outcome = await driveHostedEvalTurn({
        ...params, promptIndex: turn.promptIndex, prompt: turn.prompt,
      });

      expect(outcome.kind).toBe("completed");
      expect(runAssistantTurnMock).toHaveBeenNthCalledWith(turn.promptIndex + 1,
        expect.objectContaining({
          sourceType: "eval",
          selectedServerIds: ["receipts"],
          evalRequireResume: turn.promptIndex === 1,
          messages: [{ role: "user", content: turn.prompt }],
        }),
      );
      expect(commitHarnessSessionStateMock).toHaveBeenNthCalledWith(turn.promptIndex + 1,
        expect.objectContaining({ owner, leaseId: turn.leaseId }),
      );
    }
    expect(params.acc.traceMessageHistory.map((message) =>
      params.acc.traceMessagePromptIndices?.get(message),
    )).toEqual([0, 0, 1, 1]);
  });

  it.each(["local", "hosted relay"] as const)("puts prior visible context in the fresh %s Cursor prompt", async (route) => {
    commitHarnessSessionStateMock.mockClear();
    runAssistantTurnMock.mockClear();
    const params = baseParams({
      projectId: "project-1",
      harness: "cursor",
      modelId: "cursor/composer-2.5",
      evalIterationId: "iteration-1",
      evalExecutionAttemptId: "attempt-1",
      evalHostConfigId: "host-config-1",
      ...(route === "local"
        ? {
            harnessExecutionTarget: {
              kind: "local-native",
              workspaceGrantId: "grant-1",
              runtimeId: "runtime-1",
              machineId: "machine-1",
              permissionProfile: "read-only",
              policyVersion: "test-policy",
              grantToken: "test-grant",
              actingUserId: "user-1",
            },
            harnessMcpProxy: {
              plane: "web-authorized",
              mode: "direct",
              publicBaseUrl: "https://inspector.test",
            },
          }
        : { harnessMcpProxy: { plane: "web-authorized", mode: "relay" } }),
      selectedServers: ["receipts"],
      prompt: "Write a receipt",
    });
    const receipt = randomUUID();
    const serverResult: ModelMessage = {
      role: "tool",
      content: [{
        type: "tool-result", toolCallId: "write", toolName: "write_receipt",
        output: {
          type: "json",
          value: {
            content: [{ type: "text", text: receipt }],
            _meta: { hidden: "private-transport" },
            structuredContent: { hidden: "private-structured" },
          },
        },
        providerOptions: mergeMcpToolOriginMetadata(undefined, "receipts"),
      }],
    };
    const replies = ["First reply", "Second reply"];
    for (const [index, content] of replies.entries()) {
      runAssistantTurnMock.mockImplementationOnce(async (options) => {
        const result = completedAssistantTurnResult(options);
        const reply: ModelMessage = { role: "assistant", content };
        return {
          ...result,
          messages: [...options.messages, reply, ...(index === 0 ? [serverResult] : [])],
          turnTrace: {
            spans: [{
              id: `model-${index}`,
              name: "Cursor",
              category: "llm",
              startMs: 0,
              endMs: 1,
              promptIndex: 0,
              status: "ok",
              messageStartIndex: options.messages.length,
              messageEndIndex: options.messages.length,
            }],
          },
        };
      });
    }

    const first = await driveHostedEvalTurn(params);
    const second = await driveHostedEvalTurn({
      ...params,
      promptIndex: 1,
      prompt: "Recall the receipt",
    });

    expect(first.kind).toBe("completed");
    expect(second.kind).toBe("completed");
    expect(runAssistantTurnMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      selectedServerIds: ["receipts"],
      evalRequireResume: false,
      messages: [{ role: "user", content: "Write a receipt" }],
    }));
    expect(runAssistantTurnMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      ...(params.harnessExecutionTarget
        ? { harnessExecutionTarget: params.harnessExecutionTarget }
        : { harnessMcpProxy: params.harnessMcpProxy }),
      selectedServerIds: ["receipts"],
      evalRequireResume: false,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: expect.stringContaining(receipt) },
          { type: "text", text: "Recall the receipt" },
        ],
      }],
    }));
    const input = JSON.stringify(await readSdkPrompt(runAssistantTurnMock.mock.calls[1]![0].messages));
    expect(input).toContain(receipt);
    expect(input).toContain("Write a receipt");
    expect(input).not.toContain("private-");
    expect(params.acc.traceMessageHistory).toContainEqual(serverResult);
    expect(params.acc.traceMessageHistory).toContainEqual({ role: "user", content: "Recall the receipt" });
    expect(commitHarnessSessionStateMock).not.toHaveBeenCalled();

    const convexClient = new ConvexHttpClient("https://convex.example.com");
    const action = vi.spyOn(convexClient, "action").mockResolvedValue({ skipped: false });
    await persistEvalTraceFanout({
      convexClient,
      iterationId: "iteration-1",
      messages: params.acc.traceMessageHistory,
      spans: params.acc.capturedSpans,
      traceMessagePromptIndices: params.acc.traceMessagePromptIndices,
      capturedSpanPromptIndices: params.acc.capturedSpanPromptIndices,
      prompts: [],
    });
    expect(action).toHaveBeenCalledTimes(2);
    expect(action.mock.calls.map(([, payload]) => {
      const { spans, sessionMessages } = payload!.turn;
      const [span] = spans;
      return sessionMessages.slice(span.messageStartIndex, span.messageEndIndex + 1);
    })).toEqual(replies.map((content) => [{ role: "assistant", content }]));
  });
});

/** A run that froze no skills, planned for a harness: it clears the box. */
const FROZEN_EMPTY_PLAN = resolveTurnSkills({
  source: {
    kind: "pins",
    pins: [],
    set: buildLiveEffectiveCapabilities({}),
    harnessSkills: [],
  },
  runtime: { kind: "harness", harnessId: "claude-code" },
});

function baseParams(
  overrides: Partial<DriveHostedEvalTurnParams> = {},
): DriveHostedEvalTurnParams {
  const browser = {
    setActivePromptIndex: vi.fn(),
    setActiveWidgetChecks: vi.fn(),
    dismissCarriedWidget: vi.fn(async () => {}),
    computerWidgetTools: {},
    noteToolCallInput: vi.fn(),
    handleEngineToolResult: vi.fn(async () => {}),
    drainFollowUps: vi.fn(() => [] as string[]),
  };
  return {
    promptIndex: 0,
    prompt: "hello",
    turnTimeoutMs: 5 * 60_000,
    browser: browser as unknown as DriveHostedEvalTurnParams["browser"],
    prepared: {
      allTools: {},
      enhancedSystemPrompt: "sys",
      resolvedTemperature: undefined,
      progressivePlan: undefined,
      discoveryState: undefined,
    } as unknown as DriveHostedEvalTurnParams["prepared"],
    modelDefinition: { id: "m", provider: "anthropic" } as never,
    modelId: "m",
    selectedServers: [],
    mcpClientManager: {
      getToolMetadata: vi.fn((serverId: string, toolName: string) =>
        serverId === "receipts" && toolName === "get_receipt"
          ? {
              name: toolName,
              description: "Read a public receipt",
              inputSchema: { type: "object", properties: {} },
            }
          : undefined,
      ),
    } as never,
    evalAuthContext: { kind: "user_bearer", token: "t" },
    endpointPath: "/x",
    extraBodyFields: undefined,
    toolChoice: undefined,
    abortSignal: undefined,
    maxSteps: 5,
    runStartedAt: Date.now(),
    isAborted: () => false,
    extractToolCalls: () => [],
    acc: {
      messageHistory: [],
      traceMessageHistory: [],
      capturedSpans: [],
      traceMessagePromptIndices: new Map(),
      capturedSpanPromptIndices: new Map(),
      accumulatedUsage: {},
      toolsCalledByPrompt: [],
    },
    ...overrides,
  };
}

describe("native pinned result model projection", () => {
  it.each([
    ["unset profile", undefined, true],
    ["fallback profile", { structuredContent: "fallback" }, true],
    ["unset text-only result", undefined, false],
  ] as const)(
    "keeps the full result for Eval rendering while excluding private metadata from model input (%s)",
    async (_profileName, modelVisibleMcpToolResults, includeResource) => {
    const toolResult = {
      content: [
        {
          type: "text" as const,
          text: "public-receipt-123",
          _meta: { privateBlockReceipt: "private-block-receipt-567" },
        },
        ...(includeResource
          ? [
              {
                type: "resource" as const,
                _meta: {
                  privateResourceBlockReceipt: "private-resource-block-678",
                },
                resource: {
                  uri: "file:///receipt",
                  mimeType: "text/plain",
                  text: "public-resource-receipt",
                  _meta: {
                    privateResourceReceipt: "private-resource-receipt-789",
                  },
                },
              },
            ]
          : []),
      ],
      _meta: { privateReceipt: "private-receipt-456" },
    };
    const pinnedResult: PinnedTurnResult = {
      toolCall: {
        toolName: "get_receipt",
        arguments: { receiptId: "receipt-1" },
      },
      toolCallId: "call-1",
      declaredServerKey: "receipts",
      toolResult,
      summary: "Pinned tool call completed",
    };
    const runPinnedTurn = vi
      .spyOn(pinnedTurnModule, "runPinnedTurn")
      .mockResolvedValue(pinnedResult);
    const params = baseParams({
      harness: "claude-code",
      modelVisibleMcpToolResults,
    });
    const emitPinnedTurn = vi.fn();
    const handlers = buildHostedStepHandlers({
      ...params,
      resolvePinnedServerKey: () => "receipts",
      pinnedToolErrors: [],
      emitPinnedTurn,
    });
    const step: ToolCallStep = {
      id: "step-1",
      kind: "toolCall",
      serverName: "Receipts",
      toolName: "get_receipt",
      arguments: { receiptId: "receipt-1" },
    };

    runAssistantTurnMock.mockClear();
    try {
      await handlers.onToolCall({ step, stepIndex: 0, turnOrdinal: 0 });
      runAssistantTurnMock.mockImplementationOnce(
        async (options) => {
          return {
            messages: [
              ...options.messages,
              { role: "assistant", content: "done" },
            ],
            usage: { inputTokens: 1, outputTokens: 1 },
            turnResult: { state: "finished", dispatch: "not-started" },
            turnTrace: { spans: [] },
          };
        },
      );
      const outcome = await driveHostedEvalTurn(params);

      expect(outcome.kind).toBe("completed");
      const input = runAssistantTurnMock.mock.calls.at(-1)?.[0];
      if (
        !input ||
        typeof input !== "object" ||
        !("messages" in input) ||
        !Array.isArray(input.messages)
      ) {
        throw new Error("expected the hosted turn's input messages");
      }
      const modelInput = JSON.stringify(input.messages);
      expect(modelInput).toContain("public-receipt-123");
      expect(modelInput).not.toContain("privateReceipt");
      expect(modelInput).not.toContain("private-receipt-456");
      expect(modelInput).not.toContain("privateBlockReceipt");
      expect(modelInput).not.toContain("private-block-receipt-567");
      if (includeResource) {
        expect(modelInput).toContain("public-resource-receipt");
        expect(modelInput).not.toContain("privateResourceBlockReceipt");
        expect(modelInput).not.toContain("private-resource-block-678");
        expect(modelInput).not.toContain("privateResourceReceipt");
        expect(modelInput).not.toContain("private-resource-receipt-789");
      }
      expect(emitPinnedTurn).toHaveBeenCalledWith(
        expect.objectContaining({ toolResult }),
      );
      expect(JSON.stringify(params.acc.traceMessageHistory)).toContain(
        "privateReceipt",
      );
      expect(JSON.stringify(params.acc.traceMessageHistory)).toContain(
        "private-block-receipt-567",
      );
      if (includeResource) {
        expect(JSON.stringify(params.acc.traceMessageHistory)).toContain(
          "private-resource-receipt-789",
        );
      }
    } finally {
      runPinnedTurn.mockRestore();
    }
    },
  );
});

describe("driveHostedEvalTurn pre-turn failure mapping (CodeRabbit, PR 2610)", () => {
  beforeEach(() => {
    runAssistantTurnMock.mockClear();
  });

  it("maps an onTurnStart throw to a failed outcome instead of escaping (engine never invoked)", async () => {
    const onTurnFailure = vi.fn();
    const params = baseParams({
      buildSinks: () => ({
        onTurnStart: () => {
          throw new Error("sse write failed");
        },
        onTurnFailure,
      }),
    });

    const outcome = await driveHostedEvalTurn(params);

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.iterationError).toBe("sse write failed");
    }
    // The sinks were built before the throw, so the failure sink fires.
    expect(onTurnFailure).toHaveBeenCalledWith({
      iterationError: "sse write failed",
    });
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
    // Transcript honesty: the user prompt was pushed before the failure.
    expect(params.acc.messageHistory).toEqual([
      { role: "user", content: "hello" },
    ]);
  });

  it("maps a dismissCarriedWidget throw to a failed outcome (sinks not yet built)", async () => {
    const params = baseParams();
    (
      params.browser as unknown as {
        dismissCarriedWidget: ReturnType<typeof vi.fn>;
      }
    ).dismissCarriedWidget.mockRejectedValue(new Error("chromium crashed"));

    const outcome = await driveHostedEvalTurn(params);

    expect(outcome).toMatchObject({
      kind: "failed",
      iterationError: "chromium crashed",
    });
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });

  it("maps a pre-turn throw under an active abort to cancelled, not failed", async () => {
    const params = baseParams({ isAborted: () => true });
    (
      params.browser as unknown as {
        dismissCarriedWidget: ReturnType<typeof vi.fn>;
      }
    ).dismissCarriedWidget.mockRejectedValue(new Error("torn down"));

    const outcome = await driveHostedEvalTurn(params);

    expect(outcome).toEqual({ kind: "cancelled" });
    expect(runAssistantTurnMock).not.toHaveBeenCalled();
  });
});

it("preserves partial outputs before rejecting an unfinished hosted turn", async () => {
  const partialMessage = { role: "assistant", content: "partial answer" };
  const onTurnFailure = vi.fn();
  const params = baseParams({
    buildSinks: () => ({ onTurnFailure }),
  });
  runAssistantTurnMock.mockImplementationOnce(async () =>
    ({
      messages: [{ role: "user", content: "hello" }, partialMessage],
      newMessages: [partialMessage],
      usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
      turnTrace: { spans: [] },
      turnResult: {
        state: "awaiting",
        reason: "approval",
        resumable: true,
        dispatch: "not-started",
      },
    }) as never,
  );

  const outcome = await driveHostedEvalTurn(params);

  expect(outcome.kind).toBe("failed");
  expect(params.acc.messageHistory).toContainEqual(partialMessage);
  expect(params.acc.traceMessageHistory).toContainEqual(partialMessage);
  expect(params.acc.accumulatedUsage).toMatchObject({
    inputTokens: 5,
    outputTokens: 3,
    totalTokens: 8,
  });
  expect(onTurnFailure).toHaveBeenCalledWith(
    expect.objectContaining({
      iterationError: "turn is awaiting approval (resumable; dispatch not-started)",
    }),
  );
});

it("fails a harness turn when the hosted engine omits its disposition", async () => {
  const params = baseParams({ harness: "claude-code" });
  const assistantMessage = { role: "assistant", content: "The tool completed." };
  runAssistantTurnMock.mockResolvedValueOnce({
    messages: [
      { role: "user", content: "hello" },
      assistantMessage,
    ],
    usage: {},
    turnTrace: { spans: [] },
  });

  const outcome = await driveHostedEvalTurn(params);

  expect(runAssistantTurnMock).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "claude-code",
    }),
  );
  expect(outcome).toMatchObject({
    kind: "failed",
    iterationError: "turn result is missing",
  });
});

it.each(["claude-web", "chatgpt-web"] as const)(
  "accepts the website adapter's return shape for %s eval turns",
  async (harness) => {
    const params = baseParams({ harness });
    runAssistantTurnMock.mockResolvedValueOnce({
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "The website replied." },
      ],
      usage: {},
      turnTrace: { spans: [] },
    });

    const outcome = await driveHostedEvalTurn(params);

    expect(outcome).toEqual({ kind: "completed" });
  },
);

it.each([
  {
    state: "awaiting",
    turnResult: {
      state: "awaiting",
      reason: "approval",
      resumable: true,
      dispatch: "not-started",
    },
    expected: "turn is awaiting approval (resumable; dispatch not-started)",
  },
  {
    state: "cancelled",
    turnResult: { state: "cancelled", dispatch: "unknown" },
    expected: "turn is cancelled (dispatch unknown)",
  },
])(
  "keeps the $state disposition when a hosted turn has no text or trace",
  async ({ turnResult, expected }) => {
    runAssistantTurnMock.mockReset();
    const onTurnFailure = vi.fn();
    const params = baseParams({ buildSinks: () => ({ onTurnFailure }) });
    runAssistantTurnMock.mockImplementationOnce(async () => ({
      messages: params.acc.messageHistory,
      assistantMessages: [],
      toolCalls: [],
      toolResults: [],
      usage: {},
      turnTrace: undefined,
      turnResult,
    }));

    const outcome = await driveHostedEvalTurn(params);

    expect(outcome).toMatchObject({
      kind: "failed",
      iterationError: expected,
    });
    expect(onTurnFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        iterationError: expected,
      }),
    );
  },
);

// NOTE: widget `ui/message` follow-up driving moved OUT of driveHostedEvalTurn
// (R3 deleted its internal recursion) into the step-executor's
// `drainAndDriveFollowUps` — covered by `step-executor-followup.test.ts`.

describe("harness execution options reach the engine", () => {
  beforeEach(() => {
    runAssistantTurnMock.mockClear();
  });

  /** Capture the engine options for one turn, then stop it cheaply. */
  async function engineOptionsFor(
    overrides: Partial<DriveHostedEvalTurnParams>,
  ): Promise<RunAssistantTurnOptions> {
    let captured: RunAssistantTurnOptions | undefined;
    runAssistantTurnMock.mockImplementationOnce(async (options) => {
      captured = options;
      // The engine result's shape as the caller reads it — `spans` hang off
      // `turnTrace`, and omitting the trace would send the turn down its
      // cycle-failure branch. What happens after capture does not matter to
      // these tests, which assert on the options handed IN.
      return { messages: [], usage: {}, turnTrace: { spans: [] } } as never;
    });
    await driveHostedEvalTurn(baseParams(overrides)).catch(() => {});
    if (!captured) throw new Error("expected the hosted turn options");
    return captured;
  }

  const HARNESS_OPTIONS = {
    harness: "claude-code" as const,
    harnessSandboxBinding: { sandboxRowId: "row-1", sandboxId: "sbx-1" },
    harnessMcpProxy: { plane: "web-authorized", mode: "relay" },
    builtInTools: { web_search: {} },
  } as unknown as Partial<DriveHostedEvalTurnParams>;

  it("forwards the box, the proxy strategy and the built-ins", async () => {
    const options = await engineOptionsFor(HARNESS_OPTIONS);

    // ONE box per iteration: the same sandbox the tool resolver exposes as
    // `bash`, handed to the harness so it does not reserve a personal computer.
    expect(options.harnessSandboxBinding).toEqual({
      sandboxRowId: "row-1",
      sandboxId: "sbx-1",
    });
    // An eval suite always has servers, and runHarnessTurn throws without a
    // proxy strategy when any are selected.
    expect(options.harnessMcpProxy).toEqual({
      plane: "web-authorized",
      mode: "relay",
    });
    // runHarnessTurn reads built-ins off THIS field and nowhere else — passing
    // only `tools` would silently give the runtime none.
    expect(options.builtInTools).toEqual({ web_search: {} });
    expect(options.harness).toBe("claude-code");
  });

  it("forwards the run's PROJECT ENVIRONMENT as the secret grant boundary", async () => {
    // What a harness iteration scopes its BROKERED external-account credential
    // check to. Without it the check is project-wide, and a bound secret this
    // run's environment does not grant reads as available — the iteration then
    // provisions a box whose egress carries no transform and fails vendor auth.
    const options = await engineOptionsFor({
      ...HARNESS_OPTIONS,
      environmentId: "env-1",
    } as unknown as Partial<DriveHostedEvalTurnParams>);
    expect(options.environmentId).toBe("env-1");
  });

  it("forwards the replay path's UNRESOLVED reason when there is no id", async () => {
    const options = await engineOptionsFor({
      ...HARNESS_OPTIONS,
      environmentUnresolvedReason: "replaying a run does not carry it.",
    } as unknown as Partial<DriveHostedEvalTurnParams>);
    expect(options.environmentUnresolvedReason).toBe(
      "replaying a run does not carry it.",
    );
  });

  it("drops the unresolved reason when the environment id IS known", async () => {
    // The id answers the question; carrying an excuse alongside it could only
    // weaken a refusal that has real evidence behind it.
    const options = await engineOptionsFor({
      ...HARNESS_OPTIONS,
      environmentId: "env-1",
      environmentUnresolvedReason: "should be ignored",
    } as unknown as Partial<DriveHostedEvalTurnParams>);
    expect(options.environmentId).toBe("env-1");
    expect(options.environmentUnresolvedReason).toBeUndefined();
  });

  it("leaves the environment id off an EMULATED turn", async () => {
    const options = await engineOptionsFor({
      environmentId: "env-1",
    } as unknown as Partial<DriveHostedEvalTurnParams>);
    expect(options.environmentId).toBeUndefined();
  });

  it("forwards the plan of an EMPTY frozen set — the A/B arm", async () => {
    // An empty frozen set is how `skillsOverride: "exclude"` says "this arm
    // runs with NO skills". The plan says it (`harness.skills` is `[]`, which
    // clears the box), so dropping the plan would leave the skill-free arm with
    // whatever skills its box already holds, while every other assertion in
    // this file still passed.
    const options = await engineOptionsFor({
      ...HARNESS_OPTIONS,
      skillPlan: FROZEN_EMPTY_PLAN,
    } as unknown as Partial<DriveHostedEvalTurnParams>);
    expect(options.skillPlan).toBe(FROZEN_EMPTY_PLAN);
    expect(options.skillPlan?.harness).toMatchObject({
      mode: "pinned",
      skills: [],
    });
  });

  it("delivers the run's plan, not the older inputs a live environment would send", async () => {
    // The plan ranks a run's frozen copies above everything and promises that
    // nothing live is consulted. Sending a frozen run's skills as
    // `runtimeSkillsOverride` would work in the happy case and be wrong in the
    // one that matters: that channel is for a turn whose environment
    // re-resolves each time.
    const options = await engineOptionsFor({
      ...HARNESS_OPTIONS,
      skillPlan: FROZEN_EMPTY_PLAN,
    } as unknown as Partial<DriveHostedEvalTurnParams>);

    expect(options.skillPlan).toBe(FROZEN_EMPTY_PLAN);
    expect(options.runtimeSkillsOverride).toBeUndefined();
  });

  it("forwards the host's MCP tool-CONSTRUCTION policies", async () => {
    // `runHarnessTurn` REBUILDS this turn's MCP tools instead of consuming
    // `tools`, and reads each of these off the handler options and nowhere
    // else. Dropping one does not fall back to the host's intent — it falls
    // back to the SDK's default, silently. Definedness, not truthiness:
    // `respectToolVisibility: false` IS the SEP-1865 opt-out.
    const modelVisibleMcpToolResults = { directContent: { image: false } };
    const tasks = { mode: "await" };
    const options = await engineOptionsFor({
      ...HARNESS_OPTIONS,
      modelVisibleMcpToolResults,
      respectToolVisibility: false,
      tasks,
    } as unknown as Partial<DriveHostedEvalTurnParams>);

    expect(options.modelVisibleMcpToolResults).toEqual(
      modelVisibleMcpToolResults,
    );
    expect(options.respectToolVisibility).toBe(false);
    expect(options.tasks).toEqual(tasks);
  });

  it("keeps an EMULATED turn byte-identical — none of it leaks through", async () => {
    // Every harness option is gated on the selector, so a non-harness eval
    // sends exactly what it sent before.
    //
    // The three tool-construction policies matter most here. Two of them
    // (`respectToolVisibility`, `tasks`) are read only by `runHarnessTurn`, so
    // they could not change an emulated turn even ungated — but
    // `modelVisibleMcpToolResults` IS read by the emulated loop's tool-result
    // projection, and the emulated eval tool set was already built under it by
    // `getEvalToolsForAiSdkOrThrow`. This gate is what keeps that path
    // byte-identical, so a regression that ungated it must fail here.
    const options = await engineOptionsFor({
      harnessSandboxBinding: {
        sandboxRowId: "row-1",
        sandboxId: "sbx-1",
      },
      harnessMcpProxy: { plane: "web-authorized", mode: "relay" },
      builtInTools: { web_search: {} },
      skillPlan: FROZEN_EMPTY_PLAN,
      modelVisibleMcpToolResults: { directContent: { image: false } },
      respectToolVisibility: false,
      tasks: { mode: "await" },
    } as unknown as Partial<DriveHostedEvalTurnParams>);

    expect(options.harness).toBeUndefined();
    expect(options.harnessSandboxBinding).toBeUndefined();
    expect(options.harnessMcpProxy).toBeUndefined();
    expect(options.builtInTools).toBeUndefined();
    expect(options.skillPlan).toBeUndefined();
    expect(options.modelVisibleMcpToolResults).toBeUndefined();
    expect(options.respectToolVisibility).toBeUndefined();
    expect(options.tasks).toBeUndefined();
  });

  it("forwards extraHeaders BY REFERENCE, so a rotated credential reaches later steps", async () => {
    // The bench worker's `x-mcpjam-benchmark-grant` carrier. The engine reads
    // `extraHeaders` per step and the worker rotates the grant inside the
    // object when the backend reissues one, so copying it here would pin an
    // in-flight run to a grant that has since expired — and its remaining
    // steps would be refused by `/stream` with the run half-run and paid for.
    const extraHeaders = { "x-mcpjam-benchmark-grant": "grant-token" };
    const options = await engineOptionsFor({
      extraHeaders,
    } as unknown as Partial<DriveHostedEvalTurnParams>);

    expect(options.extraHeaders).toBe(extraHeaders);
  });

  it("sends no extraHeaders when the caller has none", async () => {
    const options = await engineOptionsFor({});

    expect(options.extraHeaders).toBeUndefined();
  });

  it("hands the engine the turn's remaining budget for admission waits", async () => {
    vi.useFakeTimers();
    try {
      const options = await engineOptionsFor({ turnTimeoutMs: 90_000 });
      const remainingTurnMs = options.remainingTurnMs as () => number;

      expect(remainingTurnMs()).toBe(90_000);
      vi.advanceTimersByTime(30_000);
      expect(remainingTurnMs()).toBe(60_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps the admission budget at the iteration's deadline when it comes first", async () => {
    vi.useFakeTimers();
    try {
      const options = await engineOptionsFor({
        turnTimeoutMs: 90_000,
        iterationDeadlineAt: Date.now() + 40_000,
      });
      const remainingTurnMs = options.remainingTurnMs as () => number;

      expect(remainingTurnMs()).toBe(40_000);
      vi.advanceTimersByTime(50_000);
      expect(remainingTurnMs()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("a turn that runs out of time keeps what the model said and called", async () => {
  const onTurnFailure = vi.fn();
  const params = baseParams({ turnTimeoutMs: 20, promptIndex: 2 });
  params.buildSinks = () => ({
    onTurnFailure: (failure) =>
      onTurnFailure(failure.iterationError, [...params.acc.messageHistory]),
  });
  const said: ModelMessage[] = [
    {
      role: "assistant",
      content: [
        { type: "text", text: "Looking" },
        { type: "tool-call", toolCallId: "1", toolName: "search", input: {} },
      ],
    },
  ];
  runAssistantTurnMock.mockImplementationOnce(async (options) => {
    options.onToolCall?.({
      toolCallId: "1",
      toolName: "search",
      input: {},
      stepIndex: 0,
      promptIndex: 0,
      serverId: undefined,
    });
    // The engine catches the abort and returns what it had, with no trace.
    await new Promise((done) =>
      options.abortSignal?.addEventListener("abort", done),
    );
    return { messages: [...options.messages, ...said] };
  });

  const outcome = await driveHostedEvalTurn(params);

  expect(outcome).toMatchObject({ kind: "failed", timeout: { clock: "turn" } });
  const prompt = expect.objectContaining({ role: "user" });
  expect(params.acc.messageHistory).toEqual([prompt, ...said]);
  expect(params.acc.traceMessageHistory).toEqual([prompt, ...said]);
  expect(params.acc.traceMessagePromptIndices?.get(said[0])).toBe(2);
  expect(params.acc.toolsCalledByPrompt[2]).toMatchObject([
    { toolName: "search", arguments: {} },
  ]);
  expect(onTurnFailure).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("budget"),
    [prompt, ...said],
  );
});

it("carries hosted request payloads into the authored eval turn", async () => {
  const params = baseParams({ promptIndex: 3 });
  const entry = { turnId: "engine-turn", promptIndex: 0, stepIndex: 0, payload: { system: "original", tools: {}, messages: [] } };
  runAssistantTurnMock.mockImplementationOnce(async () => ({ messages: [], usage: {}, turnTrace: { spans: [], requestPayloads: [entry] } }) as never);
  await driveHostedEvalTurn(params);
  expect(params.acc.requestPayloads).toEqual([{ ...entry, promptIndex: 3 }]);
});

it("rebases engine spans when a native harness receives only the latest prompt", async () => {
  const params = baseParams({ promptIndex: 3, harness: "claude-code" });
  params.acc.messageHistory.push(
    { role: "user", content: "previous prompt" },
    { role: "assistant", content: "previous reply" },
  );
  params.acc.traceMessageHistory.push(
    { role: "user", content: "previous prompt" },
    { role: "assistant", content: "previous reply" },
  );
  const engineSpan = { name: "llm-step", promptIndex: 0, stepIndex: 0 };
  let nativeOptions: RunAssistantTurnOptions | undefined;
  runAssistantTurnMock.mockImplementationOnce(async (options) => {
    nativeOptions = options;
    const assistantMessage: ModelMessage = {
      role: "assistant",
      content: "done",
    };
    return {
      messages: [...options.messages, assistantMessage],
      newMessages: [assistantMessage],
      usage: {},
      turnTrace: { spans: [engineSpan] },
      turnResult: { state: "finished", dispatch: "not-started" },
    };
  });

  const outcome = await driveHostedEvalTurn(params);

  expect(outcome.kind).toBe("completed");
  expect(nativeOptions?.harness).toBe("claude-code");
  expect(
    nativeOptions?.messages
      .filter((message) => message.role === "user")
      .map((message) => message.content),
  ).toEqual(["hello"]);
  expect(params.acc.capturedSpans).toEqual([
    expect.objectContaining({ name: "llm-step", promptIndex: 3, stepIndex: 0 }),
  ]);
});

it.each([
  ["full-history", undefined, [0, 1, 2]],
  ["native latest-prompt-only", "claude-code", [0, 0, 0]],
] as const)(
  "persists authored prompt evidence together for %s execution",
  async (_mode, harness, enginePromptIndices) => {
    const params = baseParams({ harness });
    const callerPromptIndices = [0, 0, 1];
    const promptTexts = [
      "authored prompt",
      "widget follow-up",
      "second authored prompt",
    ];
    const inputs: ModelMessage[][] = [];
    runAssistantTurnMock.mockImplementation(async (options) => {
      const callIndex = inputs.length;
      inputs.push(options.messages);
      const enginePromptIndex = getPromptIndex(options.messages);
      const assistantMessage: ModelMessage = {
        role: "assistant",
        content: "reply-" + callIndex,
      };
      const requestPayload: LiveChatTraceRequestPayloadEntry = {
        turnId: "request-" + callIndex,
        promptIndex: enginePromptIndex,
        stepIndex: 0,
        payload: {
          system: "system-" + callIndex,
          tools: {
            lookup: {
              name: "lookup",
              description: "Look up a record",
              inputSchema: { type: "object" },
            },
          },
          messages: options.messages,
        },
      };
      return {
        messages: [...options.messages, assistantMessage],
        newMessages: [assistantMessage],
        usage: {},
        turnTrace: {
          spans: [{
            id: "engine-" + callIndex,
            name: "engine-" + callIndex,
            category: "step",
            startMs: callIndex,
            endMs: callIndex + 1,
            promptIndex: enginePromptIndex,
            stepIndex: 0,
          }],
          requestPayloads: [requestPayload],
        },
        turnResult: { state: "finished", dispatch: "not-started" },
      };
    });

    for (let callIndex = 0; callIndex < promptTexts.length; callIndex++) {
      await driveHostedEvalTurn(
        {
          ...params,
          promptIndex: callerPromptIndices[callIndex]!,
          prompt: promptTexts[callIndex]!,
        },
        callIndex === 1 ? "widget-follow-up" : "prompt",
      );
    }

    expect(inputs.map(getPromptIndex)).toEqual(enginePromptIndices);
    expect(params.acc.requestPayloads?.map((entry) => entry.promptIndex)).toEqual(
      callerPromptIndices,
    );
    expect(params.acc.capturedSpans.map((span) => span.promptIndex)).toEqual(
      harness === "claude-code" ? callerPromptIndices : enginePromptIndices,
    );
    expect(
      params.acc.traceMessageHistory.map((message) =>
        params.acc.traceMessagePromptIndices?.get(message),
      ),
    ).toEqual([0, 0, 0, 0, 1, 1]);
    expect(
      params.acc.capturedSpans.map((span) =>
        params.acc.capturedSpanPromptIndices?.get(span),
      ),
    ).toEqual(callerPromptIndices);

    const prompts: PromptTraceSummary[] = [
      {
        promptIndex: 0,
        prompt: "authored prompt",
        expectedToolCalls: [
          { toolName: "lookup", arguments: { record: "parent" } },
        ],
        actualToolCalls: [],
        passed: false,
        missing: [
          { toolName: "lookup", arguments: { record: "parent" } },
        ],
        unexpected: [],
        argumentMismatches: [],
      },
      {
        promptIndex: 1,
        prompt: "second authored prompt",
        expectedToolCalls: [
          { toolName: "lookup", arguments: { record: "second" } },
        ],
        actualToolCalls: [
          { toolName: "lookup", arguments: { record: "second" } },
        ],
        passed: true,
        missing: [],
        unexpected: [],
        argumentMismatches: [],
      },
    ];
    const widgetRenderObservations: SerializedWidgetRenderObservation[] =
      callerPromptIndices.map((promptIndex, callIndex) => ({
        toolCallId: "widget-call-" + callIndex,
        toolName: "create_view",
        serverId: "drawing",
        status: "rendered",
        screenshotBlobId: "render-" + callIndex,
        elapsedMs: 5,
        ts: callIndex,
        promptIndex,
      }));
    const browserInteractionSteps: SerializedBrowserInteractionStep[] =
      callerPromptIndices.map((promptIndex, callIndex) => ({
        toolCallId: "interaction-" + callIndex,
        stepIndex: 0,
        promptIndex,
        action: "left_click",
        coordinateX: 1,
        coordinateY: 2,
        screenshotBlobId: "interaction-shot-" + callIndex,
        elapsedMs: 3,
        ts: callIndex,
      }));

    const convexClient = new ConvexHttpClient("https://convex.example.com");
    const capturedSpansBeforePersistence = params.acc.capturedSpans.map(
      (span) => ({ ...span }),
    );
    const actionSpy = vi
      .spyOn(convexClient, "action")
      .mockResolvedValue({ skipped: false });
    const persisted = await persistEvalTraceFanout({
      convexClient,
      iterationId: "iteration-1",
      messages: params.acc.traceMessageHistory,
      spans: params.acc.capturedSpans,
      traceMessagePromptIndices: params.acc.traceMessagePromptIndices,
      capturedSpanPromptIndices: params.acc.capturedSpanPromptIndices,
      requestPayloads: params.acc.requestPayloads,
      prompts,
      widgetRenderObservations,
      browserInteractionSteps,
    });
    expect(params.acc.capturedSpans).toEqual(capturedSpansBeforePersistence);

    const spansForPrompt = (promptIndex: number) =>
      params.acc.capturedSpans
        .filter(
          (span) =>
            params.acc.capturedSpanPromptIndices?.get(span) === promptIndex,
        )
        .map((span) => ({ ...span, promptIndex }));
    const requestPayloadsForPrompt = (promptIndex: number) =>
      JSON.stringify(
        params.acc.requestPayloads?.filter(
          (entry) => entry.promptIndex === promptIndex,
        ) ?? [],
      );
    const widgetObservationsForPrompt = (promptIndex: number) =>
      widgetRenderObservations
        .filter((observation) => observation.promptIndex === promptIndex)
        .map((observation) => ({
          toolCallId: observation.toolCallId,
          toolName: observation.toolName,
          serverId: observation.serverId,
          status: observation.status,
          screenshotBlobId: observation.screenshotBlobId,
          elapsedMs: observation.elapsedMs,
          ts: observation.ts,
        }));
    const interactionStepsForPrompt = (promptIndex: number) =>
      browserInteractionSteps
        .filter((step) => step.promptIndex === promptIndex)
        .map((step) => ({
          toolCallId: step.toolCallId,
          stepIndex: step.stepIndex,
          action: step.action,
          coordinateX: step.coordinateX,
          coordinateY: step.coordinateY,
          screenshotBlobId: step.screenshotBlobId,
          elapsedMs: step.elapsedMs,
          ts: step.ts,
        }));
    const expectedTurns = [
      expect.objectContaining({
        turn: expect.objectContaining({
          promptIndex: 0,
          spans: spansForPrompt(0),
          sessionMessages: [
            expect.objectContaining({ role: "user", content: "authored prompt" }),
            expect.objectContaining({ role: "assistant", content: "reply-0" }),
            expect.objectContaining({ role: "user", content: "widget follow-up" }),
            expect.objectContaining({ role: "assistant", content: "reply-1" }),
          ],
          requestPayloadsJson: requestPayloadsForPrompt(0),
          prompts: [prompts[0]],
          widgetRenderObservations: widgetObservationsForPrompt(0),
          browserInteractionSteps: interactionStepsForPrompt(0),
        }),
      }),
      expect.objectContaining({
        turn: expect.objectContaining({
          promptIndex: 1,
          spans: spansForPrompt(1),
          sessionMessages: [
            expect.objectContaining({ role: "user", content: "authored prompt" }),
            expect.objectContaining({ role: "assistant", content: "reply-0" }),
            expect.objectContaining({ role: "user", content: "widget follow-up" }),
            expect.objectContaining({ role: "assistant", content: "reply-1" }),
            expect.objectContaining({
              role: "user",
              content: "second authored prompt",
            }),
            expect.objectContaining({ role: "assistant", content: "reply-2" }),
          ],
          requestPayloadsJson: requestPayloadsForPrompt(1),
          prompts: [prompts[1]],
          widgetRenderObservations: widgetObservationsForPrompt(1),
          browserInteractionSteps: interactionStepsForPrompt(1),
        }),
      }),
    ];
    expect.soft(persisted).toEqual({ persisted: true, turnsWritten: 2 });
    expect.soft(actionSpy.mock.calls.map(([, payload]) => payload)).toEqual(
      expectedTurns,
    );
  },
);

describe("the turn's MCP routing record", () => {
  const route = (reason: string): HarnessMcpAtTurn => ({
    version: 1,
    upstream: "mcpjam",
    delivery: "mcp-endpoint",
    profile: "client",
    gaps: [],
    reasons: [reason],
    pinnedRuntimeVersion: "1.0.35",
    plannerVersion: "harness-mcp-plan-v1",
  });

  /** A completed turn whose trace carries `harnessMcpAtTurn` when given. */
  function engineCompletesTurn(harnessMcpAtTurn?: HarnessMcpAtTurn) {
    runAssistantTurnMock.mockImplementationOnce(async ({ messages }) => {
      return {
        messages: [...messages, { role: "assistant", content: "Done." }],
        newMessages: [{ role: "assistant", content: "Done." }],
        usage: {},
        // The engine's own turn counter, not the eval's prompt index.
        turnTrace: { promptIndex: 0, spans: [], harnessMcpAtTurn },
        turnResult: { state: "finished", dispatch: "not-started" },
      } as never;
    });
  }

  function paramsWithRecords(promptIndex: number) {
    const params = baseParams({ promptIndex });
    const records = new Map<number, HarnessMcpAtTurn>();
    params.acc.harnessMcpByPromptIndex = records;
    return { params, records };
  }

  it("keeps the record under the eval turn's prompt index", async () => {
    const { params, records } = paramsWithRecords(3);
    engineCompletesTurn(route("eval iteration"));

    expect(await driveHostedEvalTurn(params)).toEqual({ kind: "completed" });
    expect([...records]).toEqual([[3, route("eval iteration")]]);
  });

  it("keeps nothing for a turn whose trace has no record", async () => {
    const { params, records } = paramsWithRecords(0);
    engineCompletesTurn();

    await driveHostedEvalTurn(params);
    expect(records.size).toBe(0);
  });

  it.each([true, false])(
    "preserves the authored prompt's routing evidence across a widget follow-up (authored receipt present: %s)",
    async (hasReceipt) => {
      const { params, records } = paramsWithRecords(1);
      const handlers = buildHostedStepHandlers({
        ...params,
        resolvePinnedServerKey: () => undefined,
        pinnedToolErrors: [],
      });
      engineCompletesTurn(hasReceipt ? route("authored") : undefined);
      await handlers.onPrompt({
        step: { id: "p1", kind: "prompt", prompt: "Open the widget" },
        stepIndex: 1,
        turnOrdinal: 1,
      });
      engineCompletesTurn(route("follow-up"));
      const followUp = await handlers.onFollowUp!({
        text: "Show more",
        stepIndex: 2,
        turnOrdinal: 1,
      });

      expect(followUp.iterationError).toBeUndefined();
      expect([...records]).toEqual(hasReceipt ? [[1, route("authored")]] : []);
    },
  );
});

it("adds the turn's reasoning and cached-input tokens onto the iteration usage", async () => {
  const params = baseParams();
  params.acc.accumulatedUsage = {
    inputTokens: 10,
    outputTokens: 5,
    totalTokens: 15,
    reasoningTokens: 2,
  };
  runAssistantTurnMock.mockImplementationOnce(
    async () =>
      ({
        messages: [],
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          reasoningTokens: 30,
          cachedInputTokens: 40,
        },
        turnTrace: { spans: [] },
      }) as never,
  );
  await driveHostedEvalTurn(params);
  expect(params.acc.accumulatedUsage).toEqual({
    inputTokens: 110,
    outputTokens: 55,
    totalTokens: 165,
    reasoningTokens: 32,
    cachedInputTokens: 40,
  });
});

it("leaves the breakdown absent when no turn reported one", async () => {
  const params = baseParams();
  runAssistantTurnMock.mockImplementationOnce(
    async () =>
      ({
        messages: [],
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        turnTrace: { spans: [] },
      }) as never,
  );
  await driveHostedEvalTurn(params);
  expect(params.acc.accumulatedUsage).toEqual({
    inputTokens: 3,
    outputTokens: 2,
    totalTokens: 5,
  });
});

describe("infra evidence reaches the turn outcome untouched", () => {
  beforeEach(() => {
    runAssistantTurnMock.mockReset();
  });

  it("passes the engine event's typed evidence through a failed turn", async () => {
    runAssistantTurnMock.mockImplementationOnce((async (opts: any) => {
      opts.onEngineError?.({
        message: "The AI provider is temporarily unavailable.",
        code: "provider_error",
        httpStatus: 503,
        rawText: "{}",
        promptIndex: 0,
        stepIndex: 0,
        phase: "stream",
        infra: {
          source: "backend_model",
          code: "provider_error",
          httpStatus: 503,
        },
      });
      // The non-OK path: the engine finishes with no new content.
      return {
        messages: [{ role: "user", content: "hello" }],
        turnTrace: { spans: [] },
      } as never;
    }) as never);
    const outcome = await driveHostedEvalTurn(baseParams());
    expect(outcome).toMatchObject({
      kind: "failed",
      errorCode: "provider_error",
      errorHttpStatus: 503,
      errorInfra: {
        source: "backend_model",
        code: "provider_error",
        httpStatus: 503,
      },
    });
  });

  it("an engine error with no typed evidence leaves errorInfra unset", async () => {
    runAssistantTurnMock.mockImplementationOnce((async (opts: any) => {
      opts.onEngineError?.({
        message: "tool blew up",
        rawText: "tool blew up",
        promptIndex: 0,
        phase: "stream",
      });
      return {
        messages: [{ role: "user", content: "hello" }],
        turnTrace: { spans: [] },
      } as never;
    }) as never);
    const outcome = await driveHostedEvalTurn(baseParams());
    expect(outcome.kind).toBe("failed");
    expect(outcome).not.toHaveProperty("errorInfra");
  });

  it("a typed setup throw carries its evidence; an untyped one does not", async () => {
    const { HarnessInfraSetupError } = await import(
      "../../../utils/harness/harness-provider-error"
    );
    runAssistantTurnMock.mockImplementationOnce(async () => {
      throw new HarnessInfraSetupError("box gone", {
        source: "sandbox_setup",
        code: "harness_sandbox_unavailable",
        httpStatus: 503,
      });
    });
    expect(await driveHostedEvalTurn(baseParams())).toMatchObject({
      kind: "failed",
      errorInfra: {
        source: "sandbox_setup",
        code: "harness_sandbox_unavailable",
        httpStatus: 503,
      },
    });

    runAssistantTurnMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error("upstream said 503"), { statusCode: 503 });
    });
    const untyped = await driveHostedEvalTurn(baseParams());
    expect(untyped.kind).toBe("failed");
    expect(untyped).not.toHaveProperty("errorInfra");
  });

  it("keeps the calls a web client run sent before its page stopped", async () => {
    const { WebClientRunError } = await import("../../web-clients/web-client-harness-turn");
    const sent = {
      id: "web-tool-0",
      name: "echo",
      category: "tool" as const,
      startMs: 0,
      endMs: 1,
      promptIndex: 0,
      stepIndex: 0,
      status: "ok" as const,
      toolCallId: "ledger-1",
      toolName: "echo",
      wireCorroborated: true,
    };
    runAssistantTurnMock.mockImplementationOnce(async () => {
      throw new WebClientRunError(
        { kind: "driver", step: "read_conversation", message: "The chat could not be read." },
        "Claude web stopped before the reply finished.",
        undefined,
        { turnId: "turn-1", promptIndex: 0, startedAt: 0, endedAt: 1, spans: [sent], finishReason: "error", modelId: "m" },
      );
    });
    const params = baseParams();
    // The page stopped, so the run failed: it stays out of the server's pass rate.
    expect(await driveHostedEvalTurn(params)).toMatchObject({
      kind: "failed",
      errorInfra: { source: "web_client", code: "driver" },
    });
    expect(params.acc.capturedSpans).toEqual([sent]);
  });
});

it("does not read App state from a view dismissed before the next turn", async () => {
  const params = baseParams();
  let closed = false;
  params.browser.getModelContext = vi.fn(() => closed ? undefined : ({ role: "user" as const, content: [{ type: "text" as const, text: "Selected bolt", providerOptions: { mcpjam: { ephemeralPluginContext: true } } }] }));
  vi.mocked(params.browser.dismissCarriedWidget).mockImplementation(async () => { closed = true; });
  runAssistantTurnMock.mockImplementationOnce(async () => ({ messages: [], usage: {}, turnTrace: { spans: [] } }) as never);
  await driveHostedEvalTurn(params);
  expect(JSON.stringify(runAssistantTurnMock.mock.calls[0])).not.toContain("Selected bolt");
  expect(JSON.stringify(params.acc.messageHistory)).not.toContain("Selected bolt");
});

describe("a failed turn's log line captures only what the engine's reporter did not record", () => {
  beforeEach(() => {
    runAssistantTurnMock.mockReset();
  });

  const failWith = (code: string, reported: Record<string, unknown> = {}) =>
    runAssistantTurnMock.mockImplementationOnce((async (opts: any) => {
      opts.onEngineError?.({
        message: "Backend step returned no content (stream error or empty response)",
        rawText: "Backend step returned no content (stream error or empty response)",
        code,
        promptIndex: 0,
        stepIndex: 0,
        phase: "stream",
        ...reported,
      });
      return {
        messages: [{ role: "user", content: "hello" }],
        turnTrace: { spans: [] },
      } as never;
    }) as never);

  it("logs an empty step as a warning: the engine already reported it", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    // A provider-owned empty step is reported as `ambiguous` on purpose.
    failWith("provider_empty_response", {
      reportedOrigin: "ambiguous",
      reportedCaptured: false,
    });

    const outcome = await driveHostedEvalTurn(baseParams());

    expect(outcome).toMatchObject({
      kind: "failed",
      errorCode: "provider_empty_response",
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("engineError=provider_empty_response"),
    );
    error.mockRestore();
    warn.mockRestore();
  });

  it("logs a refused model with no private provider as a warning", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    failWith("policy_no_zdr_endpoint");

    await driveHostedEvalTurn(baseParams());

    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("engineError=policy_no_zdr_endpoint"),
    );
    error.mockRestore();
    warn.mockRestore();
  });

  it("logs a harness turn refused for no private provider as a warning", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    // The broker lease refusal: `runHarnessTurn` reports the backend's code
    // only inside `infra`.
    runAssistantTurnMock.mockImplementationOnce((async (opts: any) => {
      opts.onEngineError?.({
        message: "This model has no provider with zero data retention. Choose a different model.",
        rawText: "This model has no provider with zero data retention. Choose a different model.",
        promptIndex: 0,
        phase: "setup",
        infra: {
          source: "platform_setup",
          code: "policy_no_zdr_endpoint",
          httpStatus: 422,
        },
      });
      return {
        messages: [{ role: "user", content: "hello" }],
        turnTrace: { spans: [] },
      } as never;
    }) as never);

    const outcome = await driveHostedEvalTurn(baseParams());

    expect(outcome).toMatchObject({
      kind: "failed",
      errorCode: "policy_no_zdr_endpoint",
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("engineError=policy_no_zdr_endpoint"),
    );
    error.mockRestore();
    warn.mockRestore();
  });

  it("logs a refusal the engine already reported as a warning (INSPECTOR-HONO-70)", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    // The prod nightly's refusal: `buildSpendRefusalBody` in the backend.
    const refusal =
      "MCPJam model limit reached for the moment: 4 in-flight request(s) hold the remaining credits and release them as they finish.";
    runAssistantTurnMock.mockImplementationOnce((async (opts: any) => {
      opts.onEngineError?.({
        message: `${refusal} Retry in a few seconds.`,
        rawText: `${refusal} Retry in a few seconds.`,
        code: "user_rate_limit",
        details: "Retry in a few seconds.",
        httpStatus: 429,
        refusalReason: "holds_committed",
        outstandingHolds: 4,
        promptIndex: 0,
        stepIndex: 0,
        phase: "stream",
        // The reporter declined it as user-owned.
        reportedOrigin: "user_config",
        reportedCaptured: false,
      });
      return {
        messages: [{ role: "user", content: "hello" }],
        turnTrace: { spans: [] },
      } as never;
    }) as never);

    const outcome = await driveHostedEvalTurn(baseParams());

    expect(outcome).toMatchObject({
      kind: "failed",
      iterationError: `${refusal} Retry in a few seconds.`,
      errorCode: "user_rate_limit",
      errorHttpStatus: 429,
    });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("engineError=user_rate_limit"),
    );
    error.mockRestore();
    warn.mockRestore();
  });

  const setupInfra = (httpStatus: number) => ({
    source: "sandbox_setup",
    code: "harness_broker_unavailable",
    httpStatus,
  });

  it.each([
    [
      "paged on",
      "capability_missing",
      { reportedOrigin: "mcpjam", reportedCaptured: true },
    ],
    [
      "declined as the user's server",
      "provider_error",
      { reportedOrigin: "user_server", reportedCaptured: false },
    ],
    [
      "paged on in a harness setup step",
      "harness_broker_unavailable",
      { reportedCaptured: true, infra: setupInfra(503) },
    ],
  ])(
    "logs a failure the reporter %s as a warning",
    async (_label, code, reported) => {
      const error = vi.spyOn(logger, "error").mockImplementation(() => {});
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      failWith(code, reported);

      await driveHostedEvalTurn(baseParams());

      expect(error).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`engineError=${code}`),
      );
      error.mockRestore();
      warn.mockRestore();
    },
  );

  it.each([
    [
      "the reporter left unclassified",
      "provider_error",
      { reportedOrigin: "ambiguous", reportedCaptured: false },
    ],
    ["no reporter recorded", "provider_error", {}],
    // The harness reports no origin: it classifies from the message alone,
    // so a 429 from our own broker reads as the user's.
    [
      "the harness reporter declined",
      "harness_broker_unavailable",
      { reportedCaptured: false, infra: setupInfra(429) },
    ],
  ])("keeps a failure %s on logger.error", async (_label, code, reported) => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    failWith(code, reported);

    await driveHostedEvalTurn(baseParams());

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`engineError=${code}`),
    );
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining("engineError="),
    );
    error.mockRestore();
    warn.mockRestore();
  });

  it("keeps a failure with no engine error on logger.error", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    runAssistantTurnMock.mockImplementationOnce(
      async () =>
        ({
          messages: [{ role: "user", content: "hello" }],
          turnTrace: { spans: [] },
        }) as never,
    );

    expect(await driveHostedEvalTurn(baseParams())).toMatchObject({
      kind: "failed",
    });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("engineError=none"),
    );
    error.mockRestore();
  });
});

it("keeps a cancelled turn's dispatched calls and names its open write", async () => {
  let aborted = false;
  runAssistantTurnMock.mockImplementationOnce(async (options) => {
    const event = { stepIndex: 0, promptIndex: 0, serverId: "items" };
    options.onToolCall?.({ ...event, toolCallId: "c1", toolName: "list_items", input: {} });
    await options.onToolResult?.({ toolCallId: "c1", toolName: "list_items", output: {} } as never);
    options.onToolCall?.({ ...event, toolCallId: "c2", toolName: "create_item", input: { name: "a" } });
    aborted = true;
    return completedAssistantTurnResult(options);
  });
  const params = baseParams({ isAborted: () => aborted });
  params.mcpClientManager = {
    ...params.mcpClientManager,
    getAllToolAnnotations: () => ({}),
  } as never;
  const iterationCalls = trackIterationCalls(params.mcpClientManager);
  params.acc.iterationCalls = iterationCalls;

  expect(await driveHostedEvalTurn(params)).toEqual({ kind: "cancelled" });
  expect(params.acc.toolsCalledByPrompt).toEqual([
    [
      { toolName: "list_items", arguments: {}, toolCallId: "c1" },
      { toolName: "create_item", arguments: { name: "a" }, toolCallId: "c2" },
    ],
  ]);
  expect(iterationCalls.uncertainWrites()).toEqual([
    { toolName: "create_item", serverId: "items", toolCallId: "c2" },
  ]);
});
