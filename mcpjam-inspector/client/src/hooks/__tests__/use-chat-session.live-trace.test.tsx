import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatSession } from "../use-chat-session";

const mockState = vi.hoisted(() => ({
  chatOnData: null as ((part: unknown) => void) | null,
  setMessages: vi.fn(),
  sendMessage: vi.fn(),
  stop: vi.fn(),
  addToolApprovalResponse: vi.fn(),
  getAccessToken: vi.fn(async () => null),
  hasToken: vi.fn(() => false),
  getToken: vi.fn(() => ""),
  getOpenRouterSelectedModels: vi.fn(() => []),
  getOllamaBaseUrl: vi.fn(() => "http://127.0.0.1:11434"),
  getAzureBaseUrl: vi.fn(() => ""),
  getCustomProviderByName: vi.fn(),
  setSelectedModelId: vi.fn(),
  getToolsMetadata: vi.fn(async () => ({
    metadata: {},
    toolServerMap: {},
    tokenCounts: null,
  })),
  countTextTokens: vi.fn(async () => null),
  convexAuth: {
    isAuthenticated: true,
    isLoading: false,
  },
  detectOllamaModels: vi.fn(async () => ({
    isRunning: false,
    availableModels: [],
  })),
  detectOllamaToolCapableModels: vi.fn(async () => []),
  idCounter: 0,
}));

const mcpJamModel = {
  id: "openai/gpt-5-mini",
  name: "GPT-5 Mini",
  provider: "openai" as const,
};

function nextSessionId() {
  mockState.idCounter += 1;
  return `chat-session-${mockState.idCounter}`;
}

function tracePart(data: unknown) {
  return {
    type: "data-trace-event" as const,
    data,
  };
}

vi.mock("@/lib/config", () => ({
  HOSTED_MODE: false,
}));

vi.mock("@/components/chat-v2/shared/model-helpers", () => ({
  buildAvailableModels: vi.fn(() => [mcpJamModel]),
  getDefaultModel: vi.fn(() => mcpJamModel),
  isMCPJamProvidedModelMenuItem: vi.fn((model: { id: string }) =>
    String(model.id).includes("/")
  ),
}));

// The hosted-model catalog hook fetches `/api/mcp/models` for everyone now;
// stub it so it doesn't run a real fetch in this hook test.
vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => ({ hostedCatalog: [], status: "fallback" }),
}));

vi.mock("@/hooks/use-ai-provider-keys", () => ({
  useAiProviderKeys: () => ({
    hasToken: mockState.hasToken,
    getToken: mockState.getToken,
    getOpenRouterSelectedModels: mockState.getOpenRouterSelectedModels,
    getOllamaBaseUrl: mockState.getOllamaBaseUrl,
    getAzureBaseUrl: mockState.getAzureBaseUrl,
  }),
}));

vi.mock("@/hooks/use-custom-providers", () => ({
  useCustomProviders: () => ({
    customProviders: [],
    getCustomProviderByName: mockState.getCustomProviderByName,
  }),
}));

vi.mock("@/hooks/use-persisted-model", () => ({
  usePersistedModel: () => ({
    selectedModelId: "openai/gpt-5-mini",
    setSelectedModelId: mockState.setSelectedModelId,
    selectedModelIds: ["openai/gpt-5-mini"],
    setSelectedModelIds: vi.fn(),
    multiModelEnabled: false,
    setMultiModelEnabled: vi.fn(),
  }),
}));

vi.mock("@/hooks/useSharedChatWidgetCapture", () => ({
  useSharedChatWidgetCapture: vi.fn(),
}));

vi.mock("@/lib/ollama-utils", () => ({
  detectOllamaModels: mockState.detectOllamaModels,
  detectOllamaToolCapableModels: mockState.detectOllamaToolCapableModels,
}));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  getToolsMetadata: mockState.getToolsMetadata,
}));

