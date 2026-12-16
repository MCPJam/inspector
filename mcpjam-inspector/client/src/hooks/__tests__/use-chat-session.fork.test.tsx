import type { UIMessage } from "@ai-sdk/react";
import { DbUserReadyProvider } from "@/contexts/db-user-ready-context";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { useChatSession } from "../use-chat-session";
import { useWidgetModelContextQueue } from "../use-widget-model-context-queue";
import { makeAppInstance } from "@/test/factories";
import { useAppToolsRegistry } from "@/components/chat-v2/thread/mcp-apps/app-tools-registry";
import { ContinuationChangedError } from "@/lib/continuation-changed";
import { invalidateChatHistoryPrefetch } from "@/components/chat-v2/history/chat-history-prefetch";

const mockState = vi.hoisted(() => ({
  stoppedOwnerCheck: undefined as boolean | undefined,
  readBranchOwner: vi.fn(),
  sendMessage: vi.fn(),
  stop: vi.fn(),
  status: "ready" as "submitted" | "streaming" | "ready" | "error",
  addToolApprovalResponse: vi.fn(),
  getAccessToken: vi.fn(() => new Promise<string | null>(() => {})),
  hasToken: vi.fn(() => false),
  getToken: vi.fn(() => ""),
  getOpenRouterSelectedModels: vi.fn(() => []),
  getOllamaBaseUrl: vi.fn(() => "http://127.0.0.1:11434"),
  getAzureBaseUrl: vi.fn(() => ""),
  getCustomProviderByName: vi.fn(),
  setSelectedModelId: vi.fn(),
  useSharedChatWidgetCapture: vi.fn(),
  detectOllamaModels: vi.fn(async () => ({
    isRunning: false,
    availableModels: [],
  })),
  detectOllamaToolCapableModels: vi.fn(async () => []),
  getToolsMetadata: vi.fn(async () => ({
    metadata: {},
    toolServerMap: {},
    tokenCounts: null,
  })),
  countTextTokens: vi.fn(async () => null),
  toolsMetadataResult: {
    metadata: {},
    toolServerMap: {},
    tokenCounts: null,
  },
  sessionMessages: new Map<string, any[]>(),
  sessionListeners: new Map<string, Set<() => void>>(),
  // Which `Chat` instance each send landed on, keyed by the session id the
  // instance was created for. Real `useChat` recreates its `Chat` on every `id`
  // change and returns that instance's own `sendMessage`, so a send always
  // appends to the store of the instance it came from. A send routed to a stale
  // instance therefore posts the ORIGINAL untruncated history — invisible if
  // the mock hands every id the same spy. See the mock below.
  sendsBySession: new Map<string, any[]>(),
  nextSessionNumber: 1,
  lastTransportOptions: null as any,
  onFinish: null as null | ((event: any) => void),
  sendAutomaticallyWhen: null as null | ((options: any) => boolean),
}));

const baseModel = {
  id: "openai/gpt-4.1-mini",
  name: "GPT-4.1 Mini",
  provider: "openai" as const,
  hosted: true,
};

vi.mock("@/lib/config", () => ({
  HOSTED_MODE: true,
}));

vi.mock("@/components/chat-v2/shared/model-helpers", () => ({
  buildAvailableModels: vi.fn(() => [baseModel]),
  getDefaultModel: vi.fn(() => baseModel),
  isMCPJamProvidedModelMenuItem: vi.fn((model: { id: string }) =>
    String(model.id).includes("/"),
  ),
}));

// The hosted-model catalog hook fetches `/api/mcp/models` for everyone now;
// stub it so it doesn't pollute this test's fetch assertions.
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
    selectedModelId: "openai/gpt-4.1-mini",
    setSelectedModelId: mockState.setSelectedModelId,
    selectedModelIds: ["openai/gpt-4.1-mini"],
    setSelectedModelIds: vi.fn(),
    multiModelEnabled: false,
    setMultiModelEnabled: vi.fn(),
  }),
}));

vi.mock("@/hooks/useSharedChatWidgetCapture", () => ({
  useSharedChatWidgetCapture: mockState.useSharedChatWidgetCapture,
}));

vi.mock("@/lib/ollama-utils", () => ({
  detectOllamaModels: mockState.detectOllamaModels,
  detectOllamaToolCapableModels: mockState.detectOllamaToolCapableModels,
}));

vi.mock("@/lib/apis/mcp-tools-api", () => ({
  getToolsMetadata: vi.fn(async () => mockState.toolsMetadataResult),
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
  useConvex: () => ({
    mutation: vi.fn().mockResolvedValue({ ok: true }),
    query: (ref: FunctionReference<"query">, args: unknown) =>
      getFunctionName(ref) === "harnessApprovalCancellation:stoppedTurnInOtherChat"
        ? Promise.resolve(false)
        : mockState.readBranchOwner(ref, args),
  }),
  useConvexAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
  }),
  // useChatSession reads the credit balance (to lock free models at 0
  // credits); no balance in these tests → outOfCredits resolves false.
  useQuery: (name: string) => name === "users:getCurrentUser" ? { isAnonymous: false } :
    name === "harnessApprovalCancellation:stoppedTurnBlocksSend" ? mockState.stoppedOwnerCheck :
    name === "harnessApprovalCancellation:stoppedTurnInOtherChat" ? false : undefined,
}));

