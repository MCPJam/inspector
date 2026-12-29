import { toast } from "sonner";
import { authFetch } from "@/lib/session-token";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatSession } from "../use-chat-session";
import { useHostedMrtrStore } from "@/stores/hosted-mrtr-store";
import { HOSTED_MRTR_DATA_PART_TYPE } from "@/shared/mrtr-continuation";
import { legacyFormAnswerApplied } from "@/lib/legacy-form-answers";

/**
 * Hosted MRTR browser consumer leg (MCP 2026-07-28 §12.5): the chat hook
 * consumes `data-mrtr-input-required`, renders the round on the shared dialog
 * rail, and resumes by RE-DRIVING the turn with an `mrtrResume` descriptor.
 */

const mockState = vi.hoisted(() => ({
  actorId: undefined as string | undefined,
  policyBlocked: false,
  prepareAnswer: vi.fn(async (_value: unknown) => "blob-1"),
  uiFulfillment: null as (() => Promise<boolean>) | null,
  chatOnData: null as ((part: unknown) => void) | null,
  chatOnError: null as ((error: Error) => void) | null,
  chatBody: null as (() => Record<string, unknown>) | null,
  chatOnFinish: null as ((data: { isAbort: boolean; message: { id: string }; finishReason: string }) => void) | null,
  chatStatus: "ready" as string,
  messages: [] as unknown[],
  convexMutation: vi.fn(async () => ({ ok: true })),
  setMessages: vi.fn(),
  sendMessage: vi.fn(async () => {}),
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
  convexAuth: { isAuthenticated: true, isLoading: false },
  detectOllamaModels: vi.fn(async () => ({
    isRunning: false,
    availableModels: [],
  })),
  detectOllamaToolCapableModels: vi.fn(async () => []),
  cancelContinuation: vi.fn(async () => ({
    ok: true as const,
    continuationStatus: "cancelled",
  })),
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

function mrtrPart(data: unknown) {
  return { type: HOSTED_MRTR_DATA_PART_TYPE, data };
}

function inputRequired(overrides: Record<string, unknown> = {}) {
  return {
    kind: "input_required",
    continuationId: "cont-1",
    version: 1,
    serverId: "srv-1",
    serverName: "GitHub",
    method: "tools/call",
    operationLabel: "create_issue",
    round: 0,
    inputRequests: [
      {
        key: "branch",
        mode: "form",
        message: "Pick a branch",
        requestedSchema: { type: "object", properties: {} },
      },
    ],
    expiresAt: Date.now() + 300_000,
    ...overrides,
  };
}

const openToolCallMessage = {
  id: "assistant-1",
  role: "assistant",
  parts: [
    {
      type: "tool-create_issue",
      toolCallId: "call-1",
      state: "input-available",
    },
  ],
};

vi.mock("@/lib/apis/web/mrtr-api", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/apis/web/mrtr-api")
  >("@/lib/apis/web/mrtr-api");
  return {
    ...actual,
    cancelHostedMrtrContinuation: mockState.cancelContinuation,
  };
});

const mockApplyToolCallStepUp = vi.hoisted(() => vi.fn());
vi.mock("@/state/oauth-orchestrator", () => ({
  applyToolCallStepUp: (...args: unknown[]) => mockApplyToolCallStepUp(...args),
}));

vi.mock("@/lib/config", () => ({ HOSTED_MODE: false }));

vi.mock("@/components/chat-v2/shared/model-helpers", () => ({
  buildAvailableModels: vi.fn(() => [mcpJamModel]),
  getDefaultModel: vi.fn(() => mcpJamModel),
  isMCPJamProvidedModelMenuItem: vi.fn((model: { id: string }) =>
    String(model.id).includes("/")
  ),
}));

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

vi.mock("../org-policy-chat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../org-policy-chat")>()),
  orgPolicyBlocksChatSend: () => mockState.policyBlocked,
}));