vi.mock("@/lib/apis/mcp-tokenizer-api", () => ({
  countTextTokens: mockState.countTextTokens,
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn(),
  getAuthHeaders: vi.fn(() => ({})),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    getAccessToken: mockState.getAccessToken,
  }),
}));

// Soft reads (billing, credits, quota, notifications) go through useQueries;
// withUseQueries answers them from this mock's useQuery.
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
  // useChatSession resolves the Convex client to submit elicitation answers
  // straight to the rendezvous table (the blocked replica isn't addressable).
  useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
  useConvexAuth: () => mockState.convexAuth,
  // useChatSession reads the credit balance (to lock free models at 0
  // credits); no balance in these tests → outOfCredits resolves false.
  useQuery: () => undefined,
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: vi.fn((options: { onData?: (part: unknown) => void }) => {
    mockState.chatOnData = options.onData ?? null;
    return {
      messages: [],
      sendMessage: mockState.sendMessage,
      stop: mockState.stop,
      status: "ready",
      error: undefined,
      setMessages: mockState.setMessages,
      addToolApprovalResponse: mockState.addToolApprovalResponse,
    };
  }),
}));

vi.mock("ai", () => ({
  DefaultChatTransport: class MockTransport {
    constructor(_options: unknown) {}
  },
  generateId: vi.fn(() => nextSessionId()),
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
  convertToModelMessages: vi.fn(async () => []),
}));