vi.mock("@ai-sdk/react", async () => {
  const React = await import("react");
  const EMPTY_MESSAGES: any[] = [];

  const getListeners = (id: string) => {
    const listeners = mockState.sessionListeners.get(id);
    if (listeners) {
      return listeners;
    }

    const nextListeners = new Set<() => void>();
    mockState.sessionListeners.set(id, nextListeners);
    return nextListeners;
  };

  return {
    useChat: vi.fn(
      ({
        id,
        messages: initialMessages,
        onFinish,
        sendAutomaticallyWhen,
      }: {
        id: string;
        messages?: UIMessage[];
        onFinish?: (event: any) => void;
        sendAutomaticallyWhen?: (options: any) => boolean;
      }) => {
        if (!mockState.sessionMessages.has(id) && initialMessages) {
          mockState.sessionMessages.set(id, initialMessages);
        }
        mockState.onFinish = onFinish ?? null;
        mockState.sendAutomaticallyWhen = sendAutomaticallyWhen ?? null;
        const currentIdRef = React.useRef(id);
        currentIdRef.current = id;
        const getSnapshot = React.useCallback(
          () => mockState.sessionMessages.get(id) ?? EMPTY_MESSAGES,
          [id],
        );
        const subscribe = React.useCallback(
          (listener: () => void) => {
            const listeners = getListeners(id);
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
          [id],
        );
        const messages = React.useSyncExternalStore(
          subscribe,
          getSnapshot,
          getSnapshot,
        );
        const setMessages = React.useCallback(
          (updater: any[] | ((messages: any[]) => any[])) => {
            const activeId = currentIdRef.current;
            const previousMessages =
              mockState.sessionMessages.get(activeId) ?? [];
            const nextMessages =
              typeof updater === "function"
                ? updater(previousMessages)
                : updater;
            mockState.sessionMessages.set(activeId, nextMessages);
            for (const listener of getListeners(activeId)) {
              listener();
            }
          },
          [],
        );

        // Bound to THIS render's `id`, mirroring the real hook: `useChat` returns
        // `chatRef.current.sendMessage`, a per-instance arrow property
        // (`node_modules/ai/dist/index.mjs`) on a `Chat` that is recreated
        // whenever `id` changes (`node_modules/@ai-sdk/react/dist/index.mjs`).
        // A single identity-stable spy shared across ids would make it impossible
        // to tell "sent on the branch" from "sent on the pre-branch instance" —
        // the failure mode `rewindToMessage`'s `sendMessageRef` exists to prevent.
        const sendMessage = React.useCallback(
          (payload: any) => {
            const sends = mockState.sendsBySession.get(id);
            if (sends) {
              sends.push(payload);
            } else {
              mockState.sendsBySession.set(id, [payload]);
            }
            return mockState.sendMessage({ sessionId: id, ...payload });
          },
          [id],
        );

        return {
          messages,
          sendMessage,
          stop: mockState.stop,
          status: mockState.status,
          error: undefined,
          setMessages,
          addToolApprovalResponse: mockState.addToolApprovalResponse,
        };
      },
    ),
  };
});

vi.mock("ai", async () => {
  // The auto-resume decision runs the SDK's real step predicates.
  const actual = await vi.importActual<typeof import("ai")>("ai");
  return {
    DefaultChatTransport: class MockTransport {
      constructor(options: unknown) {
        mockState.lastTransportOptions = options;
      }
    },
    generateId: vi.fn(() => `chat-session-${mockState.nextSessionNumber++}`),
    lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
    lastAssistantMessageIsCompleteWithToolCalls:
      actual.lastAssistantMessageIsCompleteWithToolCalls,
    isToolUIPart: actual.isToolUIPart,
    getToolName: actual.getToolName,
    convertToModelMessages: vi.fn(async () => []),
  };
});

describe("useChatSession fork preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    // The blob/detail caches are module-level; clear between tests that reuse
    // URLs like "https://storage.test/restored.json" with different responses.
    invalidateChatHistoryPrefetch();
    // `clearAllMocks` clears calls but NOT implementations, so a
    // `mockImplementation` set inside one test would otherwise still be
    // installed for every test after it. Reset the send spy explicitly.
    mockState.sendMessage.mockReset();
    mockState.sessionMessages.clear();
    mockState.sessionListeners.clear();
    mockState.sendsBySession.clear();
    mockState.nextSessionNumber = 1;
    mockState.lastTransportOptions = null;
    mockState.onFinish = null;
    mockState.sendAutomaticallyWhen = null;
    mockState.status = "ready";
  });

  describe("new turn admission", () => {
    const options = {
      selectedServers: [],
      hostedContext: { projectId: "project-1", selectedServerIds: [] },
    };

    it.each(["manual", "event"])(
      "refuses a competing turn while the %s send is in flight before React reports busy",
      async (first) => {
        let finish!: () => void;
        mockState.sendMessage.mockReturnValueOnce(new Promise<void>((resolve) => {
          finish = resolve;
        }));
        const { result, rerender } = renderHook(() => useChatSession(options));
        await act(async () => {
          expect(await result.current.sendMessage({ text: first })).toBe(true);
          expect(await result.current.sendMessage({
            text: first === "manual" ? "event" : "manual",
            isCurrent: () => true,
          })).toBe(false);
        });
        expect(mockState.status).toBe("ready");
        expect(mockState.sendMessage).toHaveBeenCalledTimes(1);
        rerender();
        expect(result.current.readAppMessageReplyState()).toBe("busy");
        await act(async () => finish());
        expect(result.current.readAppMessageReplyState()).toBe("ready");
        await act(async () => {
          expect(await result.current.sendMessage({ text: "next turn" })).toBe(true);
        });
        expect(mockState.sendMessage).toHaveBeenCalledTimes(2);
      },
    );

    it("rechecks busy state after server preparation and preserves unsent history", async () => {
      let finish!: (rows: Array<{ serverId: string }>) => void;
      const ensureServerIds = vi.fn(() => new Promise<Array<{ serverId: string }>>((resolve) => {
        finish = resolve;
      }));
      const { result, rerender } = renderHook(() => useChatSession({
        ...options,
        selectedServers: ["server-1"],
        hostedContext: { ...options.hostedContext, ensureServerIds },
      }));
      let pending!: Promise<boolean>;
      act(() => {
        pending = result.current.sendMessage({
          text: "event",
          isCurrent: () => true,
          prependMessages: [{ id: "pending", role: "user", parts: [{ type: "text", text: "context" }] }],
        });
      });
      expect(ensureServerIds).toHaveBeenCalledOnce();
      mockState.status = "streaming";
      rerender();
      await act(async () => {
        finish([{ serverId: "persisted-server" }]);
        expect(await pending).toBe(false);
      });
      expect(mockState.sendMessage).not.toHaveBeenCalled();
      expect(result.current.messages).toEqual([]);
    });

    it("releases admission after the transport rejects", async () => {
      let reject!: (error: Error) => void;
      mockState.sendMessage.mockReturnValueOnce(new Promise<void>((_resolve, rejectSend) => {
        reject = rejectSend;
      }));
      const { result } = renderHook(() => useChatSession(options));
      await act(async () => {
        expect(await result.current.sendMessage({ text: "first" })).toBe(true);
        reject(new Error("transport stopped"));
      });
      await act(async () => {
        expect(await result.current.sendMessage({ text: "retry" })).toBe(true);
      });
      expect(mockState.sendMessage).toHaveBeenCalledTimes(2);
    });

    it("lets a chat's pending approval continue after visiting another chat", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })));
      const { result } = renderHook(() => useChatSession(options));
      await act(async () => {
        expect(await result.current.sendMessage({ text: "stage a write" })).toBe(true);
      });
      const staged = result.current.chatSessionId;
      for (const chatSessionId of ["other-chat", staged]) {
        act(() => {
          void result.current.loadChatSession({ chatSessionId, messagesBlobUrl: null, version: 1 });
        });
        await waitFor(() => expect(result.current.chatSessionId).toBe(chatSessionId));
      }
      expect(() => mockState.lastTransportOptions.body()).not.toThrow();
      act(() => result.current.stop());
      expect(() => mockState.lastTransportOptions.body()).toThrow("settings changed");
    });

    it("refuses a pending approval after the chat switches to another client", async () => {
      const { result, rerender } = renderHook(
        ({ hostId }: { hostId: string }) => useChatSession({
          ...options,
          hostedContext: { ...options.hostedContext, executionTarget: { kind: "host" as const, hostId } },
        }),
        { initialProps: { hostId: "codex-host" } },
      );
      await act(async () => {
        expect(await result.current.sendMessage({ text: "stage a write" })).toBe(true);
      });
      const staged = result.current.chatSessionId;
      rerender({ hostId: "opencode-host" });
      expect(result.current.chatSessionId).toBe(staged);
      expect(() => mockState.lastTransportOptions.body()).toThrow(ContinuationChangedError);
    });

    it("refuses a reopened chat's pending approval when it comes back on another client", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })));
      const { result, rerender } = renderHook(
        ({ hostId }: { hostId: string }) => useChatSession({
          ...options,
          hostedContext: { ...options.hostedContext, executionTarget: { kind: "host" as const, hostId } },
        }),
        { initialProps: { hostId: "codex-host" } },
      );
      await act(async () => {
        expect(await result.current.sendMessage({ text: "stage a write" })).toBe(true);
      });
      const staged = result.current.chatSessionId;
      act(() => {
        void result.current.loadChatSession({ chatSessionId: "other-chat", messagesBlobUrl: null, version: 1 });
      });
      await waitFor(() => expect(result.current.chatSessionId).toBe("other-chat"));
      rerender({ hostId: "opencode-host" });
      act(() => {
        void result.current.loadChatSession({ chatSessionId: staged, messagesBlobUrl: null, version: 1 });
      });
      await waitFor(() => expect(result.current.chatSessionId).toBe(staged));
      expect(() => mockState.lastTransportOptions.body()).toThrow(ContinuationChangedError);
    });
  });

  describe("bounded auto-resume", () => {
    /** The prompt, then a step whose browser-fulfilled call has settled. */
    const settledClientToolTurn = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "go" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "tool-ui_snapshot_app",
            toolCallId: "call-1",
            state: "output-available",
            input: {},
            output: { ok: true },
          },
        ],
      },
    ] as any[];

    function renderSession() {
      return renderHook(() =>
        useChatSession({
          selectedServers: [],
          hostedContext: { projectId: "project-1", selectedServerIds: [] },
        }),
      );
    }

    it("resumes a settled browser-fulfilled step after a normal finish", () => {
      const { result } = renderSession();
      act(() => {
        mockState.onFinish?.({
          isAbort: false,
          message: settledClientToolTurn[1],
          finishReason: "tool-calls",
        });
      });

      expect(
        mockState.sendAutomaticallyWhen?.({ messages: settledClientToolTurn }),
      ).toBe(true);
      expect(result.current.autoResumeNotice).toBeNull();
      act(() => result.current.setMessages(settledClientToolTurn));
      expect(result.current.readAppMessageReplyState()).toBe("busy");
    });

    it("holds queued messages until a browser tool or approval settles", () => {
      const { result } = renderSession();
      const [prompt, assistant] = settledClientToolTurn;
      const [, tool] = assistant.parts;
      act(() => {
        mockState.onFinish?.({
          isAbort: false,
          message: assistant,
          finishReason: "tool-calls",
        });
      });
      for (const state of ["approval-requested", "input-available"]) {
        act(() => {
          result.current.setMessages([
            prompt,
            {
              ...assistant,
              parts: [{ type: "step-start" }, { ...tool, state }],
            },
          ]);
        });
        expect(result.current.readAppMessageReplyState()).toBe("busy");
      }
      const final = {
        ...assistant,
        parts: [{ type: "text" as const, text: "Done" }],
      };
      act(() => {
        result.current.setMessages([prompt, final]);
        mockState.onFinish?.({
          isAbort: false,
          message: final,
          finishReason: "stop",
        });
      });
      expect(result.current.readAppMessageReplyState()).toBe("ready");
    });

    it.each(["isAbort", "isError", "isDisconnect"] as const)(
      "marks a ready turn with %s as interrupted without consuming its history outcome",
      (reason) => {
        const { result } = renderSession();
        const message = settledClientToolTurn[1];
        act(() => {
          mockState.onFinish?.({
            isAbort: false,
            isError: false,
            isDisconnect: false,
            [reason]: true,
            message,
          });
        });
        expect(result.current.readAppMessageReplyState()).toBe("interrupted");
        expect(result.current.consumeTurnAborted()).toBe(reason === "isAbort");
      },
    );

    it("holds back after a cut-off reply and says so", async () => {
      const { result } = renderSession();
      act(() => result.current.setMessages(settledClientToolTurn));
      act(() => {
        mockState.onFinish?.({
          isAbort: false,
          message: settledClientToolTurn[1],
          finishReason: "length",
        });
      });

      let resumed: boolean | undefined;
      act(() => {
        resumed = mockState.sendAutomaticallyWhen?.({
          messages: settledClientToolTurn,
        });
      });
      expect(resumed).toBe(false);
      // The decision recorded the notice; the next render shows it.
      act(() => result.current.setMessages([...settledClientToolTurn]));
      await waitFor(() => {
        expect(result.current.autoResumeNotice).toBe(
          "The reply was cut off. Send a message to continue.",
        );
      });
    });
  });

  it("timestamps a completed assistant without dropping its metadata", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const assistant = {
      id: "assistant-complete",
      role: "assistant",
      parts: [{ type: "text", text: "done" }],
      metadata: { totalTokens: 12 },
    } as any;

    act(() => result.current.setMessages([assistant]));
    act(() => {
      mockState.onFinish?.({ isAbort: false, message: assistant });
    });

    await waitFor(() => {
      expect(result.current.messages[0]?.metadata).toMatchObject({
        totalTokens: 12,
        timestampMs: expect.any(Number),
      });
    });
  });

  it("preserves trimmed messages across a fork and updates the hosted transport body", async () => {
    const selectedServers: string[] = [];
    const hostedSelectedServerIds: string[] = [];
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers,
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: hostedSelectedServerIds,
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    const firstMessage = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
    } as any;
    const secondMessage = {
      id: "assistant-1",
      role: "assistant",
      parts: [{ type: "text", text: "world" }],
    } as any;

    act(() => {
      result.current.setMessages([firstMessage, secondMessage]);
    });

    expect(result.current.chatSessionId).toBe(initialChatSessionId);
    expect(result.current.messages).toEqual([firstMessage, secondMessage]);

    act(() => {
      result.current.setMessages([firstMessage]);
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).not.toBe(initialChatSessionId);
    });
    const forkedChatSessionId = result.current.chatSessionId;
    expect(result.current.messages).toEqual([firstMessage]);
    expect(mockState.lastTransportOptions.body()).toMatchObject({
      projectId: "project-1",
      chatSessionId: forkedChatSessionId,
      selectedServerIds: [],
      accessScope: "chat_v2",
    });
  });

  it("does not fork when only transient messages are removed", async () => {
    const selectedServers: string[] = [];
    const hostedSelectedServerIds: string[] = [];
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers,
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: hostedSelectedServerIds,
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    const persistentMessage = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
    } as any;
    const transientMessage = {
      id: "widget-state-call-1",
      role: "assistant",
      parts: [{ type: "text", text: "internal state" }],
    } as any;

    act(() => {
      result.current.setMessages([persistentMessage, transientMessage]);
    });

    act(() => {
      result.current.setMessages([persistentMessage]);
    });

    expect(result.current.chatSessionId).toBe(initialChatSessionId);
    expect(result.current.messages).toEqual([persistentMessage]);
  });

  it("keeps resetChat as an intentional clear after changing session IDs", async () => {
    const selectedServers: string[] = [];
    const hostedSelectedServerIds: string[] = [];
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers,
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: hostedSelectedServerIds,
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    const message = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
    } as any;

    act(() => {
      result.current.setMessages([message]);
    });

    expect(result.current.messages).toEqual([message]);

    act(() => {
      result.current.resetChat();
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).not.toBe(initialChatSessionId);
    });
    expect(result.current.messages).toEqual([]);
  });

  it("starts a fresh session with seeded messages for handoff flows", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    act(() => {
      result.current.setMessages([
        {
          id: "old-user",
          role: "user",
          parts: [{ type: "text", text: "old" }],
        } as any,
      ]);
    });

    act(() => {
      result.current.startChatWithMessages([
        {
          id: "seed-user",
          role: "user",
          parts: [{ type: "text", text: "seeded prompt" }],
        } as any,
        {
          id: "seed-assistant",
          role: "assistant",
          parts: [
            { type: "text", text: "seeded reply" },
            { type: "dynamic-tool", toolName: "write", toolCallId: "old-action", state: "approval-responded",
              input: {}, approval: { id: "source-only", approved: true } },
          ],
        } as any,
      ]);
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).not.toBe(initialChatSessionId);
    });

    expect(result.current.messages).toEqual([
      {
        id: "seed-user",
        role: "user",
        parts: [{ type: "text", text: "seeded prompt" }],
      },
      {
        id: "seed-assistant",
        role: "assistant",
        parts: [{ type: "text", text: "seeded reply" }],
      },
    ]);
  });

  it("hydrates restored history into the new session store when loading a chat", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            { id: "restored-user", role: "user", content: "restored question" },
            {
              id: "restored-assistant",
              role: "assistant",
              content: "restored answer",
            },
          ]),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );

    act(() => {
      result.current.setMessages([
        {
          id: "current-user",
          role: "user",
          parts: [{ type: "text", text: "current thread" }],
        } as any,
      ]);
    });

    act(() => {
      void result.current.loadChatSession({
        chatSessionId: "restored-session",
        messagesBlobUrl: "https://storage.test/restored.json",
        resumeConfig: {
          systemPrompt: "Restored prompt",
        },
        version: 7,
      });
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("restored-session");
    });

    expect(result.current.messages).toEqual([
      {
        id: "restored-user",
        role: "user",
        parts: [{ type: "text", text: "restored question" }],
      },
      {
        id: "restored-assistant",
        role: "assistant",
        parts: [{ type: "text", text: "restored answer" }],
      },
    ]);
    expect(result.current.resumedVersion).toBe(7);
    expect(result.current.systemPrompt).toBe("Restored prompt");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://storage.test/restored.json",
    );
  });

  it("preserves a restored thread when selected servers change afterward", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              id: "restored-user",
              role: "user",
              content: "restored question",
            },
          ]),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result, rerender } = renderHook(
      ({ selectedServers }: { selectedServers: string[] }) =>
        useChatSession({
          selectedServers,
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: [],
          },
        }),
      {
        initialProps: {
          selectedServers: ["server-1"],
        },
      },
    );

    act(() => {
      void result.current.loadChatSession({
        chatSessionId: "restored-session",
        messagesBlobUrl: "https://storage.test/restored.json",
        version: 7,
      });
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("restored-session");
    });

    rerender({
      selectedServers: ["server-2"],
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("restored-session");
    });

    expect(result.current.messages).toEqual([
      {
        id: "restored-user",
        role: "user",
        parts: [{ type: "text", text: "restored question" }],
      },
    ]);
    expect(result.current.resumedVersion).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("preserves a fresh thread and leaves in-flight responses alone when selected servers change", async () => {
    const onReset = vi.fn();
    const { result, rerender } = renderHook(
      ({ selectedServers }: { selectedServers: string[] }) =>
        useChatSession({
          selectedServers,
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: [],
          },
          onReset,
        }),
      {
        initialProps: {
          selectedServers: ["server-1"],
        },
      },
    );
    const initialChatSessionId = result.current.chatSessionId;
    const message = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "keep this thread" }],
    } as any;

    act(() => {
      result.current.setMessages([message]);
    });

    mockState.status = "streaming";
    rerender({
      selectedServers: ["server-2"],
    });

    await waitFor(() => {
      expect(onReset).toHaveBeenCalledWith("servers-changed");
    });

    expect(mockState.stop).not.toHaveBeenCalled();
    expect(result.current.chatSessionId).toBe(initialChatSessionId);
    expect(result.current.messages).toEqual([message]);
  });

  it.each(["branch", "source"] as const)("retains restored trace tool data across a conflict but clears it on %s", async (nextSession) => {
    // Transcript with one tool call so the trace timeline can resolve its
    // input/output. The same shape we read from a real session blob via
    // transcriptToUIMessages → dynamic-tool part.
    const fetchMock = vi.fn(async (url) =>
      String(url).includes("spans.json")
        ? new Response(
            JSON.stringify([
              {
                id: "turn-1-step-0",
                name: "Step 1",
                category: "step",
                startMs: 0,
                endMs: 1000,
                promptIndex: 0,
                stepIndex: 0,
                status: "ok",
              },
            ]),
          )
        : String(url).includes("requests.json")
        ? new Response(
            JSON.stringify([
              {
                turnId: "turn-1",
                promptIndex: 0,
                stepIndex: 0,
                payload: {
                  system: "historical",
                  tools: {},
                  messages: [{ role: "user", content: "original request" }],
                },
              },
            ]),
          )
        : new Response(
            JSON.stringify([
              { role: "user", content: "show me barca" },
              {
                role: "assistant",
                content: [
                  {
                    type: "tool-call",
                    toolCallId: "call-1",
                    toolName: "show-squad",
                    input: { team: "Barcelona" },
                  },
                ],
              },
              {
                role: "tool",
                content: [
                  {
                    type: "tool-result",
                    toolCallId: "call-1",
                    toolName: "show-squad",
                    output: { type: "json", value: { players: [] } },
                    result: { players: [] },
                  },
                ],
              },
            ]),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
    );
    vi.stubGlobal("fetch", fetchMock);

    // Override the module-level stub so traceTranscriptFromUi reflects the
    // loaded messages. The default mock returns [], which would mask the fix
    // because pickTranscriptForLiveTracePreview would have nothing to pick.
    const { convertToModelMessages } = await import("ai");
    vi.mocked(convertToModelMessages).mockImplementation(
      async (messages) =>
        // Pass-through: the rehydrated UIMessages already carry tool-call /
        // tool-result parts in the shape extractToolData expects.
        (messages ?? []) as any,
    );

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );

    act(() => {
      void result.current.loadChatSession({
        chatSessionId: "restored-with-tools",
        messagesBlobUrl: "https://storage.test/restored-with-tools.json",
        version: 1,
        turnTraces: [
          {
            spansBlobUrl: "https://storage.test/spans.json",
            requestPayloadsBlobUrl: "https://storage.test/requests.json",
            turnId: "turn-1",
            promptIndex: 0,
            startedAt: 1000,
            endedAt: 2000,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("restored-with-tools");
      expect(result.current.messages.length).toBeGreaterThan(0);
    });
    expect(result.current.messages[0]?.metadata).toMatchObject({
      timestampMs: 1000,
    });
    expect(
      result.current.messages.find((message) => message.role === "assistant")
        ?.metadata,
    ).toMatchObject({ timestampMs: 2000 });

    expect(result.current.requestPayloadHistory[0]?.turnId).toBe("turn-1");
    expect(result.current.requestPayloadHistory[0]?.payload.system).toBe(
      "historical",
    );

    // Trace envelope picks up the rehydrated UI transcript, so timeline lookups
    // by toolCallId hit the tool-call/tool-result parts instead of an empty
    // messages array.
    await waitFor(() => {
      const envelopeMessages = result.current.liveTraceEnvelope?.messages ?? [];
      expect(envelopeMessages.length).toBeGreaterThan(0);
      const assistant = envelopeMessages.find(
        (m: any) => m.role === "assistant",
      );
      const parts = Array.isArray(assistant?.parts) ? assistant.parts : [];
      expect(
        parts.some(
          (p: any) =>
            (p.type === "dynamic-tool" || p.type === "tool-call") &&
            p.toolCallId === "call-1",
        ),
      ).toBe(true);
    });

    const traceSpans = result.current.liveTraceEnvelope?.spans;
    const requestPayloads = result.current.requestPayloadHistory;
    expect(traceSpans?.length).toBeGreaterThan(0);

    await result.current.detachToLocalFork(result.current.messages, {
      preserveAppSession: true,
    });
    expect(result.current.chatSessionId).not.toBe("restored-with-tools");
    expect(result.current.appSessionScopeId).toBe("restored-with-tools");
    expect(result.current.liveTraceEnvelope?.spans).toEqual(traceSpans);
    expect(result.current.requestPayloadHistory).toEqual(requestPayloads);

    if (nextSession === "branch") {
      await result.current.detachToLocalFork(result.current.messages);
    } else {
      await result.current.loadChatSession({
        chatSessionId: "restored-with-tools",
        messagesBlobUrl: "https://storage.test/restored-with-tools.json",
        version: 1,
      });
    }
    expect(result.current.appSessionScopeId).toBe(result.current.chatSessionId);
    expect(result.current.liveTraceEnvelope).toBeNull();
  });

  it("reopens names-only turns without borrowing requests from a neighboring turn", async () => {
    const payload = { system: "original", tools: {}, messages: [] };
    const request = { turnId: "one", promptIndex: 0, stepIndex: 0, payload };
    const fetchMock = vi.fn(async () => Response.json([
      request, { ...request, turnId: "two", promptIndex: 1 },
    ]));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() =>
      useChatSession({ selectedServers: [], claudeRawScope: "viewer" }),
    );
    act(() => {
      void result.current.loadChatSession({
        chatSessionId: "mixed",
        messagesBlobUrl: null,
        version: 2,
        turnTraces: [
          { turnId: "one", promptIndex: 0, startedAt: 1, endedAt: 2,
            requestPayloadsBlobUrl: "https://storage.test/one.json" },
          { turnId: "two", promptIndex: 1, startedAt: 3, endedAt: 4 },
        ],
      });
    });
    await waitFor(() => expect(result.current.claudeRaw?.turns).toEqual([
      { turnId: "one" }, { turnId: "two" },
    ]));
    expect(result.current.claudeRaw?.entries).toEqual([request]);
    expect(result.current.claudeRaw?.generatedPreview).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("carries each reopened turn's event onto the trace envelope", async () => {
    // A trigger's thread as `/direct-chat/detail` returns it: three turns, the
    // second of them started by an event.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify([
            { role: "user", content: "first" },
            { role: "assistant", content: "one" },
            { role: "user", content: "event message" },
            { role: "assistant", content: "two" },
            { role: "user", content: "third" },
            { role: "assistant", content: "three" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    const event = {
      name: "comment.created",
      eventId: "evt_1",
      receivedAt: 1_500,
      delivery: "poll" as const,
      origin: "server" as const,
      subscriptionId: "esub_1",
      triggerId: "trg_1",
    };
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      }),
    );

    act(() => {
      void result.current.loadChatSession({
        chatSessionId: "event-trigger-trg_1",
        messagesBlobUrl: "https://storage.test/thread.json",
        version: 3,
        turnTraces: [
          { turnId: "t0", promptIndex: 0, startedAt: 1_000, endedAt: 1_100 },
          {
            turnId: "t1",
            promptIndex: 1,
            startedAt: 2_000,
            endedAt: 2_100,
            eventAtTurn: event,
          },
          { turnId: "t2", promptIndex: 2, startedAt: 3_000, endedAt: 3_100 },
        ],
      });
    });

    await waitFor(() => {
      expect(result.current.liveTraceEnvelope?.turnEvents).toEqual([
        { promptIndex: 1, turnStartedAtMs: 2_000, event },
      ]);
    });
  });

  it("restores empty sessions even when the transcript blob URL is missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );

    act(() => {
      result.current.setMessages([
        {
          id: "current-user",
          role: "user",
          parts: [{ type: "text", text: "current thread" }],
        } as any,
      ]);
    });

    act(() => {
      void result.current.loadChatSession({
        chatSessionId: "restored-empty-session",
        messagesBlobUrl: null,
        resumeConfig: {
          systemPrompt: "Restored prompt",
        },
        version: 3,
      });
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("restored-empty-session");
    });

    expect(result.current.messages).toEqual([]);
    expect(result.current.resumedVersion).toBe(3);
    expect(result.current.systemPrompt).toBe("Restored prompt");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to copy a fenced origin before detaching or sending", async () => {
    mockState.stoppedOwnerCheck = true;
    const { result } = renderHook(() => useChatSession({
      selectedServers: [], hostedContext: { projectId: "project-1", selectedServerIds: [] },
      harnessModelTarget: { harnessId: "claude-code" },
    }), {wrapper: ({children}) => <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>});
    const transcript: UIMessage[] = [{ id: "action", role: "assistant", parts: [
      { type: "dynamic-tool", toolName: "write", toolCallId: "call", state: "approval-responded",
        input: {}, approval: { id: "allowed", approved: true } },
    ] }];
    act(() => result.current.setMessages(transcript));
    const source = result.current.chatSessionId;
    const onBeforeBranch = vi.fn();
    expect(await result.current.branchFromThread({ text: "continue", onBeforeBranch })).toBeNull();
    expect(await result.current.detachToLocalFork(transcript)).toBeNull();
    expect(result.current.chatSessionId).toBe(source);
    expect(result.current.messages).toEqual(transcript);
    expect(onBeforeBranch).not.toHaveBeenCalled();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });

  it.each([true, false])("waits for the new branch owner before sending (blocked %s)", async (blocked) => {
    mockState.stoppedOwnerCheck = false;
    const { result } = renderHook(() => useChatSession({
      selectedServers: [], hostedContext: { projectId: "project-1", selectedServerIds: [] },
      harnessModelTarget: { harnessId: "claude-code" },
    }), {wrapper: ({children}) => <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>});
    act(() => result.current.setMessages([{id: "branch-origin", role: "user", parts: [{type: "text", text: "original"}]}]));
    const original = result.current.chatSessionId;
    let resolveOwner!: (value: boolean) => void;
    mockState.readBranchOwner.mockReturnValueOnce(new Promise<boolean>(resolve => { resolveOwner = resolve; }));
    const branch = result.current.rewindToMessage({
      messageId: "branch-origin", text: "edited",
      onBeforeBranch: () => { mockState.stoppedOwnerCheck = undefined; },
    });
    await waitFor(() => expect(result.current.chatSessionId).not.toBe(original));
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(mockState.readBranchOwner).toHaveBeenCalled());
    resolveOwner(blocked);
    expect(Boolean(await branch)).toBe(!blocked);
    expect(mockState.sendMessage).toHaveBeenCalledTimes(blocked ? 0 : 1);
  });

  it("branches to a new session and only sends once the new id is live", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    const firstUser = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "first" }],
    } as any;
    const firstAssistant = {
      id: "assistant-1",
      role: "assistant",
      parts: [{ type: "text", text: "reply" }],
    } as any;
    const secondUser = {
      id: "user-2",
      role: "user",
      parts: [{ type: "text", text: "second" }],
    } as any;

    act(() => {
      result.current.setMessages([firstUser, firstAssistant, secondUser]);
    });

    // The race being guarded: the transport `body()` closes over the render's
    // chatSessionId, so a send issued before hydration lands would write the
    // branch's first turn to the ORIGINAL session row.
    let bodyAtSend: Record<string, unknown> | undefined;
    mockState.sendMessage.mockImplementation(() => {
      bodyAtSend = mockState.lastTransportOptions.body();
    });

    // Not wrapped in `act(async () => ...)`: the promise `rewindToMessage`
    // returns only resolves once a `useLayoutEffect` fires after React commits
    // the new `chatSessionId`. An enclosing async `act()` callback defers that
    // very flush until its own promise settles, which is what we're awaiting —
    // a deadlock. Awaiting the hook method directly (as the codebase's
    // `loadChatSession` tests already do for the same hydration machinery)
    // lets React's normal act-environment scheduling flush in between.
    const outcome = await result.current.rewindToMessage({
      messageId: "user-2",
      text: "second, rephrased",
    });

    expect(outcome).toEqual({ previousChatSessionId: initialChatSessionId });
    expect(result.current.chatSessionId).not.toBe(initialChatSessionId);
    const branchChatSessionId = result.current.chatSessionId;
    // Prefix only: the target message and everything after it are dropped.
    expect(result.current.messages).toEqual([firstUser, firstAssistant]);

    await waitFor(() => {
      expect(mockState.sendMessage).toHaveBeenCalled();
    });
    expect(bodyAtSend).toMatchObject({
      chatSessionId: branchChatSessionId,
      rewind: {
        parentChatSessionId: initialChatSessionId,
        rewoundFromMessageId: "user-2",
        reason: "message_edit",
      },
    });

    // THE assertion for the second half of the race. `bodyAtSend` above
    // reads the transport, which is a stable proxy over a ref — it says the
    // branch id, whether or not the send ran on the branch's own `Chat`. This
    // says WHICH instance's `sendMessage` was invoked. A `rewindToMessage` that
    // closes over the pre-await `sendMessage` sends on the pre-branch instance,
    // whose message state is the full untruncated transcript, so the POST would
    // carry the branch id with the original history and the response would
    // stream into a store nothing renders.
    expect(mockState.sendsBySession.get(branchChatSessionId)).toEqual([
      {
        text: "second, rephrased",
        metadata: { timestampMs: expect.any(Number) },
      },
    ]);
    expect(mockState.sendsBySession.has(initialChatSessionId)).toBe(false);
    expect(mockState.sendMessage).toHaveBeenCalledWith({
      sessionId: branchChatSessionId,
      text: "second, rephrased",
      metadata: { timestampMs: expect.any(Number) },
    });

    // The feature's central claim: the original session's transcript is intact.
    // Branching means the original row is never rewritten, so the discarded
    // messages survive in the backend rather than being overwritten by the
    // truncated prefix.
    expect(mockState.sessionMessages.get(initialChatSessionId)).toEqual([
      firstUser,
      firstAssistant,
      secondUser,
    ]);
  });

  it("branches a multi-model column with its whole transcript and leaves the column intact", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      }),
    );
    const columnChatSessionId = result.current.chatSessionId;
    const transcript = [
      { id: "user-1", role: "user", parts: [{ type: "text", text: "compare" }] },
      { id: "assistant-1", role: "assistant", parts: [{ type: "text", text: "answer" }] },
    ] as UIMessage[];
    act(() => {
      result.current.setMessages(transcript);
    });
    let bodyAtSend: Record<string, unknown> | undefined;
    mockState.sendMessage.mockImplementation(() => {
      bodyAtSend = mockState.lastTransportOptions.body();
    });

    const outcome = await result.current.branchFromThread({ text: "follow up" });

    expect(outcome).toEqual({ previousChatSessionId: columnChatSessionId });
    const branchChatSessionId = result.current.chatSessionId;
    expect(branchChatSessionId).not.toBe(columnChatSessionId);
    // The branch carries the whole column, not a prefix.
    expect(result.current.messages).toEqual(transcript);
    await waitFor(() => {
      expect(mockState.sendMessage).toHaveBeenCalled();
    });
    expect(bodyAtSend).toMatchObject({
      chatSessionId: branchChatSessionId,
      rewind: {
        parentChatSessionId: columnChatSessionId,
        rewoundFromMessageId: "assistant-1",
        reason: "multi_model_column",
      },
    });
    expect(mockState.sendsBySession.has(columnChatSessionId)).toBe(false);
  });

  it("keeps a restored column's Apps data in its branch", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      }),
    );
    const transcript = [
      { id: "user-1", role: "user", parts: [{ type: "text", text: "compare" }] },
      { id: "assistant-1", role: "assistant", parts: [{ type: "text", text: "answer" }] },
    ] as UIMessage[];
    const overrides = {
      "call-1": { rawOutput: { ok: true } },
    } as unknown as Parameters<
      typeof result.current.startChatWithMessages
    >[1] extends infer O
      ? O extends { toolRenderOverrides?: infer T }
        ? NonNullable<T>
        : never
      : never;
    const initialChatSessionId = result.current.chatSessionId;
    act(() => {
      void result.current.startChatWithMessages(transcript, {
        toolRenderOverrides: overrides,
      });
    });
    await waitFor(() => {
      expect(result.current.chatSessionId).not.toBe(initialChatSessionId);
    });
    expect(result.current.restoredToolRenderOverrides).toEqual(overrides);
    const columnChatSessionId = result.current.chatSessionId;

    const outcome = await result.current.branchFromThread({ text: "follow up" });

    expect(outcome).toEqual({ previousChatSessionId: columnChatSessionId });
    expect(result.current.chatSessionId).not.toBe(columnChatSessionId);
    expect(result.current.restoredToolRenderOverrides).toEqual(overrides);
  });

  it("copies attached prompt messages into a column branch after the transcript", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      }),
    );
    const transcript = [
      { id: "user-1", role: "user", parts: [{ type: "text", text: "compare" }] },
      { id: "assistant-1", role: "assistant", parts: [{ type: "text", text: "answer" }] },
    ] as UIMessage[];
    const attached = [
      { id: "prompt-1", role: "user", parts: [{ type: "text", text: "a prompt" }] },
    ] as UIMessage[];
    act(() => {
      result.current.setMessages(transcript);
    });
    let bodyAtSend: Record<string, unknown> | undefined;
    mockState.sendMessage.mockImplementation(() => {
      bodyAtSend = mockState.lastTransportOptions.body();
    });

    await result.current.branchFromThread({
      text: "follow up",
      prependMessages: attached,
    });

    expect(result.current.messages).toEqual([...transcript, ...attached]);
    await waitFor(() => expect(mockState.sendMessage).toHaveBeenCalled());
    // The lineage still names the last message the column had.
    expect(bodyAtSend).toMatchObject({
      rewind: { rewoundFromMessageId: "assistant-1" },
    });
  });

  it("refuses a previous thread's late cursor and sends only the current version", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      }),
    );
    const previousSessionId = result.current.chatSessionId;
    const previousSync = result.current.syncResumedVersion;
    act(() => previousSync(2));
    act(() => result.current.resetChat());
    expect(result.current.chatSessionId).not.toBe(previousSessionId);
    act(() => previousSync(2));
    expect(result.current.resumedVersion).toBeNull();
    expect(mockState.lastTransportOptions.body()).not.toHaveProperty(
      "expectedVersion",
    );
    // Even a current callback must refuse an explicitly foreign response.
    act(() => result.current.syncResumedVersion(2, previousSessionId));
    expect(result.current.resumedVersion).toBeNull();
    act(() =>
      result.current.syncResumedVersion(1, result.current.chatSessionId),
    );
    expect(result.current.resumedVersion).toBe(1);
    expect(mockState.lastTransportOptions.body()).toMatchObject({
      chatSessionId: result.current.chatSessionId,
      expectedVersion: 1,
    });
    // A delayed pre-save read cannot downgrade a receipt from this same chat.
    act(() =>
      result.current.syncResumedVersion(0, result.current.chatSessionId),
    );
    expect(result.current.resumedVersion).toBe(1);
    expect(mockState.lastTransportOptions.body().expectedVersion).toBe(1);
  });

  it("clears resumedVersion so the branch's first ingest carries no expectedVersion", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );

    const user = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
    } as any;

    act(() => {
      result.current.setMessages([user]);
      result.current.syncResumedVersion(7);
    });
    expect(result.current.resumedVersion).toBe(7);

    // Not wrapped in `act(async () => ...)` — see the comment in the previous
    // test: this call resolves via a `useLayoutEffect` after a commit, and an
    // enclosing async `act()` callback would defer that flush until its own
    // promise settles, deadlocking against the very thing it's awaiting.
    await result.current.rewindToMessage({
      messageId: "user-1",
      text: "hello again",
    });

    expect(result.current.resumedVersion).toBeNull();
  });

  it("refuses to rewind while a turn is in flight", async () => {
    const { result, rerender } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    act(() => {
      result.current.setMessages([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        } as any,
      ]);
    });

    // statusRef is assigned during render, so the new status needs a re-render
    // before the guard can observe it.
    mockState.status = "streaming";
    rerender();

    let outcome: { previousChatSessionId: string } | null = null;
    await act(async () => {
      outcome = await result.current.rewindToMessage({
        messageId: "user-1",
        text: "should not send",
      });
    });

    expect(outcome).toBeNull();
    expect(result.current.chatSessionId).toBe(initialChatSessionId);
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });

  it("allows a rewind after a failed turn", async () => {
    const { result, rerender } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    act(() => {
      result.current.setMessages([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        } as any,
      ]);
    });

    // statusRef is assigned during render, so the new status needs a re-render
    // before the guard can observe it.
    mockState.status = "error";
    rerender();

    // Deliberately NOT refused: rewinding is the natural way to recover from
    // a failed turn, and the prefix excludes the broken tail by construction.
    // Not wrapped in `act(async () => ...)` — see the earlier comment: this
    // call resolves via a `useLayoutEffect` after a commit, and an enclosing
    // async `act()` callback would deadlock against the flush it's waiting on.
    const outcome = await result.current.rewindToMessage({
      messageId: "user-1",
      text: "retry after failure",
    });

    expect(outcome).toEqual({ previousChatSessionId: initialChatSessionId });
    expect(result.current.chatSessionId).not.toBe(initialChatSessionId);

    await waitFor(() => {
      expect(mockState.sendMessage).toHaveBeenCalled();
    });
    // Sent on the BRANCH's own Chat instance, not the pre-branch one.
    expect(mockState.sendMessage).toHaveBeenCalledWith({
      sessionId: result.current.chatSessionId,
      text: "retry after failure",
      metadata: { timestampMs: expect.any(Number) },
    });
  });

  it("reports failure when the send's own preflight fails closed after the branch is minted", async () => {
    // `sendMessage` has an async preflight (hosted server-id resolution) that
    // returns early with its own error toast and never calls `baseSendMessage`.
    // It runs AFTER the branch has been minted, so a fire-and-forget send would
    // let `rewindToMessage` report "New branch created" while the edited turn
    // never ran — an orphan branch, with the original thread detached and the
    // user sitting on a truncated prefix. Awaiting the send makes the outcome
    // honest: `null`, so callers stay silent.
    const ensureServerIds = vi
      .fn()
      .mockRejectedValue(new Error("could not resolve servers"));
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          ensureServerIds,
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    act(() => {
      result.current.setMessages([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        } as any,
      ]);
    });

    // Not wrapped in `act(async () => ...)` — see the earlier comment: this
    // call resolves via a `useLayoutEffect` after a commit, and an enclosing
    // async `act()` callback would deadlock against the flush it awaits.
    const outcome = await result.current.rewindToMessage({
      messageId: "user-1",
      text: "edited but undeliverable",
    });

    expect(ensureServerIds).toHaveBeenCalled();
    // The preflight swallowed the send, so no turn was dispatched anywhere.
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    // The branch itself did commit — that is unavoidable, the mint happens
    // before the send. What must NOT happen is reporting it as a success the
    // caller then announces and offers a way back from.
    expect(result.current.chatSessionId).not.toBe(initialChatSessionId);
    expect(outcome).toBeNull();
  });

  it("tells a column branch its send never ran once the branch is live", async () => {
    // The reset that minted the branch cleared the composer's queued widget
    // context; the caller needs to know the send failed to put it back.
    const ensureServerIds = vi
      .fn()
      .mockRejectedValue(new Error("could not resolve servers"));
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          ensureServerIds,
        },
      }),
    );
    const columnChatSessionId = result.current.chatSessionId;
    act(() => {
      result.current.setMessages([
        { id: "user-1", role: "user", parts: [{ type: "text", text: "hello" }] },
      ] as UIMessage[]);
    });
    const onDispatchRefused = vi.fn();

    const outcome = await result.current.branchFromThread({
      text: "follow up",
      onDispatchRefused,
    });

    expect(outcome).toBeNull();
    expect(result.current.chatSessionId).not.toBe(columnChatSessionId);
    expect(onDispatchRefused).toHaveBeenCalledTimes(1);
  });

  it("holds a column branch's send when the caller's check fails at dispatch", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      }),
    );
    act(() => {
      result.current.setMessages([
        { id: "user-1", role: "user", parts: [{ type: "text", text: "hello" }] },
      ] as UIMessage[]);
    });
    const onDispatchRefused = vi.fn();

    const outcome = await result.current.branchFromThread({
      text: "follow up",
      isCurrent: () => false,
      onDispatchRefused,
    });

    expect(outcome).toBeNull();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    expect(onDispatchRefused).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when the target message is no longer in the thread", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const initialChatSessionId = result.current.chatSessionId;

    act(() => {
      result.current.setMessages([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        } as any,
      ]);
    });

    let outcome: { previousChatSessionId: string } | null = null;
    await act(async () => {
      outcome = await result.current.rewindToMessage({
        messageId: "user-does-not-exist",
        text: "should not send",
      });
    });

    expect(outcome).toBeNull();
    expect(result.current.chatSessionId).toBe(initialChatSessionId);
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });

  it("detachToLocalFork points subsequent sends at the NEW session, not the detached one", async () => {
    // The exact production failure this exists to stop: the detach path used to
    // fire-and-forget `startChatWithMessages`, and post-detach turns kept
    // writing to the OLD chatSessionId — which is how they reached the ingest
    // replay heuristic on the old row and got silently dropped.
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );
    const detachedChatSessionId = result.current.chatSessionId;

    const user = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
    } as any;
    const assistant = {
      id: "assistant-1",
      role: "assistant",
      parts: [{ type: "text", text: "reply" }],
    } as any;

    act(() => {
      result.current.setMessages([user, assistant]);
      result.current.syncResumedVersion(7);
    });

    let bodyAtSend: Record<string, unknown> | undefined;
    mockState.sendMessage.mockImplementation(() => {
      bodyAtSend = mockState.lastTransportOptions.body();
    });

    // Not wrapped in `act(async () => ...)` — resolution rides a
    // `useLayoutEffect` after commit, which an enclosing async act() would
    // defer until its own promise settles. See the rewind tests above.
    const fork = await result.current.detachToLocalFork([user, assistant]);

    expect(fork).not.toBeNull();
    expect(fork!.chatSessionId).not.toBe(detachedChatSessionId);
    expect(result.current.chatSessionId).toBe(fork!.chatSessionId);
    // The transcript rides across so the user keeps seeing their conversation.
    expect(result.current.messages).toEqual([user, assistant]);
    // The fork's hydration drops the guard, so its first ingest carries no
    // expectedVersion against a row it has never written to.
    expect(result.current.resumedVersion).toBeNull();

    await act(async () => {
      await result.current.sendMessage({ text: "after the detach" });
    });

    expect(bodyAtSend).toMatchObject({ chatSessionId: fork!.chatSessionId });
    // Says WHICH Chat instance ran the send — a stale instance would post the
    // detached session's own store. The transport body alone cannot show this.
    expect(mockState.sendsBySession.has(detachedChatSessionId)).toBe(false);
    expect(mockState.sendsBySession.get(fork!.chatSessionId)).toEqual([
      {
        text: "after the detach",
        metadata: { timestampMs: expect.any(Number) },
      },
    ]);
  });

  it("detachToLocalFork returns null and leaves the interloper's resumedVersion alone", async () => {
    // A superseded hydration resolves the same promise as a committed one, so
    // resolution is not proof. When a history-thread load wins the race the
    // live session is now that thread — clearing ITS optimistic-concurrency
    // guard would let the next send clobber whatever another tab wrote.
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            { id: "restored-user", role: "user", content: "restored question" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );

    const user = {
      id: "user-1",
      role: "user",
      parts: [{ type: "text", text: "hello" }],
    } as any;

    act(() => {
      result.current.setMessages([user]);
    });

    let fork: { chatSessionId: string } | null = null;
    const detachPromise = result.current.detachToLocalFork([user]).then((r) => {
      fork = r;
    });
    void result.current.loadChatSession({
      chatSessionId: "restored-session",
      messagesBlobUrl: "https://storage.test/detach-race.json",
      version: 7,
    });
    await detachPromise;

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("restored-session");
    });

    expect(fork).toBeNull();
    // Not null: the detach must not tear down the guard belonging to the
    // session that actually went live.
    expect(result.current.resumedVersion).toBe(7);
  });

  it("refuses to send when a concurrent session switch wins the race", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
        },
      }),
    );

    act(() => {
      result.current.setMessages([
        {
          id: "user-1",
          role: "user",
          parts: [{ type: "text", text: "hello" }],
        } as any,
      ]);
    });

    // This guards against silent cross-session contamination: a session
    // switch (here, `resetChat`) racing the branch's own commit must refuse
    // the send rather than redirect the edited message into whatever session
    // the interloper installed. `startChatWithMessages`'s hydration promise
    // resolves via `clearPendingSessionHydration` either way — normal commit
    // or superseded — so `rewindToMessage` must not treat resolution alone as
    // proof its own branch id went live.
    //
    // Both calls run synchronously, in the same tick, with no `await` in
    // between: React's automatic-batching flush (scheduled at the FIRST
    // `setChatSessionId` call, i.e. this rewind's own mint) settles on
    // whichever id was set LAST — `resetChat`'s fresh id — before either
    // promise continuation gets a turn. That fresh id is neither
    // `previousChatSessionId` nor the id `rewindToMessage` minted, which is
    // exactly the case the old "still equals the original" check missed.
    let outcome: { previousChatSessionId: string } | null = null;
    const rewindPromise = result.current
      .rewindToMessage({ messageId: "user-1", text: "edited" })
      .then((r) => {
        outcome = r;
      });
    result.current.resetChat();
    await rewindPromise;

    expect(outcome).toBeNull();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });
  it("retains App scope, in-flight registrations and aliases only for a conflict continuation", async () => {
    const registry = useAppToolsRegistry.getState();
    const onReset = vi.fn();
    const pluginWorkspace = vi.fn(() => undefined);
    const renders: string[][] = [];
    const { result } = renderHook(() => {
      const chat = useChatSession({
        selectedServers: [],
        onReset,
        pluginWorkspace,
        hostedContext: { projectId: "project-1", selectedServerIds: [] },
      });
      renders.push(chat.messages.map((message) => message.id));
      return chat;
    });
    const scope = result.current.appSessionScopeId;
    const message: UIMessage = { id: "live-app", role: "assistant", parts: [] };
    act(() => result.current.setMessages([message]));
    const instance = makeAppInstance({
      bridgeId: "conflict-live", chatSessionId: scope,
      tools: [{ name: "read_count", inputSchema: { type: "object" } }],
    });
    await registry.registerInstance(instance);
    const alias = registry.snapshotForChatBody(scope)[0].alias;
    const pendingCall = new AbortController();
    registry.registerPendingCall(instance.bridgeId, pendingCall);

    // Pause alias hashing for a second App until after the fork commits.
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let releaseHash!: () => void;
    const gate = new Promise<void>((resolve) => { releaseHash = resolve; });
    const hashSpy = vi.spyOn(crypto.subtle, "digest").mockImplementation(async (...args) => {
      await gate;
      return digest(...args);
    });
    const incoming = makeAppInstance({
      bridgeId: "conflict-incoming", chatSessionId: scope, parentToolCallId: "incoming",
      tools: [{ name: "new_tool", inputSchema: { type: "object" } }],
    });
    const registration = registry.registerInstance(incoming);
    try {
      renders.length = 0;
      const fork = await result.current.detachToLocalFork([message], { preserveAppSession: true });
      expect(fork).not.toBeNull();
      expect(result.current.chatSessionId).not.toBe(scope);
      expect(result.current.appSessionScopeId).toBe(scope);
      expect(renders.length).toBeGreaterThan(0);
      expect(renders.every((ids) => ids.includes("live-app"))).toBe(true);
      expect(onReset).toHaveBeenLastCalledWith("conflict-fork");
      expect(pluginWorkspace).toHaveBeenLastCalledWith(scope);
      releaseHash();
      await registration;
      expect(pendingCall.signal.aborted).toBe(false);
      expect(registry.resolve(alias, scope)?.instance.bridgeId).toBe(instance.bridgeId);
      expect(registry.resolve(alias, result.current.chatSessionId)).toBeNull();
      expect(registry.snapshotForChatBody(result.current.chatSessionId)).toEqual([]);
      // The transport must select the local App lifetime, while persisting to
      // the new conversation id. Apps mounted after the fork join that lifetime.
      await registry.registerInstance(makeAppInstance({
        bridgeId: "conflict-new", chatSessionId: result.current.appSessionScopeId,
        parentToolCallId: "new", tools: [{ name: "after_fork", inputSchema: { type: "object" } }],
      }));
      expect(mockState.lastTransportOptions.body()).toMatchObject({
        chatSessionId: fork!.chatSessionId,
        appTools: expect.arrayContaining([
          expect.objectContaining({ alias }),
          expect.objectContaining({ rawName: "new_tool" }),
          expect.objectContaining({ rawName: "after_fork" }),
        ]),
      });
      act(() => result.current.resetChat());
      expect(result.current.appSessionScopeId).toBe(
        result.current.chatSessionId,
      );
      expect(result.current.appSessionScopeId).not.toBe(scope);
      expect(mockState.lastTransportOptions.body().appTools).toEqual([]);
    } finally {
      releaseHash();
      await registration;
      hashSpy.mockRestore();
      for (const id of ["conflict-live", "conflict-incoming", "conflict-new"]) registry.unregisterInstance(id);
    }
    expect(pendingCall.signal.aborted).toBe(true);
    expect(registry.resolve(alias, scope)).toBeNull();
    expect(registry.snapshotForChatBody(scope)).toEqual([]);
  });

  it("isolates ordinary branches and unrelated history after a retained conflict fork", async () => {
    const { result } = renderHook(() => useChatSession({ selectedServers: [] }));
    const scope = result.current.appSessionScopeId;
    await result.current.detachToLocalFork([], { preserveAppSession: true });
    expect(result.current.appSessionScopeId).toBe(scope);
    await result.current.startChatWithMessages([]);
    expect(result.current.appSessionScopeId).toBe(result.current.chatSessionId);
    expect(result.current.appSessionScopeId).not.toBe(scope);
    const branchScope = result.current.appSessionScopeId;
    await result.current.loadChatSession({ chatSessionId: "unrelated-history", version: 4 });
    expect(result.current.appSessionScopeId).toBe("unrelated-history");
    expect(result.current.appSessionScopeId).not.toBe(branchScope);
    const pendingFork = result.current.detachToLocalFork([], { preserveAppSession: true });
    result.current.resetChat();
    expect(await pendingFork).toBeNull();
    expect(result.current.appSessionScopeId).toBe(result.current.chatSessionId);
    expect(result.current.appSessionScopeId).not.toBe("unrelated-history");
  });

  it("restores the row scope on history navigation and preserves it across same-row refresh", async () => {
    const { result } = renderHook(() => useChatSession({ selectedServers: [] }));
    await result.current.loadChatSession({ chatSessionId: "source-history", version: 4 });
    const sourceScope = result.current.appSessionScopeId;
    await result.current.detachToLocalFork([], { preserveAppSession: true });
    expect(result.current.appSessionScopeId).toBe(sourceScope);
    await result.current.loadChatSession({ chatSessionId: "source-history", version: 5 });
    expect(result.current.chatSessionId).toBe("source-history");
    const reopenedScope = result.current.appSessionScopeId;
    expect(reopenedScope).toBe("source-history");
    expect(reopenedScope).toBe(sourceScope);
    await result.current.loadChatSession({ chatSessionId: "source-history", version: 6 });
    expect(result.current.appSessionScopeId).toBe(reopenedScope);
    await result.current.detachToLocalFork([], { preserveAppSession: true });
    expect(result.current.appSessionScopeId).toBe(reopenedScope);
    await result.current.loadChatSession({ chatSessionId: "unrelated-history", version: 1 });
    const unrelatedScope = result.current.appSessionScopeId;
    expect(unrelatedScope).not.toBe(reopenedScope);
    await result.current.loadChatSession({ chatSessionId: "source-history", version: 6 });
    expect(result.current.appSessionScopeId).toBe(sourceScope);
    expect(result.current.appSessionScopeId).not.toBe(unrelatedScope);
  });

  it("unmounts copied tool rows during a manual branch instead of retaining editor and teardown state", async () => {
    const renders: string[][] = [];
    const { result } = renderHook(() => {
      const chat = useChatSession({ selectedServers: [] });
      renders.push(chat.messages.map((message) => message.id));
      return chat;
    });
    const message: UIMessage = { id: "same-app-row", role: "assistant", parts: [
      { type: "dynamic-tool", toolName: "counter", toolCallId: "same-call", state: "output-available", input: {}, output: {} },
    ] };
    act(() => result.current.setMessages([message]));
    renders.length = 0;
    await result.current.startChatWithMessages([message]);
    expect(renders).toContainEqual([]);
    expect(result.current.messages).toEqual([message]);
  });

  it("prevents late branch refusal from restoring App context removed by a same-row refresh", async () => {
    const gate = Promise.withResolvers<Array<{ serverId: string }>>();
    const ensureServerIds = vi.fn(() => gate.promise);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[]", {
        headers: { "content-type": "application/json" },
      })),
    );
    const { result } = renderHook(() => {
      const queue = useWidgetModelContextQueue();
      const chat = useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          ensureServerIds,
        },
        onReset: (reason, hydration) => {
          if (reason === "hydrate" && hydration) queue[4](hydration.messages);
          else if (reason !== "conflict-fork") queue[1]([]);
        },
      });
      return { chat, queue };
    });
    const unsent = [{
      toolCallId: "removed-app",
      context: { content: [{ type: "text", text: "old app context" }] },
    }];
    act(() => {
      result.current.chat.setMessages([{
        id: "app-row",
        role: "assistant",
        parts: [{
          type: "dynamic-tool",
          toolName: "counter",
          toolCallId: "removed-app",
          state: "output-available",
          input: {},
          output: {},
        }],
      }]);
      result.current.queue[1](unsent);
    });
    const refused = vi.fn(() => result.current.queue[3](unsent));
    const pending = result.current.chat.branchFromThread({
      text: "column continuation",
      widgetModelContext: unsent,
      onDispatchRefused: refused,
    });
    await waitFor(() => expect(ensureServerIds).toHaveBeenCalledOnce());
    const branchId = result.current.chat.chatSessionId;
    await result.current.chat.loadChatSession({
      chatSessionId: branchId,
      version: 2,
      messagesBlobUrl: "https://storage.test/removed-context",
    });
    expect(result.current.chat.messages).toEqual([]);
    expect(result.current.queue[0]).toEqual([]);
    await act(async () => {
      gate.reject(new Error("preflight unavailable"));
      await pending;
    });
    expect(refused).toHaveBeenCalledOnce();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    expect(result.current.queue[0]).toEqual([]);
  });

  it.each([
    "source-reopen",
    "unrelated-row",
    "branch-reopen",
    "new-chat",
    "conflict-fork",
  ])("handles late branch refusal after %s", async (target) => {
    const gate = Promise.withResolvers<Array<{ serverId: string }>>();
    const ensureServerIds = vi.fn(() => gate.promise);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("[]", {
        headers: { "content-type": "application/json" },
      })),
    );
    const { result } = renderHook(() => {
      const queue = useWidgetModelContextQueue();
      const chat = useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          ensureServerIds,
        },
        onReset: (reason, hydration) => {
          if (reason === "hydrate" && hydration) queue[4](hydration.messages);
          else if (reason !== "conflict-fork") queue[1]([]);
        },
      });
      return { chat, queue };
    });
    const originalSource = result.current.chat.chatSessionId;
    const unsent = [{
      toolCallId: "removed-app",
      context: { content: [{ type: "text", text: "old app context" }] },
    }];
    act(() => {
      result.current.chat.setMessages([{
        id: "app-row",
        role: "assistant",
        parts: [{
          type: "dynamic-tool",
          toolName: "counter",
          toolCallId: "removed-app",
          state: "output-available",
          input: {},
          output: {},
        }],
      }]);
      result.current.queue[1](unsent);
    });
    const refused = vi.fn(() => result.current.queue[3](unsent));
    const pending = result.current.chat.branchFromThread({
      text: "column continuation",
      widgetModelContext: unsent,
      onDispatchRefused: refused,
    });
    await waitFor(() => expect(ensureServerIds).toHaveBeenCalledOnce());
    const branchSessionId = result.current.chat.chatSessionId;
    if (target === "conflict-fork") {
      const appScope = result.current.chat.appSessionScopeId;
      await result.current.chat.detachToLocalFork(result.current.chat.messages, {
        preserveAppSession: true,
      });
      expect(result.current.chat.chatSessionId).not.toBe(branchSessionId);
      expect(result.current.chat.appSessionScopeId).toBe(appScope);
    } else if (target === "new-chat") {
      act(() => result.current.chat.resetChat());
    } else {
      await result.current.chat.loadChatSession({
        chatSessionId: target === "source-reopen" ? originalSource : "unrelated-row",
        version: 2,
        messagesBlobUrl: "https://storage.test/removed-context",
      });
      if (target === "branch-reopen") {
        await result.current.chat.loadChatSession({
          chatSessionId: branchSessionId,
          version: 2,
          messagesBlobUrl: "https://storage.test/removed-context",
        });
        // Reopening the same durable ID creates a new App lifetime. Even a
        // new App reusing the tool ID must not revive the old send's snapshot.
        act(() => {
          result.current.queue[2]("removed-app", {
            content: [{ type: "text", text: "new app context" }],
          });
          result.current.queue[1]([]);
        });
      }
    }
    if (target !== "conflict-fork") {
      expect(result.current.chat.messages).toEqual([]);
    }
    expect(result.current.queue[0]).toEqual([]);
    await act(async () => {
      gate.reject(new Error("preflight unavailable"));
      await pending;
    });
    expect(refused).toHaveBeenCalledTimes(target === "conflict-fork" ? 1 : 0);
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    expect(result.current.queue[0]).toEqual(
      target === "conflict-fork" ? unsent : [],
    );
  });

  it("reports the committed hydration transcript and lifetime to reset consumers on same-row refresh", async () => {
    const onReset = vi.fn();
    const transcript = [{ id: "app-row", role: "assistant", content: [{
      type: "tool-call", toolCallId: "refresh-call", toolName: "counter", args: {},
      result: { content: [{ type: "text", text: "counter" }] },
    }] }];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(transcript), {
      headers: { "content-type": "application/json" },
    })));
    const { result } = renderHook(() => useChatSession({ selectedServers: [], onReset }));
    await result.current.loadChatSession({ chatSessionId: "refresh-row", version: 4, messagesBlobUrl: "https://storage.test/real-refresh-v4" });
    const scope = result.current.appSessionScopeId;
    await result.current.loadChatSession({ chatSessionId: "refresh-row", version: 5, messagesBlobUrl: "https://storage.test/real-refresh-v5" });
    expect(result.current.appSessionScopeId).toBe(scope);
    expect(onReset).toHaveBeenLastCalledWith("hydrate", {
      persistedSnapshotToolCallIds: [],
      appSessionScopeId: scope, messages: expect.arrayContaining([
        expect.objectContaining({ parts: expect.arrayContaining([expect.objectContaining({ toolCallId: "refresh-call" })]) }),
      ]), toolRenderOverrides: {
        "refresh-call": {
          restoredChat: true,
          toolOutput: { content: [{ type: "text", text: "counter" }] },
        },
      },
    });
    await result.current.loadChatSession({ chatSessionId: "other-refresh-row", version: 5, messagesBlobUrl: "https://storage.test/real-refresh-v5" });
    expect(result.current.appSessionScopeId).not.toBe(scope);
  });

});