vi.mock("@/lib/webmcp/ui-tool-approval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/webmcp/ui-tool-approval")>();
  return {
    ...actual,
    createUiAwareApprovalResponseHandler: (deps: Parameters<typeof actual.createUiAwareApprovalResponseHandler>[0]) => {
      const respond = actual.createUiAwareApprovalResponseHandler(deps);
      return (response: Parameters<typeof respond>[0]) =>
        mockState.uiFulfillment ? mockState.uiFulfillment() : respond(response);
    },
  };
});

vi.mock("@/lib/apis/private-form-answer", () => ({
  createPrivateFormAnswer: () => ({ prepare: mockState.prepareAnswer, dispose: vi.fn() }),
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn(),
  getAuthHeaders: vi.fn(() => ({})),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: mockState.actorId ? { id: mockState.actorId } : null, getAccessToken: mockState.getAccessToken }),
}));

// Soft reads (billing, credits, quota, notifications) go through useQueries;
// withUseQueries answers them from this mock's useQuery.
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
  useConvexAuth: () => mockState.convexAuth,
  useQuery: () => undefined,
  useConvex: () => ({ mutation: mockState.convexMutation }),
}));

vi.mock("@ai-sdk/react", () => ({
  useChat: vi.fn((options: { onData?: (part: unknown) => void; onError?: (error: Error) => void; onFinish?: typeof mockState.chatOnFinish }) => {
    mockState.chatOnData = options.onData ?? null;
    mockState.chatOnError = options.onError ?? null;
    mockState.chatOnFinish = options.onFinish ?? null;
    return {
      messages: mockState.messages,
      sendMessage: mockState.sendMessage,
      stop: mockState.stop,
      status: mockState.chatStatus,
      error: undefined,
      setMessages: mockState.setMessages,
      addToolApprovalResponse: mockState.addToolApprovalResponse,
    };
  }),
}));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  DefaultChatTransport: class MockTransport {
    constructor(options: { body?: () => Record<string, unknown> }) { mockState.chatBody = options.body ?? null; }
  },
  generateId: vi.fn(() => nextSessionId()),
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
  convertToModelMessages: vi.fn(async () => []),
}));

async function renderChatSession() {
  const rendered = renderHook(() =>
    useChatSession({ selectedServers: ["server-1"] })
  );
  await waitFor(() => {
    expect(mockState.chatOnData).not.toBeNull();
  });
  return rendered;
}

function activeRoundKey(): string {
  const round = useHostedMrtrStore.getState().rounds[0];
  if (!round) throw new Error("expected a queued MRTR round");
  return round.key;
}

const answers = {
  branch: { action: "accept" as const, content: { b: "main" } },
};