describe("useChatSession live trace state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.chatOnData = null;
    mockState.idCounter = 0;
    mockState.convexAuth.isAuthenticated = true;
    mockState.convexAuth.isLoading = false;
  });

  it("keeps a validated Claude part on its sending turn only, outside the transcript", async () => {
    const { result, rerender } = renderHook(
      scope => useChatSession({ selectedServers: [], claudeRawScope: scope }),
      { initialProps: "first" },
    );
    await waitFor(() => expect(mockState.chatOnData).not.toBeNull());
    const claudeInventory = {
      source: "local",
      attempts: [{ id: "00000000-0000-4000-8000-000000000001", entries: [["inline", "alpha"]] }],
    };
    act(() => {
      mockState.chatOnData?.(tracePart({ type: "turn_start", turnId: "a", promptIndex: 0, startedAtMs: 1 }));
      const send = (snapshot: unknown) => mockState.chatOnData?.({
        type: "data-claudeInventory",
        data: { turnId: "a", claudeInventory: snapshot },
      });
      send({ ...claudeInventory, source: "hosted" });
      send(claudeInventory);
      send({ ...claudeInventory, body: "unexpected" });
      mockState.chatOnData?.(tracePart({ type: "turn_start", turnId: "b", promptIndex: 1, startedAtMs: 2 }));
      mockState.chatOnData?.({type: "data-claudeInventory", data: {turnId: "a", claudeInventory: {...claudeInventory, source:"hosted"}}});
    });
    expect(result.current.claudeRaw?.turns).toEqual([
      {turnId: "a", inventory: claudeInventory}, {turnId: "b"},
    ]);
    expect(JSON.stringify(result.current.liveTraceEnvelope)).not.toContain("alpha");
    rerender("second");
    expect(result.current.claudeRaw?.turns[0].inventory).toBeUndefined();
    rerender("first");
    expect(result.current.claudeRaw?.turns[0].inventory).toBeUndefined();
  });

  it("keeps the run after a sign-in in the live trace, for Raw (KES-1101)", async () => {
    const { result } = renderHook(() =>
      useChatSession({ selectedServers: ["server-1"] }),
    );
    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });
    const tool = (id: string, pause: Record<string, unknown>) => ({
      id,
      name: "get_my_orders",
      category: "tool",
      startMs: 10,
      endMs: 20,
      promptIndex: 0,
      stepIndex: 0,
      toolCallId: "call_1",
      status: "ok",
      pause,
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-1",
          promptIndex: 0,
          startedAtMs: 1000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-1",
          promptIndex: 0,
          snapshot: {
            traceVersion: 1,
            promptIndex: 0,
            messages: [{ role: "user", content: "show my orders" }],
            spans: [
              {
                id: "turn-1-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 100,
                promptIndex: 0,
                stepIndex: 0,
                status: "ok",
              },
              tool("after-sign-in", { reason: "sign_in", resumed: true }),
              tool("approved", { reason: "approval", resumed: true }),
            ],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(
        result.current.liveTraceEnvelope?.spans?.map((span) => span.id),
      ).toEqual(["turn-1-step-0", "after-sign-in", "approved"]);
    });
  });

  it("accumulates streamed snapshots into a rebased trace envelope", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    expect(result.current.traceViewsSupported).toBe(true);
    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-1",
          promptIndex: 0,
          startedAtMs: 1000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-1",
          promptIndex: 0,
          snapshot: {
            traceVersion: 1,
            promptIndex: 0,
            messages: [
              { role: "user", content: "First prompt" },
              { role: "assistant", content: "First answer" },
            ],
            spans: [
              {
                id: "turn-1-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 100,
                promptIndex: 0,
                stepIndex: 0,
                status: "ok",
              },
            ],
            usage: {
              totalTokens: 5,
            },
          },
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "turn_finish",
          turnId: "turn-1",
          promptIndex: 0,
          usage: {
            totalTokens: 5,
          },
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-2",
          promptIndex: 1,
          startedAtMs: 2000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-2",
          promptIndex: 1,
          snapshot: {
            traceVersion: 1,
            promptIndex: 1,
            messages: [
              { role: "user", content: "First prompt" },
              { role: "assistant", content: "First answer" },
              { role: "user", content: "Second prompt" },
              { role: "assistant", content: "Second answer" },
            ],
            spans: [
              {
                id: "turn-2-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 50,
                promptIndex: 1,
                stepIndex: 0,
                status: "ok",
              },
            ],
            usage: {
              totalTokens: 3,
            },
          },
        }),
      );
    });

    let envelope = result.current.liveTraceEnvelope;
    await waitFor(() => {
      envelope = result.current.liveTraceEnvelope;
      expect(envelope?.spans).toHaveLength(2);
    });

    expect(envelope?.spans?.[0]).toMatchObject({
      id: "turn-1-step-0",
      startMs: 0,
      endMs: 100,
    });
    expect(envelope?.spans?.[1]).toMatchObject({
      id: "turn-2-step-0",
      startMs: 100,
      endMs: 150,
    });
    expect(envelope?.turns).toEqual([
      expect.objectContaining({
        turnId: "turn-1",
        durationMs: 100,
      }),
      expect.objectContaining({
        turnId: "turn-2",
        durationMs: 50,
      }),
    ]);
    expect(envelope?.usage).toMatchObject({
      totalTokens: 8,
    });
    expect(envelope?.traceStartedAtMs).toBe(1000);
    expect(envelope?.traceEndedAtMs).toBe(1150);
    await waitFor(() => {
      expect(result.current.hasTraceSnapshot).toBe(true);
    });
  });

  it("marks a new active turn as pending until its first snapshot arrives", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-1",
          promptIndex: 0,
          startedAtMs: 1000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-1",
          promptIndex: 0,
          snapshot: {
            traceVersion: 1,
            promptIndex: 0,
            messages: [
              { role: "user", content: "First prompt" },
              { role: "assistant", content: "First answer" },
            ],
            spans: [
              {
                id: "turn-1-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 100,
                promptIndex: 0,
                stepIndex: 0,
                status: "ok",
              },
            ],
          },
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "turn_finish",
          turnId: "turn-1",
          promptIndex: 0,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-2",
          promptIndex: 1,
          startedAtMs: 2000,
        }),
      );
    });

    let envelope = result.current.liveTraceEnvelope;
    await waitFor(() => {
      envelope = result.current.liveTraceEnvelope;
      expect(envelope?.spans?.length).toBeGreaterThanOrEqual(3);
    });

    expect(result.current.hasTraceSnapshot).toBe(false);
    expect(result.current.hasLiveTimelineContent).toBe(true);
    expect(envelope?.spans?.[0]).toMatchObject({
      id: "turn-1-step-0",
    });
    expect(envelope?.spans?.some((s) => s.id.startsWith("pv-"))).toBe(true);

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-2",
          promptIndex: 1,
          snapshot: {
            traceVersion: 1,
            promptIndex: 1,
            messages: [
              { role: "user", content: "First prompt" },
              { role: "assistant", content: "First answer" },
              { role: "user", content: "Second prompt" },
              { role: "assistant", content: "Second answer" },
            ],
            spans: [
              {
                id: "turn-2-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 25,
                promptIndex: 1,
                stepIndex: 0,
                status: "ok",
              },
            ],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(result.current.hasTraceSnapshot).toBe(true);
    });
  });

  it("does not report live timeline content when snapshot has no spans", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-1",
          promptIndex: 0,
          startedAtMs: 1000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-1",
          promptIndex: 0,
          snapshot: {
            traceVersion: 1,
            promptIndex: 0,
            messages: [
              { role: "user", content: "Hi" },
              { role: "assistant", content: "Hello" },
            ],
            spans: [],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(result.current.hasTraceSnapshot).toBe(true);
    });

    expect(result.current.hasLiveTimelineContent).toBe(false);
  });

  it("accumulates streamed request payload snapshots by turn and step", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "request_payload",
          turnId: "turn-1",
          promptIndex: 0,
          stepIndex: 0,
          payload: {
            system: "System 1",
            tools: {
              greet: {
                name: "greet",
                description: "Say hello",
                inputSchema: {
                  type: "object",
                  properties: {},
                  additionalProperties: false,
                },
              },
            },
            messages: [{ role: "user", content: "Hi" }],
          },
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "request_payload",
          turnId: "turn-1",
          promptIndex: 0,
          stepIndex: 1,
          payload: {
            system: "System 1",
            tools: {},
            messages: [
              { role: "user", content: "Hi" },
              { role: "assistant", content: "Hello" },
            ],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(result.current.requestPayloadHistory).toHaveLength(2);
    });

    expect(result.current.requestPayloadHistory).toEqual([
      expect.objectContaining({
        turnId: "turn-1",
        promptIndex: 0,
        stepIndex: 0,
      }),
      expect.objectContaining({
        turnId: "turn-1",
        promptIndex: 0,
        stepIndex: 1,
      }),
    ]);
    expect(result.current.liveTraceEnvelope?.requestPayloads).toEqual(
      result.current.requestPayloadHistory,
    );
  });

  it("clears live trace state when the chat session resets", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-1",
          promptIndex: 0,
          startedAtMs: 1000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-1",
          promptIndex: 0,
          snapshot: {
            traceVersion: 1,
            promptIndex: 0,
            messages: [
              { role: "user", content: "First prompt" },
              { role: "assistant", content: "First answer" },
            ],
            spans: [
              {
                id: "turn-1-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 100,
                promptIndex: 0,
                stepIndex: 0,
                status: "ok",
              },
            ],
          },
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "request_payload",
          turnId: "turn-1",
          promptIndex: 0,
          stepIndex: 0,
          payload: {
            system: "You are helpful",
            tools: {},
            messages: [{ role: "user", content: "First prompt" }],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(result.current.liveTraceEnvelope?.spans).toHaveLength(1);
      expect(result.current.requestPayloadHistory).toHaveLength(1);
    });

    const initialSessionId = result.current.chatSessionId;

    act(() => {
      result.current.resetChat();
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).not.toBe(initialSessionId);
      expect(result.current.liveTraceEnvelope).toBeNull();
      expect(result.current.requestPayloadHistory).toEqual([]);
      expect(result.current.hasTraceSnapshot).toBe(false);
      expect(result.current.hasLiveTimelineContent).toBe(false);
    });
  });

  it("puts the event a live turn_start carries on the envelope, and none for a typed turn", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );
    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });
    const event = {
      name: "demo.ping",
      receivedAt: 4_900,
      delivery: "push" as const,
      origin: "server" as const,
    };

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "typed",
          promptIndex: 0,
          startedAtMs: 1_000,
        }),
      );
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "evented",
          promptIndex: 1,
          startedAtMs: 5_000,
          event,
        }),
      );
    });

    await waitFor(() => {
      expect(result.current.liveTraceEnvelope?.turnEvents).toEqual([
        { promptIndex: 1, turnStartedAtMs: 5_000, event },
      ]);
    });
  });

  it("exposes preview waterfall spans before the first trace_snapshot", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-pre",
          promptIndex: 0,
          startedAtMs: 5000,
        }),
      );
    });

    await waitFor(() => {
      expect(result.current.hasLiveTimelineContent).toBe(true);
      expect(result.current.hasTraceSnapshot).toBe(false);
    });

    const env = result.current.liveTraceEnvelope;
    expect(env?.spans?.length).toBeGreaterThanOrEqual(2);
    expect(env?.spans?.some((s) => s.category === "llm")).toBe(true);

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "text_delta",
          turnId: "turn-pre",
          promptIndex: 0,
          stepIndex: 0,
          delta: "hello",
        }),
      );
    });

    await waitFor(() => {
      const llm = result.current.liveTraceEnvelope?.spans?.find(
        (s) => s.category === "llm" && s.id.startsWith("pv-"),
      );
      expect(llm && llm.endMs > llm.startMs).toBe(true);
    });
  });

  it("ignores heartbeat trace events without affecting visible state", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_start",
          turnId: "turn-hb",
          promptIndex: 0,
          startedAtMs: 1000,
        }),
      );
    });

    const envelopeBefore = result.current.liveTraceEnvelope;
    const eventsBefore = envelopeBefore?.events?.length ?? 0;

    // Fire a flurry of heartbeats — these should NOT mutate state, NOT
    // appear in the visible event list, and NOT alter the envelope.
    act(() => {
      for (let i = 0; i < 5; i += 1) {
        mockState.chatOnData?.(
          tracePart({
            type: "heartbeat",
            turnId: "turn-hb",
            promptIndex: 0,
          }),
        );
      }
    });

    const envelopeAfter = result.current.liveTraceEnvelope;
    expect(envelopeAfter?.events?.length ?? 0).toBe(eventsBefore);
    const seenHeartbeat = envelopeAfter?.events?.some(
      (e: any) => e?.type === "heartbeat",
    );
    expect(seenHeartbeat).not.toBe(true);
  });

  it("evicts the oldest turns once the live trace turn cap is exceeded", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    // MAX_LIVE_TRACE_TURNS is 200 — push 10 turns past it so the boundary is
    // unambiguous: turn-0..turn-9 must be evicted, turn-10..turn-209 must
    // survive (exactly 200 turns).
    const MAX_LIVE_TRACE_TURNS = 200;
    const TOTAL_TURNS = 210;
    act(() => {
      for (let i = 0; i < TOTAL_TURNS; i += 1) {
        const turnId = `turn-${i}`;
        mockState.chatOnData?.(
          tracePart({
            type: "turn_start",
            turnId,
            promptIndex: i,
            startedAtMs: i * 1000,
          }),
        );
        mockState.chatOnData?.(
          tracePart({
            type: "request_payload",
            turnId,
            promptIndex: i,
            stepIndex: 0,
            payload: {
              system: "System",
              tools: {},
              messages: [{ role: "user", content: `Prompt ${i}` }],
            },
          }),
        );
      }
    });

    await waitFor(() => {
      expect(result.current.requestPayloadHistory).toHaveLength(
        MAX_LIVE_TRACE_TURNS,
      );
    });

    const payloadTurnIds = result.current.requestPayloadHistory.map(
      (entry) => entry.turnId,
    );
    expect(payloadTurnIds).not.toContain("turn-9");
    expect(payloadTurnIds[0]).toBe("turn-10");
    expect(payloadTurnIds).toContain(`turn-${TOTAL_TURNS - 1}`);

    // `turnOrder`/`turns` (surfaced via liveTraceEnvelope.turns) must be
    // bounded too, not just requestPayloadHistory — a regression that only
    // trims the payload history would still leak turn state.
    const envelopeTurnIds = result.current.liveTraceEnvelope?.turns?.map(
      (turn) => turn.turnId,
    );
    expect(envelopeTurnIds).toHaveLength(MAX_LIVE_TRACE_TURNS);
    expect(envelopeTurnIds).not.toContain("turn-9");
    expect(envelopeTurnIds?.[0]).toBe("turn-10");
    expect(envelopeTurnIds).toContain(`turn-${TOTAL_TURNS - 1}`);
  });

  it("evicts the oldest turn when the 201st turn arrives via trace_snapshot", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    const MAX_LIVE_TRACE_TURNS = 200;
    act(() => {
      for (let i = 0; i < MAX_LIVE_TRACE_TURNS; i += 1) {
        mockState.chatOnData?.(
          tracePart({
            type: "turn_start",
            turnId: `turn-${i}`,
            promptIndex: i,
            startedAtMs: i * 1000,
          }),
        );
      }
    });

    await waitFor(() => {
      expect(result.current.liveTraceEnvelope?.turns).toHaveLength(
        MAX_LIVE_TRACE_TURNS,
      );
    });

    // The 201st turn arrives only as a trace_snapshot (no turn_start) — this
    // return path must evict turn-0 the same way turn_start/request_payload
    // do.
    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "trace_snapshot",
          turnId: "turn-200",
          promptIndex: 200,
          snapshot: {
            traceVersion: 1,
            promptIndex: 200,
            messages: [{ role: "user", content: "Prompt 200" }],
            spans: [],
          },
        }),
      );
    });

    await waitFor(() => {
      const turnIds = result.current.liveTraceEnvelope?.turns?.map(
        (turn) => turn.turnId,
      );
      expect(turnIds).toHaveLength(MAX_LIVE_TRACE_TURNS);
      expect(turnIds).not.toContain("turn-0");
      expect(turnIds).toContain("turn-200");
    });
  });

  it("evicts the oldest turn when the 201st turn arrives via turn_finish", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
      expect(mockState.chatOnData).not.toBeNull();
    });

    const MAX_LIVE_TRACE_TURNS = 200;
    act(() => {
      for (let i = 0; i < MAX_LIVE_TRACE_TURNS; i += 1) {
        mockState.chatOnData?.(
          tracePart({
            type: "turn_start",
            turnId: `turn-${i}`,
            promptIndex: i,
            startedAtMs: i * 1000,
          }),
        );
      }
    });

    await waitFor(() => {
      expect(result.current.liveTraceEnvelope?.turns).toHaveLength(
        MAX_LIVE_TRACE_TURNS,
      );
    });

    // The 201st turn arrives only as a turn_finish (no prior turn_start) —
    // `ensureTurnState` creates it fresh, and this return path must also
    // evict turn-0.
    act(() => {
      mockState.chatOnData?.(
        tracePart({
          type: "turn_finish",
          turnId: "turn-200",
          promptIndex: 200,
        }),
      );
    });

    await waitFor(() => {
      const turnIds = result.current.liveTraceEnvelope?.turns?.map(
        (turn) => turn.turnId,
      );
      expect(turnIds).toHaveLength(MAX_LIVE_TRACE_TURNS);
      expect(turnIds).not.toContain("turn-0");
      expect(turnIds).toContain("turn-200");
    });
  });
});
