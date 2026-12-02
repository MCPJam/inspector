/**
 * Stage 1 contract tests for `runAssistantTurn`.
 *
 * Verifies the documented return shape for both
 * `streamSink: "none" + persistMode: "caller"` (synthetic-runner mode)
 * and the live-chat fields it threads through to the engine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  executeToolCallsFromMessages,
  hasUnresolvedToolCalls,
} from "@/shared/http-tool-calls";
import { runAssistantTurn } from "../assistant-turn";
import { TurnTiming } from "../turn-timing";
import type { ModelDefinition } from "@/shared/types";
import type { ModelSelection } from "@mcpjam/sdk/browser";

let lastExecution: Promise<void> | null = null;
let writtenChunks: any[] = [];

const { runHarnessTurnMock } = vi.hoisted(() => ({
  runHarnessTurnMock: vi.fn(),
}));

const buildSsePayload = (events: any[]) =>
  `${events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("")}data: [DONE]\n\n`;

const createSseResponse = (events: any[]) => {
  const encoder = new TextEncoder();
  const payload = buildSsePayload(events);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};

vi.mock("ai", async () => {
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    ...actual,
    createUIMessageStream: vi.fn(({ execute, onFinish }) => {
      const writer = {
        write: vi.fn((chunk) => {
          writtenChunks.push(chunk);
        }),
      };
      // Return a ReadableStream whose `start` runs `execute` and then
      // `onFinish` before closing. This matches the real AI SDK
      // contract: draining the body drives the agent loop to
      // completion. The synthetic-runner path (streamSink: "none")
      // drains the body, so by the time `runAssistantTurn` returns the
      // captured transcript is populated.
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          lastExecution = Promise.resolve(execute({ writer })).then(
            async () => {
              await onFinish?.();
            }
          );
          await lastExecution;
          controller.close();
        },
      });
      return stream;
    }),
    createUIMessageStreamResponse: vi.fn().mockImplementation(({ stream }) => {
      return new Response(stream as ReadableStream<Uint8Array>, {
        headers: { "Content-Type": "text/event-stream" },
      });
    }),
  };
});

vi.mock("@/shared/http-tool-calls", () => ({
  hasUnresolvedToolCalls: vi.fn().mockReturnValue(false),
  executeToolCallsFromMessages: vi.fn(),
}));

vi.mock("../chat-helpers", async () => {
  const actual = await vi.importActual<typeof import("../chat-helpers")>(
    "../chat-helpers"
  );
  return {
    ...actual,
    scrubMcpAppsToolResultsForBackend: vi.fn((messages) => messages),
    scrubChatGPTAppsToolResultsForBackend: vi.fn((messages) => messages),
  };
});

vi.mock("../mcpjam-tool-helpers", () => ({
  serializeToolsForConvex: vi.fn(() => []),
}));

// The harness arm, stubbed so this suite can see WHICH engine the dispatch
// chose. Without it a sentinel turn would try to reserve a real computer, and
// the only assertion available would be about the emulated engine's fetch —
// which cannot tell "ran the harness" from "refused".
vi.mock("../harness/run-harness-turn.js", () => ({
  runHarnessTurn: runHarnessTurnMock,
}));

vi.mock("../logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    // Stubbed so the emulated-engine path is fully drivable from this suite:
    // without it, a turn that reaches the engine dies on a missing mock method,
    // and a test asserting "no engine ran" would pass for the wrong reason.
    event: vi.fn(),
    systemEvent: vi.fn(),
  },
  // Same trap `engine-error-phase.test.ts` documents, reached from a different
  // direction. Every stub stream in this suite is a lone `finish` chunk — the
  // empty-response shape — so each turn now runs the engine's empty-step
  // failure branch, which reports through `stream-failure-reporter` →
  // `error-origin-capture` → this export. A mock missing it throws a vitest
  // module error INSIDE the branch; the throw escapes to the agentic loop's
  // catch, `runSucceeded` never flips, and persistence silently never runs —
  // which is what these persist-plumbing assertions would have blamed on the
  // product.
  captureOriginErrorToSentry: vi.fn(),
}));

const baseModelDefinition: ModelDefinition = {
  id: "openai/gpt-oss-120b",
  provider: "openai",
  name: "GPT OSS 120B",
} as ModelDefinition;

describe("runAssistantTurn", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    lastExecution = null;
    writtenChunks = [];
    process.env.CONVEX_HTTP_URL = "https://test-convex.example.com";
    vi.mocked(hasUnresolvedToolCalls).mockReturnValue(false);
    vi.mocked(executeToolCallsFromMessages).mockResolvedValue([]);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.CONVEX_HTTP_URL;
  });

  it("returns the documented transcript shape for streamSink:none + persistMode:caller", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      createSseResponse([
        { type: "text-start", id: "text-1" },
        { type: "text-delta", id: "text-1", delta: "Hi there." },
        { type: "text-end", id: "text-1" },
        {
          type: "finish",
          finishReason: "stop",
          totalUsage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        },
      ])
    );

    const result = runAssistantTurn({
      messages: [{ role: "user", content: "Hi." }] as any,
      modelDefinition: baseModelDefinition,
      systemPrompt: "You are helpful",
      tools: {},
      mcpClientManager: {
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as any,
      authContext: { kind: "user_bearer", token: "Bearer test-token" },
      sourceType: "scenario",
      origin: "scenario",
      approvalMode: "auto-deny",
      streamSink: "none",
      persistMode: "caller",
      extraBodyFields: { journeyRunId: "run_abc" },
    });

    // `runAssistantTurn` awaits the engine completion internally.
    const resolved = await result;
    await lastExecution;

    // Synthetic-runner mode does NOT return a Hono Response.
    expect(resolved.response).toBeUndefined();
    expect(resolved.messages).toBeDefined();
    expect(Array.isArray(resolved.messages)).toBe(true);
    expect(resolved.assistantMessages).toBeDefined();
    expect(Array.isArray(resolved.assistantMessages)).toBe(true);
    expect(resolved.toolCalls).toEqual([]);
    expect(resolved.toolResults).toEqual([]);

    // The engine's onConversationComplete tap fires regardless of
    // persistMode — the synthetic runner reads back the trace via the
    // returned struct.
    expect(resolved.turnTrace).toBeDefined();
    expect(resolved.turnTrace?.turnId).toEqual(expect.any(String));
    expect(resolved.turnTrace?.modelId).toBe("openai/gpt-oss-120b");
    expect(resolved.finishReason).toBe("stop");
    expect(resolved.usage).toMatchObject({
      inputTokens: 3,
      outputTokens: 2,
      totalTokens: 5,
    });

    // extraBodyFields (the swarm journeyRunId attribution channel) are
    // threaded into the /stream request body so Convex spend wiring can
    // attribute usage.
    const fetchBody = JSON.parse(
      ((global.fetch as any).mock.calls[0]?.[1]?.body as string) ?? "{}"
    );
    expect(fetchBody.journeyRunId).toBe("run_abc");
  });

  it("returns a Response when streamSink:ui and threads through to the engine", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      createSseResponse([
        {
          type: "finish",
          finishReason: "stop",
          totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      ])
    );

    const result = await runAssistantTurn({
      messages: [{ role: "user", content: "Hi." }] as any,
      modelDefinition: baseModelDefinition,
      systemPrompt: "You are helpful",
      tools: {},
      mcpClientManager: {
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as any,
      authContext: { kind: "user_bearer", token: "Bearer user-token" },
      sourceType: "direct",
      origin: "playground",
      streamSink: "ui",
      persistMode: "handler",
    });

    await lastExecution;

    // UI mode hands the Hono Response back so the route can return it.
    expect(result.response).toBeInstanceOf(Response);
  });

  it("carries the caller's persist outcome through to the receipt on the wire", async () => {
    // The wrapper used to await `onConversationComplete` and drop what it
    // returned, which made `undefined` mean both "this caller reports nothing"
    // and "the outcome was lost in transit" — and the engine reads the first,
    // so a failed ingest would have looked saved.
    global.fetch = vi.fn().mockResolvedValue(
      createSseResponse([
        {
          type: "finish",
          finishReason: "stop",
          totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      ])
    );

    await runAssistantTurn({
      messages: [{ role: "user", content: "Hi." }] as any,
      modelDefinition: baseModelDefinition,
      systemPrompt: "You are helpful",
      tools: {},
      mcpClientManager: {
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as any,
      authContext: { kind: "user_bearer", token: "Bearer user-token" },
      sourceType: "direct",
      origin: "playground",
      chatSessionId: "assistant-turn-session",
      streamSink: "ui",
      persistMode: "handler",
      onConversationComplete: async () => ({
        outcome: "failed" as const,
        failureKind: "timeout" as const,
      }),
    });

    await lastExecution;

    expect(
      writtenChunks.find((chunk) => chunk?.type === "data-persist-receipt")
    ).toMatchObject({
      data: {
        outcome: "failed",
        failureKind: "timeout",
        chatSessionId: "assistant-turn-session",
      },
    });
  });

  it("does NOT call the caller's onConversationComplete in persistMode:caller", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      createSseResponse([
        {
          type: "finish",
          finishReason: "stop",
          totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      ])
    );

    const onConversationComplete = vi.fn();

    await runAssistantTurn({
      messages: [{ role: "user", content: "Hi." }] as any,
      modelDefinition: baseModelDefinition,
      systemPrompt: "You are helpful",
      tools: {},
      mcpClientManager: {
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as any,
      authContext: { kind: "user_bearer", token: "Bearer service" },
      sourceType: "scenario",
      origin: "scenario",
      streamSink: "none",
      persistMode: "caller",
      onConversationComplete,
    });

    await lastExecution;

    expect(onConversationComplete).not.toHaveBeenCalled();
  });

  it("DOES call the caller's onConversationComplete in persistMode:handler", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      createSseResponse([
        {
          type: "finish",
          finishReason: "stop",
          totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      ])
    );

    const onConversationComplete = vi.fn();

    await runAssistantTurn({
      messages: [{ role: "user", content: "Hi." }] as any,
      modelDefinition: baseModelDefinition,
      systemPrompt: "You are helpful",
      tools: {},
      mcpClientManager: {
        getAllToolsMetadata: vi.fn().mockReturnValue({}),
      } as any,
      authContext: { kind: "user_bearer", token: "Bearer user" },
      sourceType: "direct",
      origin: "playground",
      streamSink: "ui",
      persistMode: "handler",
      onConversationComplete,
    });

    await lastExecution;

    expect(onConversationComplete).toHaveBeenCalledTimes(1);
  });

  /**
   * THE DISPATCH GATE, and the one place where "model ineligible" must not mean
   * "run the emulated engine instead".
   *
   * A fallback would produce a swarm or eval turn that completes, reports
   * success, and is recorded under `executionEngineLabel` = `harness:<id>`
   * having never run that harness. So an ineligible model THROWS, on both the
   * external-account and the brokered arm.
   *
   * This is the path with no pre-flight: the interactive rails fail closed at
   * `checkHarnessRuntimeAvailable`, but `sessionSimulation/runner.ts` drives
   * turns straight through here.
   */
  describe("the servers' instructions", () => {
    it("reach the harness turn beside its system prompt", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockResolvedValue({ messageHistory: [], aborted: false });
      const onHarnessPromptImageBytesAdmitted = vi.fn<(base64Bytes: number) => void>();
      await runAssistantTurn({
        messages: [{ role: "user", content: "Hi." }] as never,
        modelDefinition: {
          id: "cursor/auto",
          provider: "cursor",
          name: "Cursor Auto",
        } as ModelDefinition,
        systemPrompt: "You are helpful",
        serverInstructions: "## docs\nSearch first.",
        tools: {},
        mcpClientManager: {
          getAllToolsMetadata: vi.fn().mockReturnValue({}),
        } as never,
        authContext: { kind: "user_bearer", token: "Bearer test-token" },
        sourceType: "swarm",
        origin: "scenario",
        approvalMode: "auto-deny",
        streamSink: "none",
        persistMode: "caller",
        harness: "cursor",
        priorConversationImageBase64Bytes: 4 * 1024 * 1024,
        onHarnessPromptImageBytesAdmitted,
      });
      expect(runHarnessTurnMock.mock.calls[0]?.[0]).toMatchObject({
        systemPrompt: "You are helpful",
        serverInstructions: "## docs\nSearch first.",
        priorConversationImageBase64Bytes: 4 * 1024 * 1024,
        onHarnessPromptImageBytesAdmitted,
      });
    });
  });

  describe("external-account harness dispatch", () => {
    const turn = (modelDefinition: ModelDefinition, harness: string) =>
      runAssistantTurn({
        messages: [{ role: "user", content: "Hi." }] as any,
        modelDefinition,
        systemPrompt: "You are helpful",
        tools: {},
        mcpClientManager: {
          getAllToolsMetadata: vi.fn().mockReturnValue({}),
        } as any,
        authContext: { kind: "user_bearer", token: "Bearer test-token" },
        sourceType: "swarm",
        origin: "scenario",
        approvalMode: "auto-deny",
        streamSink: "none",
        persistMode: "caller",
        harness: harness as any,
      });

    it("REFUSES an ordinary model rather than falling back to the emulated engine", async () => {
      global.fetch = vi.fn();

      await expect(
        turn(
          {
            id: "anthropic/claude-sonnet-4.5",
            provider: "anthropic",
            name: "Sonnet",
          } as ModelDefinition,
          "cursor"
        )
      ).rejects.toThrow(/Cursor account/);

      // The load-bearing half: NEITHER engine ran. A resolved turn here is a
      // completed run that never touched Cursor — the emulated engine's only
      // outbound sign is the `/stream` POST, and the harness arm is stubbed.
      expect(global.fetch).not.toHaveBeenCalled();
      expect(runHarnessTurnMock).not.toHaveBeenCalled();
    });

    it("sends the SENTINEL to the harness — the rule refuses configurations, not Cursor", async () => {
      // The control that makes the refusal above meaningful. A rule that
      // refused every Cursor turn would also satisfy "no silent emulation", so
      // the dispatch has to be observed CHOOSING the harness for a correctly
      // configured host — not merely observed not throwing.
      global.fetch = vi.fn();
      runHarnessTurnMock.mockResolvedValue({
        messageHistory: [],
        aborted: false,
      });

      await turn(
        {
          id: "cursor/auto",
          provider: "cursor",
          name: "Cursor Auto",
        } as ModelDefinition,
        "cursor"
      );

      expect(runHarnessTurnMock).toHaveBeenCalledTimes(1);
      // …and the emulated engine, whose only outbound sign is the `/stream`
      // POST, was never reached.
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("REFUSES a BROKERED harness's BYOK model too — no emulated fallback", async () => {
      // The warn-and-emulate path this used to take is gone: a completed eval
      // turn recorded under `harness:claude-code` that ran the emulated engine
      // on the org's key is the same mis-attribution, from the other arm.
      global.fetch = vi.fn();

      await expect(
        turn(
          {
            id: "llama3",
            provider: "ollama",
            name: "Llama 3",
          } as ModelDefinition,
          "claude-code"
        )
      ).rejects.toThrow(
        /Claude Code client needs a supported model and an eligible Anthropic connection/
      );
      expect(global.fetch).not.toHaveBeenCalled();
      expect(runHarnessTurnMock).not.toHaveBeenCalled();
    });
  });

  describe("a brokered harness on the organization's own key", () => {
    const ORG_ANTHROPIC: ModelSelection = {
      source: "org",
      modelId: "anthropic/claude-sonnet-4.5",
      connectionRef: { kind: "orgProvider", id: "orgprov_anthropic_1" },
      fallback: { provider: "none", model: "none" },
    };
    // The org row's own id is the native, BARE one; the selection names the
    // canonical id.
    const ORG_ROW = {
      id: "claude-sonnet-4-5",
      provider: "anthropic",
      name: "Claude Sonnet 4.5",
    } as ModelDefinition;
    const turn = (extra: Partial<Parameters<typeof runAssistantTurn>[0]>) =>
      runAssistantTurn({
        messages: [{ role: "user", content: "Hi." }],
        modelDefinition: ORG_ROW,
        systemPrompt: "You are helpful",
        tools: {},
        mcpClientManager: {
          getAllToolsMetadata: vi.fn().mockReturnValue({}),
        } as never,
        authContext: { kind: "user_bearer", token: "Bearer test-token" },
        sourceType: "eval",
        origin: "scenario",
        approvalMode: "auto-deny",
        streamSink: "none",
        persistMode: "caller",
        harness: "claude-code",
        ...extra,
      });

    it("hands the turn's org selection to the harness turn", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockClear();
      runHarnessTurnMock.mockResolvedValue({
        messageHistory: [],
        aborted: false,
      });
      await turn({ modelSelection: ORG_ANTHROPIC });
      expect(runHarnessTurnMock).toHaveBeenCalledTimes(1);
      expect(runHarnessTurnMock.mock.lastCall?.[0]).toMatchObject({
        modelSelection: ORG_ANTHROPIC,
      });
      // The emulated engine never ran on the org key.
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("hands the route's first-text recorder to the harness turn", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockClear();
      runHarnessTurnMock.mockResolvedValue({
        messageHistory: [],
        aborted: false,
      });
      const turnTiming = new TurnTiming();
      await turn({ modelSelection: ORG_ANTHROPIC, turnTiming });
      expect(runHarnessTurnMock).toHaveBeenCalledTimes(1);
      expect(runHarnessTurnMock.mock.lastCall?.[0].turnTiming).toBe(turnTiming);
    });

    it("refuses an org connection on another vendor, naming the provider rule", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockClear();
      await expect(
        turn({
          modelDefinition: {
            id: "gpt-5",
            provider: "openai",
            name: "GPT-5",
          } as ModelDefinition,
          modelSelection: { ...ORG_ANTHROPIC, modelId: "openai/gpt-5" },
        }),
      ).rejects.toThrow(/eligible Anthropic connection/);
      expect(runHarnessTurnMock).not.toHaveBeenCalled();
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("the same bare row WITHOUT an org selection is still refused as not hosted", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockClear();
      await expect(turn({})).rejects.toThrow(
        /needs a supported model and an eligible Anthropic connection/,
      );
      expect(runHarnessTurnMock).not.toHaveBeenCalled();
    });
  });

  describe("brokered harness dispatch reads the evidence table", () => {
    const turn = (
      modelDefinition: ModelDefinition,
      harness: string,
      sourceType: "direct" | "eval" | "swarm" = "eval"
    ) =>
      runAssistantTurn({
        messages: [{ role: "user", content: "Hi." }] as any,
        modelDefinition,
        systemPrompt: "You are helpful",
        tools: {},
        mcpClientManager: {
          getAllToolsMetadata: vi.fn().mockReturnValue({}),
        } as any,
        authContext: { kind: "user_bearer", token: "Bearer test-token" },
        sourceType,
        origin: "scenario",
        approvalMode: "auto-deny",
        streamSink: "none",
        persistMode: "caller",
        harness: harness as any,
      });

    describe("reasoning effort (refuse, never drop)", () => {
      const HOSTED = {
        id: "anthropic/claude-haiku-4.5",
        provider: "anthropic",
        name: "Haiku",
      } as ModelDefinition;
      const withEffort = (
        extra: Partial<Parameters<typeof runAssistantTurn>[0]>
      ) =>
        runAssistantTurn({
          messages: [{ role: "user", content: "Hi." }] as any,
          modelDefinition: HOSTED,
          systemPrompt: "You are helpful",
          tools: {},
          mcpClientManager: {
            getAllToolsMetadata: vi.fn().mockReturnValue({}),
          } as any,
          authContext: { kind: "user_bearer", token: "Bearer test-token" },
          sourceType: "eval",
          origin: "scenario",
          approvalMode: "auto-deny",
          streamSink: "none",
          persistMode: "caller",
          harness: "claude-code" as any,
          ...extra,
        });

      it("refuses a typed effort the adapter has not verified, before any engine runs", async () => {
        global.fetch = vi.fn();
        runHarnessTurnMock.mockClear();
        await expect(withEffort({ reasoningEffort: "high" })).rejects.toThrow(
          /Claude Code client does not support the "high" reasoning effort/
        );
        expect(runHarnessTurnMock).not.toHaveBeenCalled();
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it("refuses the effort on the selection forwarded in extraBodyFields too", async () => {
        global.fetch = vi.fn();
        runHarnessTurnMock.mockClear();
        await expect(
          withEffort({
            extraBodyFields: {
              modelSelection: {
                modelId: HOSTED.id,
                source: "hosted",
                settings: { reasoningEffort: "low" },
                fallback: { provider: "none", model: "none" },
              },
            },
          })
        ).rejects.toThrow(/reasoning effort/);
        expect(runHarnessTurnMock).not.toHaveBeenCalled();
      });

      it("refuses the top-level effort a hosted runtime carries in extraBodyFields", async () => {
        global.fetch = vi.fn();
        runHarnessTurnMock.mockClear();
        await expect(
          withEffort({ extraBodyFields: { reasoningEffort: "high" } })
        ).rejects.toThrow(/reasoning effort/);
        expect(runHarnessTurnMock).not.toHaveBeenCalled();
      });

      it("control: the same turn with no effort reaches the harness", async () => {
        global.fetch = vi.fn();
        runHarnessTurnMock.mockClear();
        runHarnessTurnMock.mockResolvedValue({
          messageHistory: [],
          aborted: false,
        });
        await withEffort({}).catch(() => undefined);
        expect(runHarnessTurnMock).toHaveBeenCalledTimes(1);
      });
    });

    it("throws the pre-flight's reason for a model the runtime can't run", async () => {
      global.fetch = vi.fn();
      await expect(
        turn(
          {
            id: "openai/gpt-5.6-luna",
            provider: "openai",
            name: "GPT-5.6 Luna",
          } as ModelDefinition,
          "codex"
        )
      ).rejects.toThrow(
        /not.*verified/
      );
      expect(global.fetch).not.toHaveBeenCalled();
      expect(runHarnessTurnMock).not.toHaveBeenCalled();
    });

    it.each(["eval", "swarm"] as const)(
      "refuses an unverified pair for %s",
      async (sourceType) => {
        global.fetch = vi.fn();
        await expect(
          turn(
            {
              id: "anthropic/claude-fable-5",
              provider: "anthropic",
              name: "Fable 5",
            } as ModelDefinition,
            "claude-code",
            sourceType
          )
        ).rejects.toThrow(/has not been verified for the Claude Code client/);
        expect(global.fetch).not.toHaveBeenCalled();
        expect(runHarnessTurnMock).not.toHaveBeenCalled();
      }
    );

    it("runs an unverified pair in Playground chat, on the harness", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockResolvedValue({
        messageHistory: [],
        aborted: false,
      });
      await turn(
        {
          id: "anthropic/claude-fable-5",
          provider: "anthropic",
          name: "Fable 5",
        } as ModelDefinition,
        "claude-code",
        "direct"
      );
      expect(runHarnessTurnMock).toHaveBeenCalledTimes(1);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it("runs a supported pair on the harness", async () => {
      global.fetch = vi.fn();
      runHarnessTurnMock.mockResolvedValue({
        messageHistory: [],
        aborted: false,
      });
      await turn(
        {
          id: "openai/gpt-5.5",
          provider: "openai",
          name: "GPT-5.5",
        } as ModelDefinition,
        "codex"
      );
      expect(runHarnessTurnMock).toHaveBeenCalledTimes(1);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });
});