describe("useChatSession hosted MRTR", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.chatOnData = null;
    mockState.chatStatus = "ready";
    mockState.policyBlocked = false;
    mockState.uiFulfillment = null;
    mockState.idCounter = 0;
    mockState.messages = [openToolCallMessage];
    mockState.sendMessage.mockResolvedValue(undefined as never);
    mockState.cancelContinuation.mockResolvedValue({
      ok: true,
      continuationStatus: "cancelled",
    } as never);
    useHostedMrtrStore.getState().__reset();
    mockApplyToolCallStepUp.mockResolvedValue({ action: "throw" });
  });

  it("queues a streamed input_required round on the dialog rail", async () => {
    await renderChatSession();

    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });

    const rounds = useHostedMrtrStore.getState().rounds;
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({
      continuationId: "cont-1",
      round: 0,
      serverId: "srv-1",
      operationLabel: "create_issue",
    });
  });

  it("dedupes a re-delivered part for the same continuation round", async () => {
    await renderChatSession();

    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });

    expect(useHostedMrtrStore.getState().rounds).toHaveLength(1);
  });

  it("resumes the turn with the ElicitResult and the suspended tool call", async () => {
    await renderChatSession();
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });

    await act(async () => {
      await useHostedMrtrStore.getState().submit(activeRoundKey(), answers);
    });

    expect(mockState.sendMessage).toHaveBeenCalledWith(undefined, {
      body: {
        mrtrResume: {
          toolCallId: "call-1",
          serverId: "srv-1",
          continuationId: "cont-1",
          round: 0,
          responses: answers,
        },
      },
    });
    expect(useHostedMrtrStore.getState().rounds).toHaveLength(0);
  });

  it.each([
    ["the first read", "cont-setup", "call-setup"],
    ["the second read", "cont-billing", "call-billing"],
  ])("answers %s of two paused resource reads into its own call", async (_label, continuationId, toolCallId) => {
    const read = (id: string, uri: string) => ({
      type: "tool-read_mcp_resource",
      toolCallId: id,
      state: "input-available",
      input: { server: "GitHub", uri },
    });
    mockState.messages = [
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          read("call-setup", "manual://setup"),
          read("call-billing", "manual://billing"),
        ],
      },
    ];
    await renderChatSession();
    act(() => {
      for (const [id, uri] of [
        ["cont-setup", "manual://setup"],
        ["cont-billing", "manual://billing"],
      ]) {
        mockState.chatOnData?.(
          mrtrPart(
            inputRequired({
              continuationId: id,
              method: "resources/read",
              operationLabel: uri,
            })
          )
        );
      }
    });

    await act(async () => {
      await useHostedMrtrStore.getState().submit(`${continuationId}:0`, answers);
    });

    expect(mockState.sendMessage).toHaveBeenCalledWith(undefined, {
      body: {
        mrtrResume: expect.objectContaining({ continuationId, toolCallId }),
      },
    });
  });

  it.each(["work", "personal"])("sends the %s account's answer back to that account and its own call", async (account) => {
    const accounts = ["work", "personal"];
    mockState.messages = [
      {
        id: "assistant-1",
        role: "assistant",
        parts: accounts.map((name) => ({
          type: "tool-read_mcp_resource",
          toolCallId: `call-${name}`,
          state: "input-available",
          input: { server: `GitHub (${name})`, uri: "manual://setup" },
        })),
      },
    ];
    await renderChatSession();
    act(() => {
      for (const name of accounts) {
        mockState.chatOnData?.(
          mrtrPart(
            inputRequired({
              continuationId: `cont-${name}`,
              connectionId: name,
              toolCallId: `call-${name}`,
              method: "resources/read",
              operationLabel: "manual://setup",
            })
          )
        );
      }
    });

    await act(async () => {
      await useHostedMrtrStore.getState().submit(`cont-${account}:0`, answers);
    });

    expect(mockState.sendMessage).toHaveBeenCalledWith(undefined, {
      body: {
        mrtrResume: expect.objectContaining({
          continuationId: `cont-${account}`,
          connectionId: account,
          toolCallId: `call-${account}`,
        }),
      },
    });
  });

  it("refuses a resume the organization's AI key policy blocks, sending and recording nothing", async () => {
    mockState.policyBlocked = true;
    const onMrtrRoundAnswered = vi.fn();
    renderHook(() => useChatSession({ selectedServers: ["server-1"], onMrtrRoundAnswered }));
    await waitFor(() => expect(mockState.chatOnData).not.toBeNull());
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });

    await act(async () => {
      await expect(useHostedMrtrStore.getState().submit(activeRoundKey(), answers)).rejects.toThrow();
    });

    expect(mockState.sendMessage).not.toHaveBeenCalled();
    expect(onMrtrRoundAnswered).not.toHaveBeenCalled();
    // Kept with its answers, for a retry once a model is allowed.
    expect(useHostedMrtrStore.getState().rounds).toHaveLength(1);
  });

  it("refuses an owned resume when the policy blocks while its answer is prepared", async () => {
    let finishPrepare: (id: string) => void = () => {};
    mockState.prepareAnswer.mockImplementationOnce(() => new Promise<string>((resolve) => { finishPrepare = resolve; }));
    const onMrtrRoundAnswered = vi.fn();
    const { rerender } = renderHook(() => useChatSession({ selectedServers: ["server-1"], onMrtrRoundAnswered }));
    await waitFor(() => expect(mockState.chatOnData).not.toBeNull());
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired({
        pluginModelOperation: { instanceToken: "a".repeat(43), toolCallId: "call-1", toolName: "create_issue" },
      })));
    });

    let submitted: Promise<void> = Promise.resolve();
    act(() => {
      submitted = useHostedMrtrStore.getState().submit(activeRoundKey(), answers);
    });
    await waitFor(() => expect(mockState.prepareAnswer).toHaveBeenCalled());
    mockState.policyBlocked = true;
    rerender();
    await act(async () => {
      finishPrepare("blob-1");
      await expect(submitted).rejects.toThrow();
    });

    expect(mockState.sendMessage).not.toHaveBeenCalled();
    expect(onMrtrRoundAnswered).not.toHaveBeenCalled();
    expect(useHostedMrtrStore.getState().rounds).toHaveLength(1);
  });

  it("replaces the round when the resumed turn asks for another one", async () => {
    await renderChatSession();
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });
    await act(async () => {
      await useHostedMrtrStore.getState().submit(activeRoundKey(), answers);
    });

    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired({ round: 1 })));
    });

    const rounds = useHostedMrtrStore.getState().rounds;
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({ round: 1 });

    await act(async () => {
      await useHostedMrtrStore.getState().submit(activeRoundKey(), answers);
    });
    expect(mockState.sendMessage).toHaveBeenLastCalledWith(undefined, {
      body: { mrtrResume: expect.objectContaining({ round: 1 }) },
    });
  });

  describe("owned plugin form answer", () => {
    const owned = {
      pluginModelOperation: {
        instanceToken: "a".repeat(43),
        toolCallId: "call-1",
        toolName: "create_issue",
      },
      pluginFormProfile: {
        origin: "server",
        fileResources: false,
        userResources: false,
        previews: false,
      },
    };
    let hook: Awaited<ReturnType<typeof renderChatSession>>;
    async function answerOwnedRound() {
      hook = await renderChatSession();
      act(() => {
        mockState.chatOnData?.(mrtrPart(inputRequired(owned)));
      });
      expect(useHostedMrtrStore.getState().rounds[0]?.hostProfile).toBe(
        "chatgpt",
      );
      let sent: unknown;
      await act(async () => {
        sent = await useHostedMrtrStore
          .getState()
          .submit(activeRoundKey(), answers);
      });
      expect(mockState.sendMessage).toHaveBeenCalledOnce();
      expect(useHostedMrtrStore.getState().rounds).toHaveLength(0);
      // Wrapped: an async function would wait for the promise it returns.
      return { applied: (sent as { applied: Promise<unknown> }).applied };
    }
    const settledState = (applied: Promise<unknown>) => {
      const state = { value: "pending" };
      void applied.then(() => (state.value = "settled"));
      return state;
    };

    it("is applied only when the resumed turn resolves the tool call", async () => {
      let finishTurn!: () => void;
      mockState.sendMessage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishTurn = resolve;
          }) as never,
      );
      const { applied } = await answerOwnedRound();
      const state = settledState(applied);
      await act(async () => {});
      expect(state.value).toBe("pending");
      act(() => {
        mockState.chatOnData?.(
          mrtrPart({
            kind: "resolved",
            version: 1,
            continuationId: "cont-1",
            outcome: "completed",
            pluginModelOperation: owned.pluginModelOperation,
          }),
        );
      });
      await expect(applied).resolves.toBeUndefined();
      await act(async () => finishTurn());
    });

    it("fails when the resumed call returns an MCP error result", async () => {
      mockState.sendMessage.mockImplementationOnce(
        () => new Promise<void>(() => {}) as never,
      );
      const { applied } = await answerOwnedRound();
      act(() => {
        mockState.chatOnData?.(
          mrtrPart({
            kind: "resolved",
            version: 1,
            continuationId: "cont-1",
            outcome: "completed",
            toolError: true,
            pluginModelOperation: owned.pluginModelOperation,
          }),
        );
      });
      await expect(applied).resolves.toBeInstanceOf(Error);
    });

    it("is applied when the resumed turn asks for the call's next round", async () => {
      mockState.sendMessage.mockImplementationOnce(
        () => new Promise<void>(() => {}) as never,
      );
      const { applied } = await answerOwnedRound();
      act(() => {
        mockState.chatOnData?.(mrtrPart(inputRequired({ ...owned, round: 1 })));
      });
      await expect(applied).resolves.toBeUndefined();
    });

    it("fails with the stream's error code when the resumed turn fails", async () => {
      mockState.sendMessage.mockImplementationOnce((async () => {
        mockState.chatOnError?.(new Error("CONTINUATION_DENIED"));
      }) as never);
      const { applied } = await answerOwnedRound();
      await expect(applied).resolves.toMatchObject({
        code: "CONTINUATION_DENIED",
      });
    });

    const finishTurn = (isAbort: boolean) =>
      mockState.sendMessage.mockImplementationOnce((async () => {
        mockState.chatOnFinish?.({
          isAbort,
          message: { id: "reply" },
          finishReason: isAbort ? "other" : "stop",
        });
        // A ready-transition effect consumes the flag before the send resolves.
        hook.result.current.consumeTurnAborted();
      }) as never);

    it("is withdrawn, not failed, when the resumed turn is stopped", async () => {
      finishTurn(true);
      const { applied } = await answerOwnedRound();
      await expect(applied).resolves.toMatchObject({ name: "AbortError" });
    });

    it("is refused when the resumed turn finishes without applying the answer", async () => {
      finishTurn(false);
      const { applied } = await answerOwnedRound();
      await expect(applied).resolves.toMatchObject({ code: "refused" });
    });
  });

  it("fails fast on a version this bundle does not speak", async () => {
    // Mixed-version rollout: withdraw instead of rendering a round we could
    // never resume (which would leave the user staring at a dead dialog).
    await renderChatSession();

    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired({ version: 99 })));
    });

    expect(useHostedMrtrStore.getState().rounds).toHaveLength(0);
    expect(mockState.cancelContinuation).toHaveBeenCalledWith({
      continuationId: "cont-1",
      reason: "client hosted-MRTR version mismatch",
    });
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });

  it("clears the rail when the continuation resolves server-side", async () => {
    await renderChatSession();
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });
    expect(useHostedMrtrStore.getState().rounds).toHaveLength(1);

    act(() => {
      mockState.chatOnData?.(
        mrtrPart({
          kind: "resolved",
          continuationId: "cont-1",
          version: 1,
          outcome: "expired",
        })
      );
    });

    expect(useHostedMrtrStore.getState().rounds).toHaveLength(0);
  });

  it("withdraws pending rounds when the user aborts the turn", async () => {
    const { result } = await renderChatSession();
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });

    await act(async () => {
      result.current.stop();
    });

    expect(useHostedMrtrStore.getState().rounds).toHaveLength(0);
    expect(mockState.cancelContinuation).toHaveBeenCalledWith({
      continuationId: "cont-1",
      reason: "dismissed by user",
    });
    expect(mockState.stop).toHaveBeenCalled();
  });

  it("withdraws instead of resuming when the tool call is gone from history", async () => {
    // Reset/fork under an open dialog: there is no slot left to splice the
    // driven result into, so a resume would be consumed for nothing.
    mockState.messages = [];
    await renderChatSession();
    act(() => {
      mockState.chatOnData?.(mrtrPart(inputRequired()));
    });

    await act(async () => {
      await useHostedMrtrStore.getState().submit(activeRoundKey(), answers);
    });

    expect(mockState.sendMessage).not.toHaveBeenCalled();
    expect(mockState.cancelContinuation).toHaveBeenCalledWith({
      continuationId: "cont-1",
      reason: "no unresolved tool call to resume",
    });
  });

  it("ignores malformed MRTR parts", async () => {
    await renderChatSession();

    act(() => {
      mockState.chatOnData?.(mrtrPart({ kind: "input_required" }));
      mockState.chatOnData?.(mrtrPart({ kind: "bogus" }));
      mockState.chatOnData?.({ type: HOSTED_MRTR_DATA_PART_TYPE });
    });

    expect(useHostedMrtrStore.getState().rounds).toHaveLength(0);
    expect(mockState.cancelContinuation).not.toHaveBeenCalled();
  });
});


it("reports an approval no pending call takes, or one the SDK refuses, as not applied", async () => {
  mockState.messages = [{
    id: "a1", role: "assistant",
    parts: [{ type: "tool-book_flight", toolCallId: "c1", state: "approval-requested", input: {}, approval: { id: "ap-1" } }],
  }];
  const { result } = renderHook(() => useChatSession({ selectedServers: ["server-1"] }));

  await expect(result.current.addToolApprovalResponse({ id: "gone", approved: true })).resolves.toBe(false);
  mockState.addToolApprovalResponse.mockRejectedValueOnce(new Error("not applied"));
  await expect(result.current.addToolApprovalResponse({ id: "ap-1", approved: true })).resolves.toBe(false);
  mockState.addToolApprovalResponse.mockResolvedValueOnce(undefined);
  await expect(result.current.addToolApprovalResponse({ id: "ap-1", approved: true })).resolves.toBe(true);
});

it("reports an approved browser tool as applied only when its call was taken", async () => {
  mockState.messages = [{
    id: "a1", role: "assistant",
    parts: [{ type: "dynamic-tool", toolName: "ui_navigate", toolCallId: "c1", state: "approval-requested", input: {}, approval: { id: "ap-1" } }],
  }];
  const { result } = renderHook(() => useChatSession({ selectedServers: ["server-1"] }));
  try {
    mockState.uiFulfillment = () => Promise.resolve(false);
    await expect(result.current.addToolApprovalResponse({ id: "ap-1", approved: true })).resolves.toBe(false);
    mockState.uiFulfillment = () => Promise.reject(new Error("tool failed to start"));
    await expect(result.current.addToolApprovalResponse({ id: "ap-1", approved: true })).resolves.toBe(false);
    mockState.uiFulfillment = () => Promise.resolve(true);
    await expect(result.current.addToolApprovalResponse({ id: "ap-1", approved: true })).resolves.toBe(true);
    expect(mockState.addToolApprovalResponse).not.toHaveBeenCalled();
  } finally {
    mockState.uiFulfillment = null;
  }
});

it.each(["same", "different"])("shows a failed stopped save only in the %s chat", async (destination) => {
  const notice = vi.spyOn(toast, "error").mockReturnValue("notice");
  const rendered = renderHook(() => useChatSession({ selectedServers: [], hostedContext: { projectId: "project" } }));
  const chatSessionId = rendered.result.current.chatSessionId;
  const turnId = "interrupted-request";
  const key = "mcpjam:stopped-turn-saves:" + JSON.stringify(["owner", "project", chatSessionId]);
  try {
    sessionStorage.setItem(key, JSON.stringify([{ turnId, expiresAt: Date.now() + 30_000 }]));
    let settle!: (response: Response) => void;
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    mockState.actorId = "owner";
    rendered.rerender();
    await waitFor(() => expect(settle).toBeTypeOf("function"));
    if (destination === "different") {
      act(() => rendered.result.current.resetChat());
      expect(rendered.result.current.chatSessionId).not.toBe(chatSessionId);
    }
    await act(async () => { settle(Response.json({ outcome: "failed", failureKind: "http_error", chatSessionId, turnId })); });
    if (destination === "same") expect(notice).toHaveBeenCalledWith(
      "Couldn't confirm the stopped reply was saved. Check your chat history.",
      { id: `stopped-save-${chatSessionId}-${turnId}` },
    );
    else expect(notice).not.toHaveBeenCalled();
  } finally {
    rendered.unmount();
    mockState.actorId = undefined;
    sessionStorage.removeItem(key);
    notice.mockRestore();
  }
});

it("accepts the interrupted startup ID for its own turn and refuses it on a later turn", async () => {
  const rendered = renderHook(() => useChatSession({ selectedServers: [], hostedContext: { projectId: "project" } }));
  await waitFor(() => expect(rendered.result.current.isSessionBootstrapComplete).toBe(true));
  const chatSessionId = rendered.result.current.chatSessionId;
  const start = (turnId: string) => {
    const id = mockState.chatBody?.().harnessStartupRequestId;
    act(() => mockState.chatOnData?.({type: "data-trace-event", data: {type: "turn_start", turnId, promptIndex: 0, startedAtMs: 10}}));
    return id;
  };
  const requestId = start("vendor-start");
  expect(requestId).toEqual(expect.any(String));
  const saved = {outcome: "saved", chatSessionId, turnId: requestId, version: 2};
  const receive = () => act(() => mockState.chatOnData?.({type: "data-persist-receipt", data: saved}));
  receive();
  expect(rendered.result.current.consumePersistReceipt()).toEqual(saved);
  expect(start("next-turn")).not.toBe(requestId);
  receive();
  expect(rendered.result.current.consumePersistReceipt()).toBeNull();
});

it("recovers only persistence from a failed receipt, deduplicates chunks and preserves the chat turn", async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ outcome: "saved", chatSessionId: "unused", turnId: "turn", version: 4 }));
  const rendered = renderHook(() => useChatSession({ selectedServers: [], hostedContext: { projectId: "project" } }));
  await waitFor(() => expect(rendered.result.current.isSessionBootstrapComplete).toBe(true));
  const chatSessionId = rendered.result.current.chatSessionId;
  vi.mocked(authFetch).mockResolvedValue(Response.json({ outcome: "saved", chatSessionId, turnId: "turn", version: 4 }));
  vi.mocked(authFetch).mockClear();
  mockState.sendMessage.mockClear();
  const part = { type: "data-persist-receipt", data: { outcome: "failed", failureKind: "http_error", chatSessionId, turnId: "turn", retryProjectId: "project", retryHandle: "ac7bb39a-9219-40ca-802d-583951fab542" } };
  await act(async () => { mockState.chatOnData?.(part); mockState.chatOnData?.(part); await Promise.resolve(); });
  await waitFor(() => expect(vi.mocked(authFetch)).toHaveBeenCalledOnce());
  expect(rendered.result.current.consumePersistReceipt()).toMatchObject({ outcome: "saved", version: 4 });
  expect(mockState.sendMessage).not.toHaveBeenCalled();
  expect(vi.mocked(authFetch).mock.calls[0][0]).toBe("/api/web/chat-persistence");
  act(() => mockState.chatOnData?.({ ...part, data: { ...part.data, chatSessionId: "foreign" } }));
  expect(vi.mocked(authFetch)).toHaveBeenCalledOnce();
  rendered.unmount();
});


it("does not resurrect a consumed failed receipt when recovery finishes late", async () => {
  const rendered = renderHook(() => useChatSession({ selectedServers: [], hostedContext: { projectId: "project" } }));
  await waitFor(() => expect(rendered.result.current.isSessionBootstrapComplete).toBe(true));
  const chatSessionId = rendered.result.current.chatSessionId;
  let resolve!: (response: Response) => void;
  vi.mocked(authFetch).mockReset().mockImplementation(() => new Promise((done) => { resolve = done; }));
  const part = { type: "data-persist-receipt", data: { outcome: "failed", failureKind: "http_error", chatSessionId, turnId: "turn", retryProjectId: "project", retryHandle: "ac7bb39a-9219-40ca-802d-583951fab542" } };
  act(() => mockState.chatOnData?.(part));
  expect(rendered.result.current.consumePersistReceipt()).toMatchObject({ outcome: "failed" });
  await act(async () => { resolve(Response.json({ outcome: "saved", chatSessionId, turnId: "turn", version: 4 })); });
  expect(rendered.result.current.consumePersistReceipt()).toBeNull();
  rendered.unmount();
});


it.each(["finish", "unmount"])("owns renewal by actual request generation and stops on %s", async (end) => {
  const rendered = renderHook(() => useChatSession({ selectedServers: [], hostedContext: { projectId: "project" } }));
  await waitFor(() => expect(rendered.result.current.isSessionBootstrapComplete).toBe(true));
  let body: Record<string, unknown> | undefined;
  act(() => { body = mockState.chatBody?.(); });
  expect(body?.harnessStartupRequestId).toEqual(expect.any(String));
  vi.mocked(authFetch).mockReset().mockResolvedValue(Response.json({ renewed: true, tokenExpiresAt: Date.now() + 300_000 }));
  vi.useFakeTimers();
  const event = { type: "data-turn-authorization", data: {
    handle: "f56e90a1-dc58-443e-85b0-14677744b9b4", projectId: "project",
    chatSessionId: rendered.result.current.chatSessionId, turnId: "turn", requestId: body?.harnessStartupRequestId,
    expiresAt: Date.now() + 120_000, tokenExpiresAt: Date.now() + 300_000,
  } };
  try {
    await act(async () => { mockState.chatOnData?.(event); mockState.chatOnData?.(event); await Promise.resolve(); });
    expect(authFetch).toHaveBeenCalledOnce();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    const signal = vi.mocked(authFetch).mock.calls[0]?.[1]?.signal;
    if (end === "finish") act(() => mockState.chatOnFinish?.({ isAbort: false, message: { id: "reply" }, finishReason: "stop" }));
    else rendered.unmount();
    expect(signal?.aborted).toBe(true);
    act(() => mockState.chatOnData?.(event));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(authFetch).toHaveBeenCalledOnce();
  } finally { if (end !== "unmount") rendered.unmount(); vi.useRealTimers(); }
});

describe("inline form answers", () => {
  const operation = {
    projectId: "project",
    workspaceId: "workspace",
    instanceId: "instance",
    generation: 1,
    serverId: "srv-1",
    invocationId: "call-1",
  };
  afterEach(() => {
    mockState.chatStatus = "ready";
  });

  it("applies an answer once the running turn's tool call has its output", async () => {
    mockState.messages = [openToolCallMessage];
    mockState.chatStatus = "streaming";
    const rendered = await renderChatSession();
    const applied = legacyFormAnswerApplied({ toolCallId: operation.invocationId });
    expect(applied).toBeDefined();
    expect(
      legacyFormAnswerApplied({ toolCallId: "other" }),
    ).toBeUndefined();
    let settled = false;
    void applied!.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);

    mockState.messages = [
      {
        ...openToolCallMessage,
        parts: [{ ...openToolCallMessage.parts[0], state: "output-available" }],
      },
    ];
    rendered.rerender();
    await expect(applied).resolves.toBeUndefined();
    rendered.unmount();
    expect(legacyFormAnswerApplied({ toolCallId: operation.invocationId })).toBeUndefined();
  });

  it("refuses an answer the turn ends without using", async () => {
    mockState.messages = [openToolCallMessage];
    mockState.chatStatus = "streaming";
    const rendered = await renderChatSession();
    const applied = legacyFormAnswerApplied({ toolCallId: operation.invocationId });
    act(() => {
      mockState.chatOnFinish?.({
        isAbort: false,
        message: openToolCallMessage,
        finishReason: "stop",
      } as never);
    });
    await expect(applied).resolves.toMatchObject({ code: "refused" });
    rendered.unmount();
  });

  it("leaves an answer outside a running turn to other owners", async () => {
    mockState.messages = [openToolCallMessage];
    const rendered = await renderChatSession();
    expect(legacyFormAnswerApplied({ toolCallId: operation.invocationId })).toBeUndefined();
    rendered.unmount();
  });
});
