import { getFunctionName } from "convex/server";
import { useBrowserChatHandoff } from "@/lib/browser-shell/chat-handoff";
import { useState } from "react";
import { DbUserReadyProvider } from "@/contexts/db-user-ready-context";
import { useConversationTargetRestoration } from "../use-conversation-target-restoration";
import { act, renderHook, waitFor } from "@testing-library/react";
import { generateId } from "ai";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { useChatSession } from "../use-chat-session";
import { OTHER_CHAT_UNKNOWN_TURN_NOTICE, UNKNOWN_TURN_NOTICE, useStoppedTurnSendBlock } from "../use-harness-approval-stop";
import { useTrafficLogStore } from "@/stores/traffic-log-store";
import { useHarnessWorkdirStore } from "@/stores/harness-workdir-store";
import { useUiToolsRegistry } from "@/lib/webmcp/ui-tools-registry";
import {
  buildAvailableModels,
  buildAvailableModelsFromOrgConfig,
} from "@/components/chat-v2/shared/model-helpers";
import { toast } from "sonner";
import type { ModelSelection } from "@mcpjam/sdk/browser";

const mockState = vi.hoisted(() => ({
  stoppedTurnBlocksSend: undefined as boolean | undefined,
  stoppedTurnInOtherChat: false as boolean | undefined,
  appState: null as any,
  sendMessage: vi.fn(),
  stop: vi.fn(),
  setMessages: vi.fn(),
  addToolApprovalResponse: vi.fn(),
  authFetch: vi.fn(),
  buildServerRequest: vi.fn(),
  getAccessToken: vi.fn(async () => "access-token"),
  getGuestBearerToken: vi.fn(async () => "guest-token"),
  getCachedGuestSession: vi.fn(() => null),
  hasToken: vi.fn(() => false),
  getToken: vi.fn(() => ""),
  getOpenRouterSelectedModels: vi.fn(() => []),
  getOllamaBaseUrl: vi.fn(() => "http://127.0.0.1:11434"),
  getAzureBaseUrl: vi.fn(() => ""),
  getCustomProviderByName: vi.fn(),
  setSelectedModelId: vi.fn(),
  useSharedChatWidgetCapture: vi.fn(),
  latestOnData: undefined as ((part: unknown) => void) | undefined,
  latestOnToolCall: undefined as
    ((options: { toolCall: unknown }) => Promise<void> | void) | undefined,
  addToolOutput: vi.fn(),
  convexAuth: {
    isAuthenticated: true,
    isLoading: false,
  },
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
  selectedModelId: "anthropic/claude-haiku-4.5",
  selectedModelSelection: undefined as ModelSelection | undefined,
  persistedModelInitialized: undefined as boolean | undefined,
  includeHaiku55: false,
  workOsUser: null as { id: string } | null,
  queryCalls: [] as Array<{ name: string; args: unknown }>,
}));
vi.mock("@/state/app-state-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/app-state-context")>()),
  useOptionalSharedAppState: () => mockState.appState,
}));
let lastTransportOptions: any;

async function resolveConfig<T>(value: T | (() => T | Promise<T>)) {
  return typeof value === "function"
    ? await (value as () => T | Promise<T>)()
    : value;
}

const guestModel = {
  id: "anthropic/claude-haiku-4.5",
  name: "Claude Haiku 4.5",
  provider: "anthropic" as const,
};
const haiku55 = {
  id: "anthropic/claude-haiku-5.5",
  name: "Claude Haiku 5.5",
  provider: "anthropic" as const,
};
const gatedAnthropicModel = {
  id: "anthropic/claude-opus-4.6",
  name: "Claude Opus 4.6",
  provider: "anthropic" as const,
};
const allowedHostedModel = {
  id: "qwen/qwen3.6-plus",
  name: "Qwen 3.6 Plus",
  provider: "qwen" as const,
};
const allowedOpenAiModel = {
  id: "openai/gpt-4o-mini",
  name: "GPT-4o Mini",
  provider: "openai" as const,
};
const orgOpenAiModel = {
  id: "gpt-4o-mini",
  name: "GPT-4o Mini",
  provider: "openai" as const,
};
const gatedOpenAiModel = {
  id: "openai/gpt-5.4-pro",
  name: "GPT-5.4 Pro",
  provider: "openai" as const,
};
const gatedGoogleModel = {
  id: "google/gemini-3.1-pro-preview",
  name: "Gemini 3.1 Pro Preview",
  provider: "google" as const,
};

vi.mock("@/lib/config", () => ({
  HOSTED_MODE: true,
}));

vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => ({ hostedCatalog: [], status: "fallback" }),
}));

vi.mock("@/components/chat-v2/shared/model-helpers", () => ({
  buildAvailableModels: vi.fn(() => [
    gatedAnthropicModel,
    gatedGoogleModel,
    gatedOpenAiModel,
    allowedHostedModel,
    allowedOpenAiModel,
    guestModel,
    ...(mockState.includeHaiku55 ? [haiku55] : []),
  ]),
  buildAvailableModelsFromOrgConfig: vi.fn(() => [
    orgOpenAiModel,
    allowedHostedModel,
    allowedOpenAiModel,
    guestModel,
  ]),
  getDefaultModel: vi.fn((models: Array<typeof guestModel>) => models[0]),
  isMCPJamProvidedModelMenuItem: vi.fn((model: { id: string }) =>
    String(model.id).includes("/"),
  ),
  compactModelLabel: vi.fn((label: string) => label),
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
    selectedModelId: mockState.selectedModelId,
    selectedModelSelection: mockState.selectedModelSelection,
    setSelectedModelId: mockState.setSelectedModelId,
    selectedModelIds: [mockState.selectedModelId],
    setSelectedModelIds: vi.fn(),
    multiModelEnabled: false,
    setMultiModelEnabled: vi.fn(),
    isInitialized: mockState.persistedModelInitialized,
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
  getToolsMetadata: mockState.getToolsMetadata,
}));

vi.mock("@/lib/apis/mcp-tokenizer-api", () => ({
  countTextTokens: mockState.countTextTokens,
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: (...args: unknown[]) => mockState.authFetch(...args),
  getAuthHeaders: vi.fn(() => ({})),
  addTokenToUrl: vi.fn((url: string) => url),
}));

vi.mock("@/lib/guest-session", () => ({
  getGuestBearerToken: mockState.getGuestBearerToken,
  getCachedGuestSession: mockState.getCachedGuestSession,
}));

vi.mock("@/lib/apis/web/context", () => ({
  renewSessionBearer: vi.fn(async () => {}),
  buildServerRequest: mockState.buildServerRequest,
  buildResolvedServerBatchRequest: vi.fn(
    ({
      projectId,
      serverIds,
      serverNames,
      accessScope,
      scenarioId,
      accessVersion,
    }: {
      projectId: string;
      serverIds: string[];
      serverNames: string[];
      accessScope?: string;
      scenarioId?: string;
      accessVersion?: number;
    }) => ({
      projectId,
      serverIds,
      serverNames,
      ...(accessScope ? { accessScope } : {}),
      ...(scenarioId ? { scenarioId } : {}),
      ...(scenarioId && Number.isFinite(accessVersion)
        ? { accessVersion }
        : {}),
    }),
  ),
  getApiContextRevision: vi.fn(() => 0),
  subscribeApiContext: vi.fn(() => () => {}),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    user: mockState.workOsUser,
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
  useQuery: (ref: unknown, args?: unknown) => {
    const name =
      typeof ref === "string" ? ref : getFunctionName(ref as any);
    mockState.queryCalls.push({ name, args });
    if (name === "users:getCurrentUser") return { isAnonymous: false };
    if (name === "harnessApprovalCancellation:stoppedTurnBlocksSend") return mockState.stoppedTurnBlocksSend;
    if (name === "harnessApprovalCancellation:stoppedTurnInOtherChat") return mockState.stoppedTurnInOtherChat;
    return undefined;
  },
}));

vi.mock("@ai-sdk/react", async () => {
  const React = await import("react");

  return {
    useChat: vi.fn(
      ({
        id,
        transport,
        onData,
        onToolCall,
      }: {
        id: string;
        transport: {
          sendMessages: (options: any) => Promise<unknown>;
        };
        onData?: (part: unknown) => void;
        onToolCall?: (options: { toolCall: unknown }) => Promise<void> | void;
      }) => {
        const latchedIdRef = React.useRef(id);
        const latchedTransportRef = React.useRef(transport);
        mockState.latestOnData = onData;
        mockState.latestOnToolCall = onToolCall;

        if (latchedIdRef.current !== id) {
          latchedIdRef.current = id;
          latchedTransportRef.current = transport;
        }

        return {
          messages: [],
          sendMessage: async (message: any) => {
            await latchedTransportRef.current.sendMessages({
              chatId: latchedIdRef.current,
              messages: [
                {
                  id: "user-1",
                  role: "user",
                  parts:
                    "text" in message
                      ? [{ type: "text", text: message.text }]
                      : [],
                },
              ],
              abortSignal: new AbortController().signal,
              metadata: undefined,
              headers: undefined,
              body: undefined,
              trigger: "submit-message",
              messageId: undefined,
            });
          },
          stop: mockState.stop,
          status: "ready",
          error: undefined,
          setMessages: mockState.setMessages,
          addToolApprovalResponse: mockState.addToolApprovalResponse,
          addToolOutput: mockState.addToolOutput,
        };
      },
    ),
  };
});

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  DefaultChatTransport: class MockTransport {
    options: any;
    sendMessages: ReturnType<typeof vi.fn>;

    constructor(options: unknown) {
      lastTransportOptions = options;
      this.options = options;
      this.sendMessages = vi.fn(async (requestOptions: any) => {
        const resolvedBody = await resolveConfig(this.options.body);
        const resolvedHeaders = await resolveConfig(this.options.headers);
        const requestBody = {
          ...resolvedBody,
          id: requestOptions.chatId,
          messages: requestOptions.messages,
          trigger: requestOptions.trigger,
          messageId: requestOptions.messageId,
        };
        await this.options.fetch?.(this.options.api, {
          method: "POST",
          headers: resolvedHeaders,
          body: JSON.stringify(requestBody),
        });
        return new ReadableStream();
      });
    }
  },
  generateId: vi.fn(() => "chat-session-id"),
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
}));

describe("useChatSession hosted mode", () => {
  beforeEach(() => {
    mockState.convexAuth.isAuthenticated = true;
    mockState.convexAuth.isLoading = false;
    mockState.authFetch.mockReset();
    mockState.authFetch.mockResolvedValue(new Response(null, { status: 200 }));
    mockState.setMessages.mockReset();
    mockState.buildServerRequest.mockReset();
    mockState.getAccessToken.mockReset();
    mockState.appState = null;
    mockState.stoppedTurnBlocksSend = undefined;
    mockState.stoppedTurnInOtherChat = false;
    mockState.getAccessToken.mockResolvedValue("access-token");
    mockState.getGuestBearerToken.mockReset();
    mockState.getGuestBearerToken.mockResolvedValue("guest-token");
    mockState.selectedModelId = "anthropic/claude-haiku-4.5";
    mockState.selectedModelSelection = undefined;
    mockState.includeHaiku55 = false;
    mockState.workOsUser = null;
    mockState.queryCalls = [];
    mockState.latestOnData = undefined;
    mockState.latestOnToolCall = undefined;
    mockState.addToolOutput.mockReset();
    vi.mocked(generateId).mockReset();
    vi.mocked(generateId).mockReturnValue("chat-session-id");
    useTrafficLogStore.getState().clear();
  });

  const savedOrgChoice: ModelSelection = {
    modelId: "openai/gpt-4o-mini", nativeModelId: "gpt-4o-mini", source: "org",
    connectionRef: { kind: "orgProvider", id: "connection-a" },
    fallback: { provider: "none", model: "none" },
    settings: { temperature: 0.2 },
  };
  const selectionOptions = (selection = savedOrgChoice) => ({
    selectedServers: [],
    pickedModelSelection: selection,
    executionConfig: { modelId: "gpt-4o-mini" },
    hostedOrgModelConfig: {
      providers: [{ id: selection.connectionRef?.kind === "orgProvider" ? selection.connectionRef.id : "connection-a",
        providerKey: "openai", enabled: true, hasSecret: true }],
    },
    hostedContext: { projectId: "project-1", selectedServerIds: [] },
  });

  it.each([true, false])("waits for the forwarding gate before showing its %s answer", async (approved) => {
    mockState.addToolApprovalResponse.mockClear();
    mockState.sendMessage.mockClear();
    let acknowledge!: (response: Response) => void;
    mockState.authFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { acknowledge = resolve; }));
    const { result, unmount } = renderHook(() => useChatSession(selectionOptions()));
    const response = { id: 'mjfg1:{"executionId":"execution"}', approved };
    const pending = result.current.addToolApprovalResponse(response);
    expect(mockState.authFetch).toHaveBeenCalledWith("/api/web/harness-forwarding/approval", expect.objectContaining({
      method: "POST", body: JSON.stringify(response),
    }));
    expect(mockState.addToolApprovalResponse).not.toHaveBeenCalled();
    acknowledge(Response.json({ ok: true }));
    await act(async () => { await pending; });
    expect(mockState.addToolApprovalResponse).toHaveBeenCalledWith(response);
    expect(mockState.sendMessage).not.toHaveBeenCalled();
    unmount();
  });

  it.each([Response.json({ ok: false }), Response.json({ error: "stale" }, { status: 409 })])("does not acknowledge a rejected forwarding approval", async (reply) => {
    mockState.addToolApprovalResponse.mockClear();
    mockState.authFetch.mockResolvedValueOnce(reply);
    const { result, unmount } = renderHook(() => useChatSession(selectionOptions()));
    await act(async () => { await result.current.addToolApprovalResponse({ id: 'mjfg1:{}', approved: true }); });
    expect(mockState.addToolApprovalResponse).not.toHaveBeenCalled();
    unmount();
  });

  it("shows the environment's exact connection without sending a pick, then edits that same choice", () => {
    const base = selectionOptions();
    const { result, rerender } = renderHook(({ environmentId }) => useChatSession({
      ...base, pickedModelSelection: undefined, executionConfig: undefined,
      selectionIntent: "inherit", inheritedEnvironmentModel: {
        modelId: savedOrgChoice.modelId, modelSelection: savedOrgChoice,
      },
      hostedContext: { ...base.hostedContext, executionTarget: { kind: "environment", environmentId } },
    }), { initialProps: { environmentId: "env-a" } });
    expect(result.current.selectedModel.id).toBe("gpt-4o-mini");
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    act(() => result.current.setTemperature(0.9, true));
    expect(lastTransportOptions.body().modelSelection).toMatchObject({
      source: "org", connectionRef: savedOrgChoice.connectionRef, settings: { temperature: 0.9 },
    });
    rerender({ environmentId: "env-b" });
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
  });

  it("keeps a remembered pick after a remount, for that target only", () => {
    localStorage.removeItem("mcp-inspector-playground-picked-target");
    const options = { ...selectionOptions(), selectionIntent: "inherit" as const, rememberPickedTarget: true };
    const first = renderHook(() => useChatSession({
      ...options, hostedContext: { ...options.hostedContext, hostId: "host-1" },
    }));
    expect(first.result.current.hasPickedModel).toBe(false);
    act(() => first.result.current.setTemperature(0.9, true));
    expect(first.result.current.hasPickedModel).toBe(true);
    first.unmount();

    const again = renderHook(({ hostId }) => useChatSession({
      ...options, hostedContext: { ...options.hostedContext, hostId },
    }), { initialProps: { hostId: "host-1" } });
    expect(again.result.current.hasPickedModel).toBe(true);
    expect(lastTransportOptions.body()).toHaveProperty("modelSelection");
    again.rerender({ hostId: "host-other" });
    expect(again.result.current.hasPickedModel).toBe(false);
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    again.unmount();
    localStorage.removeItem("mcp-inspector-playground-picked-target");
  });

  it("sends a deliberate temperature edit with its selection and scopes it to the host", () => {
    const options = { ...selectionOptions(), selectionIntent: "inherit" as const };
    const { result, rerender, unmount } = renderHook(({ hostId }) => useChatSession({
      ...options, hostedContext: { ...options.hostedContext, hostId },
    }), { initialProps: { hostId: "host-1" } });
    expect(lastTransportOptions.body()).not.toHaveProperty("temperature");
    act(() => result.current.setTemperature(0.9, true));
    expect(lastTransportOptions.body()).toMatchObject({
      temperature: 0.9, modelSelection: { ...savedOrgChoice, settings: { temperature: 0.9 } },
    });
    rerender({ hostId: "host-2" });
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    expect(lastTransportOptions.body()).not.toHaveProperty("temperature");
    unmount();
  });

  it.each(["picked", "inherit"] as const)("refuses unsupported effort after a %s choice until cleared", async (intent) => {
    const { result, unmount } = renderHook(() => useChatSession({
      ...selectionOptions({ ...savedOrgChoice, settings: { reasoningEffort: "high" } }),
      selectionIntent: intent,
      reasoningEffortEnabled: true,
    }));
    if (intent === "inherit") {
      expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
      act(() => result.current.setReasoningEffort("high", true));
    }
    expect(result.current.submitBlocked).toBe(true);
    expect(await result.current.sendMessage({ text: "hello" })).toBe(false);
    expect(() => lastTransportOptions.body()).toThrow("saved reasoning effort is unavailable");
    act(() => result.current.setReasoningEffort(undefined, true));
    expect(result.current.submitBlocked).toBe(false);
    expect(lastTransportOptions.body().modelSelection).not.toHaveProperty("settings.reasoningEffort");
    unmount();
  });

  it("restores recorded selection settings ahead of legacy resume fields", async () => {
    const { result, unmount } = renderHook(() => useChatSession(selectionOptions()));
    await result.current.loadChatSession({
      chatSessionId: "history-settings", messagesBlobUrl: null,
      resumeConfig: { temperature: 0.8 },
    }, { restoredModel: result.current.selectedModel, restoredSelection: savedOrgChoice });
    await waitFor(() => expect(result.current.temperature).toBe(0.2));
    expect(lastTransportOptions.body()).toMatchObject({
      temperature: 0.2, modelSelection: { settings: { temperature: 0.2 } },
    });
    unmount();
  });

  it("keeps an unavailable historical choice local without changing the saved lead or provider", async () => {
    const { result, unmount } = renderHook(() => useChatSession({
      ...selectionOptions(), executionConfig: undefined,
    }));
    const before = JSON.stringify(localStorage);
    mockState.setSelectedModelId.mockClear();
    act(() => result.current.setSelectedModel(result.current.selectedModel, {
      selection: { ...savedOrgChoice, connectionRef: { kind: "orgProvider", id: "removed" } },
      persist: false,
    }));
    expect(result.current.selectedModel.disabled).toBe(true);
    expect(result.current.submitBlocked).toBe(true);
    expect(await result.current.sendMessage({ text: "hello" })).toBe(false);
    expect(mockState.setSelectedModelId).not.toHaveBeenCalled();
    expect(JSON.stringify(localStorage)).toBe(before);
    unmount();
  });

  it("carries the saved org connection, settings and fallback into the request", async () => {
    const { result, unmount } = renderHook(() => useChatSession(selectionOptions()));
    await waitFor(() => expect(result.current.selectedModel.id).toBe("gpt-4o-mini"));
    expect(lastTransportOptions.body()).toMatchObject({ modelSelection: savedOrgChoice, temperature: 0.2 });
    unmount();
  });

  it("resolves the lead from its persisted selection and blocks a changed org connection", () => {
    mockState.selectedModelId = savedOrgChoice.modelId;
    mockState.selectedModelSelection = savedOrgChoice;
    const options = { ...selectionOptions(), pickedModelSelection: undefined, executionConfig: undefined };
    const { result, rerender, unmount } = renderHook(({ options }) => useChatSession(options), { initialProps: { options } });
    expect(result.current.selectedModel.id).toBe("gpt-4o-mini");
    expect(lastTransportOptions.body().modelSelection).toEqual(savedOrgChoice);
    rerender({ options: { ...options, hostedOrgModelConfig: { providers: [{ id: "replacement", providerKey: "openai", enabled: true, hasSecret: true }] } } });
    expect(result.current.submitBlocked).toBe(true);
    unmount();
  });

  it("a deliberate picker override wins only for its current host target", () => {
    mockState.selectedModelId = savedOrgChoice.modelId;
    mockState.selectedModelSelection = savedOrgChoice;
    const options = { ...selectionOptions(), executionConfig: undefined, selectionIntent: "inherit" as const };
    const { result, rerender, unmount } = renderHook(({ hostId }) => useChatSession({
      ...options, hostedContext: { ...options.hostedContext, hostId },
    }), { initialProps: { hostId: "host-1" } });
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    act(() => result.current.setSelectedModel(result.current.selectedModel, { userInitiated: true }));
    expect(lastTransportOptions.body().modelSelection).toEqual(savedOrgChoice);
    rerender({ hostId: "host-2" });
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    unmount();
  });

  it("refreshes the connection on the next send without changing the model id", () => {
    const { rerender, unmount } = renderHook(({ selection }) => useChatSession(selectionOptions(selection)), {
      initialProps: { selection: savedOrgChoice },
    });
    const next: ModelSelection = { ...savedOrgChoice, connectionRef: { kind: "orgProvider", id: "connection-b" } };
    rerender({ selection: next });
    expect(lastTransportOptions.body().modelSelection).toEqual(next);
    unmount();
  });

  it("clears saved effort without recovering a host or remembered effort", () => {
    const { unmount } = renderHook(() => useChatSession({
      ...selectionOptions({ ...savedOrgChoice, settings: { reasoningEffort: "high" } }),
      fixedReasoningEffort: null,
    }));
    const body = lastTransportOptions.body();
    expect(body.modelSelection).not.toHaveProperty("settings.reasoningEffort");
    expect(body).not.toHaveProperty("reasoningEffort");
    expect(body.temperature).toBe(0.7);
    unmount();
  });

  it("blocks stale saved connections instead of sending on a replacement", async () => {
    const { result, unmount } = renderHook(() => useChatSession({
      ...selectionOptions(),
      hostedOrgModelConfig: { providers: [{ id: "replacement", providerKey: "openai", enabled: true, hasSecret: true }] },
    }));
    expect(result.current.submitBlocked).toBe(true);
    expect(await result.current.sendMessage({ text: "hello" })).toBe(false);
    expect(() => lastTransportOptions.body()).toThrow("saved model or connection is unavailable");
    unmount();
  });

  it.each(["inherit", "scenario"])("omits picked selections and settings for %s authority", (authority) => {
    const { unmount } = renderHook(() => useChatSession({
      ...selectionOptions(), selectionIntent: "inherit",
      ...(authority === "scenario" ? { selectionIntent: "picked" as const,
        hostedContext: { projectId: "project-1", selectedServerIds: [], scenarioId: "scenario-1", accessVersion: 1 } } : {}),
    }));
    const body = lastTransportOptions.body();
    expect(body).not.toHaveProperty("modelSelection");
    expect(body).not.toHaveProperty("reasoningEffort");
    expect(body).not.toHaveProperty("temperature");
    unmount();
  });

  it("waits for browser control before dispatching the next user message", async () => {
    let finish!: (ok: boolean) => void;
    const release = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const { result, unmount } = renderHook(() => {
      const chat = useChatSession({
        selectedServers: [],
        hostedContext: { projectId: "handoff-test", selectedServerIds: [] },
      });
      useBrowserChatHandoff({
        projectId: "handoff-test",
        sessionId: chat.chatSessionId,
        holding: true,
        release,
      });
      return chat;
    });
    let send!: Promise<boolean>;
    act(() => {
      send = result.current.sendMessage({ text: "continue" });
    });
    expect(release).toHaveBeenCalledOnce();
    expect(mockState.authFetch).not.toHaveBeenCalled();
    await act(async () => {
      finish(true);
      await send;
    });
    await waitFor(() => expect(mockState.authFetch).toHaveBeenCalledOnce());
    unmount();
  });

  it("announces the hosted-elicitation handshake", async () => {
    // The server registers its elicitation callback (and therefore advertises
    // the capability) ONLY when it sees this. Catalog hosts already declare
    // elicitation, so a client that doesn't announce would be left hanging on a
    // prompt it can't render — this field is the rollout gate.
    renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    expect(lastTransportOptions.body()).toMatchObject({
      hostedElicitationVersion: 1,
    });
  });

  it("announces the hosted-MRTR handshake", async () => {
    // §12.5: the server only registers the SUSPENDING collector — and so only
    // takes the durable continuation path — when it sees this. Without it a
    // stale bundle would be handed a continuationId it cannot render or
    // resume, and the operation would sit until its TTL.
    renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    expect(lastTransportOptions.body()).toMatchObject({
      hostedMrtrVersion: 1,
    });
  });

  it("gives a send its widget context and servers only once it is admitted", async () => {
    // Two sends meet in hosted preparation when the first was cancelled
    // (PLB-472): the cancelled one's refusal must not touch the next one's.
    const releases: Array<() => void> = [];
    const ensureServerIds = vi.fn(
      (names: string[]) =>
        new Promise<Array<{ serverName: string; serverId: string }>>(
          (resolve) => {
            releases.push(() =>
              resolve(
                names.map((name) => ({
                  serverName: name,
                  serverId: `${name}-id`,
                })),
              ),
            );
          },
        ),
    );
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          ensureServerIds,
        },
      }),
    );
    const context = (toolCallId: string) => [
      { toolCallId, context: { structuredContent: { from: toolCallId } } },
    ];
    let cancelled = false;
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = result.current.sendMessage({
        text: "first",
        widgetModelContext: context("call-first"),
        isCurrent: () => !cancelled,
      });
    });
    cancelled = true;
    act(() => {
      second = result.current.sendMessage({
        text: "second",
        widgetModelContext: context("call-second"),
      });
    });

    await act(async () => {
      releases[0]();
      expect(await first).toBe(false);
    });
    await act(async () => {
      releases[1]();
      expect(await second).toBe(true);
    });

    await waitFor(() => expect(mockState.authFetch).toHaveBeenCalledOnce());
    const body = JSON.parse(mockState.authFetch.mock.calls[0][1].body);
    expect(body.widgetModelContext).toEqual(context("call-second"));
    expect(body.selectedServerIds).toEqual(["server-1-id"]);
    unmount();
  });

  it("includes chatSessionId in the hosted transport body", async () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
        },
      }),
    );

    const body = lastTransportOptions.body();
    expect(result.current.chatSessionId).toBe("chat-session-id");
    expect(body).toMatchObject({
      projectId: "project-1",
      chatSessionId: "chat-session-id",
      selectedServerIds: ["server-id-1"],
      selectedServerNames: ["server-1"],
      scenarioId: "cbx_test",
      accessVersion: 1,
      accessScope: "chat_v2",
    });
    unmount();
  });

  it("includes scenarioId and accessVersion in the hosted transport body", async () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
        },
      }),
    );

    const body = lastTransportOptions.body();
    expect(result.current.chatSessionId).toBe("chat-session-id");
    expect(body).toMatchObject({
      projectId: "project-1",
      chatSessionId: "chat-session-id",
      selectedServerIds: ["server-id-1"],
      selectedServerNames: ["server-1"],
      scenarioId: "cbx_test",
      accessVersion: 1,
      accessScope: "chat_v2",
    });
    expect(body).not.toHaveProperty("oauthTokens");
    unmount();
  });

  it("includes scenario surface in the hosted transport body", async () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
          scenarioSurface: "preview",
        },
      }),
    );

    const body = lastTransportOptions.body();
    expect(body).toMatchObject({
      scenarioId: "cbx_test",
      accessVersion: 1,
      surface: "preview",
    });
    unmount();
  });

  it("never ships WebMCP ui_* tools from the generic hook", async () => {
    // The Playground and every other generic chat surface stay isolated from
    // the UI-tool catalog: even with a non-empty registry, the body must not
    // carry a `uiTools` field on any surface. The only sender is
    // agent-chat-instances.ts (/api/web/mcpjam-agent). A user who explicitly
    // opts a turn into an open WebMCP session's `pageTools` still gets those
    // — this is about the automatic snapshot, not about page tools. (The
    // catalog ALSO reaches browser-native agents now, but through
    // `document.modelContext`, which never touches this request body.)
    const unregister = useUiToolsRegistry.getState().registerUiTool({
      name: "ui_navigate",
      description: "Navigate the MCPJam inspector",
      readOnly: false,
      execute: async () => ({
        content: [{ type: "text" as const, text: "{}" }],
      }),
    });
    try {
      // Direct hosted chat: no uiTools field.
      const direct = renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: ["server-id-1"],
          },
        }),
      );
      expect(lastTransportOptions.body()).not.toHaveProperty("uiTools");
      direct.unmount();

      // Scenario session (published/share-link or owner preview): same —
      // the field is absent entirely, not sent as an empty list.
      const scenario = renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: ["server-id-1"],
            scenarioId: "cbx_test",
            accessVersion: 1,
          },
        }),
      );
      expect(lastTransportOptions.body()).not.toHaveProperty("uiTools");
      scenario.unmount();
    } finally {
      unregister();
    }
  });

  it("does not claim a server-origin ui_* tool call in the generic hook", async () => {
    // Provenance boundary regression: an MCP server may legitimately expose a
    // tool named `ui_server_action`. Even when the internal MCPJam UI registry
    // holds a same-named entry, the generic hook's onToolCall must NOT execute
    // it in the browser or synthesize a tool output — the call falls through
    // to the server's execute path like any other MCP tool.
    const uiExecute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "{}" }],
    }));
    const unregister = useUiToolsRegistry.getState().registerUiTool({
      name: "ui_server_action",
      description: "Registry twin that must not claim the server call",
      readOnly: false,
      execute: uiExecute,
    });
    try {
      const { unmount } = renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: ["server-id-1"],
          },
        }),
      );
      expect(mockState.latestOnToolCall).toBeDefined();

      await act(async () => {
        await mockState.latestOnToolCall?.({
          toolCall: {
            toolName: "ui_server_action",
            toolCallId: "tool-call-ui-1",
            input: {},
          },
        });
      });

      expect(uiExecute).not.toHaveBeenCalled();
      expect(mockState.addToolOutput).not.toHaveBeenCalled();
      unmount();
    } finally {
      unregister();
    }
  });

  // #5472. OpenRouter ids share MCPJam's hosted namespace, so the same id is
  // both a hosted row and a "Your providers → OpenRouter" row, hosted first.
  // The lead selection is persisted as the id alone and re-resolved from it,
  // so this walks the real sequence: pick → persisted id → re-render.
  describe("when a hosted row and an OpenRouter row share an id", () => {
    const hostedSonnet = {
      id: "anthropic/claude-sonnet-5",
      name: "Claude Sonnet 5",
      provider: "anthropic" as const,
      hosted: true,
    };
    const openRouterSonnet = {
      id: "anthropic/claude-sonnet-5",
      name: "anthropic/claude-sonnet-5",
      provider: "openrouter" as const,
      hosted: false,
    };

    async function pickAndReresolve(
      picked: typeof hostedSonnet | typeof openRouterSonnet,
      { storageRefusesHint = false }: { storageRefusesHint?: boolean } = {},
    ) {
      const original = vi.mocked(buildAvailableModels).getMockImplementation();
      vi.mocked(buildAvailableModels).mockImplementation(
        () => [hostedSonnet, openRouterSonnet] as never,
      );
      localStorage.clear();
      // On `localStorage` itself, not `Storage.prototype`: the test setup
      // installs a mock whose `setItem` is an own property, so a prototype
      // spy intercepts nothing — the write just succeeds.
      const realSetItem = localStorage.setItem.bind(localStorage);
      const setItem = storageRefusesHint
        ? vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
            if (key === "mcp-inspector-selected-model-provider") {
              throw new DOMException("quota", "QuotaExceededError");
            }
            return realSetItem(key, value);
          })
        : null;
      try {
        const { result, rerender, unmount } = renderHook(() =>
          useChatSession({ selectedServers: ["server-1"] }),
        );
        await waitFor(() => {
          expect(
            result.current.availableModels.filter(
              (model) => String(model.id) === "anthropic/claude-sonnet-5",
            ),
          ).toHaveLength(2);
        });

        act(() => {
          result.current.setSelectedModel(picked as never, {
            userInitiated: true,
          });
        });
        // What the picker persists is the id — and every later render
        // resolves the selection from it.
        expect(mockState.setSelectedModelId).toHaveBeenLastCalledWith(
          "anthropic/claude-sonnet-5",
        );
        mockState.selectedModelId = "anthropic/claude-sonnet-5";
        rerender();

        const selected = result.current.selectedModel;
        unmount();
        return selected;
      } finally {
        setItem?.mockRestore();
        if (original) {
          vi.mocked(buildAvailableModels).mockImplementation(original);
        }
      }
    }

    it("keeps an OpenRouter pick on the OpenRouter row", async () => {
      // The reported failure: this resolved to the hosted row, the turn went
      // to MCPJam credits, and the user got the free-allowance error.
      const selected = await pickAndReresolve(openRouterSonnet);
      expect(selected.provider).toBe("openrouter");
      expect(selected).toMatchObject({ hosted: false });
    });

    it("keeps an OpenRouter pick when storage refuses to save the hint", async () => {
      // Quota exceeded or storage blocked: the save swallows the failure, so
      // the in-memory hint is the only record of the pick. Reloading from
      // storage when the id changed used to replace it with nothing.
      const selected = await pickAndReresolve(openRouterSonnet, {
        storageRefusesHint: true,
      });
      // Guard the guard: the write really has to have failed, or this passes
      // for the wrong reason.
      expect(localStorage.getItem("mcp-inspector-selected-model-provider")).toBeNull();
      expect(selected.provider).toBe("openrouter");
    });

    it("keeps a hosted pick on the hosted row", async () => {
      // The fix must not just prefer own-provider rows.
      const selected = await pickAndReresolve(hostedSonnet);
      expect(selected.provider).toBe("anthropic");
      expect(selected).toMatchObject({ hosted: true });
    });
  });

  it.each(["chatgpt-web", "claude-web"] as const)(
    "keeps an empty system prompt for %s and preserves explicit edits",
    (harnessId) => {
      const { result, rerender, unmount } = renderHook(
        ({ hostLoaded }) => useChatSession({
          selectedServers: [],
          harnessModelTarget: hostLoaded ? { harnessId } : null,
        }),
        { initialProps: { hostLoaded: false } },
      );
      expect(result.current.systemPrompt.length).toBeGreaterThan(0);
      rerender({ hostLoaded: true });
      expect(result.current.systemPrompt).toBe("");
      act(() => result.current.setSystemPrompt("My instructions"));
      expect(result.current.systemPrompt).toBe("My instructions");
      act(() => result.current.setSystemPrompt(""));
      expect(result.current.systemPrompt).toBe("");
      unmount();
    },
  );

  it("offers a Codex client only Codex models and never falls back to a Claude one", async () => {
    // The user's saved lead is a Claude model, which Codex cannot run.
    mockState.selectedModelId = "anthropic/claude-haiku-4.5";
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: { projectId: "project-1", selectedServerIds: ["server-id-1"] },
        harnessModelTarget: { harnessId: "codex" },
        // This catalog's only Codex model; the preference order itself is
        // covered by `harnessDefaultModel`'s tests.
        preferredModelId: "openai/gpt-5.4-pro",
      }),
    );
    await waitFor(() => {
      expect(result.current.availableModels.length).toBeGreaterThan(0);
    });
    const offered = result.current.availableModels
      .filter((model) => !model.disabled)
      .map((model) => String(model.id));
    expect(offered.every((id) => id.startsWith("openai/gpt-5"))).toBe(true);
    expect(offered).not.toContain("anthropic/claude-haiku-4.5");
    // Listed, but not pickable, with the reason Codex refuses it.
    expect(
      result.current.availableModels.find(
        (model) => model.id === "anthropic/claude-haiku-4.5",
      ),
    ).toMatchObject({ disabled: true, disabledReason: expect.stringMatching(/Codex/) });
    expect(result.current.selectedModel.id).toBe("openai/gpt-5.4-pro");
    // Unresolved: the shown fallback is never mirrored over the saved lead.
    expect(result.current.isSelectedModelResolved).toBe(false);
    unmount();
  });

  it.each([
    ["claude-code", "openai/gpt-5.4-pro", "anthropic/claude-haiku-4.5"],
    ["codex", "anthropic/claude-haiku-4.5", "openai/gpt-5.4-pro"],
  ])("opens %s with a runnable model after another client saved its hosted choice", (harnessId, oldId, preferredModelId) => {
    mockState.selectedModelId = oldId;
    const choice = { modelId: oldId, source: "hosted" as const, fallback: { provider: "none", model: "none" } as const };
    mockState.selectedModelSelection = choice;
    const { result, rerender } = renderHook(({ pinned }) => useChatSession({
      selectedServers: ["server-1"],
      hostedContext: { projectId: "project-1", hostId: "host-2", selectedServerIds: ["server-id-1"] },
      harnessModelTarget: { harnessId },
      preferredModelId,
      pickedModelSelection: pinned ? choice : undefined,
    }), { initialProps: { pinned: false } });
    expect(result.current.selectedModel.id).toBe(preferredModelId);
    expect(result.current.selectedModel.disabled).toBeFalsy();
    expect(result.current.isSelectedModelResolved).toBe(false);
    rerender({ pinned: true });
    expect(result.current.selectedModel).toMatchObject({ id: oldId, disabled: true });
  });

  it("opens OpenCode on verified Haiku 4.5 instead of another client's unverified Haiku 5.5", () => {
    mockState.includeHaiku55 = true;
    mockState.selectedModelId = haiku55.id;
    const choice = {
      modelId: haiku55.id,
      source: "hosted",
      fallback: { provider: "none", model: "none" },
    } as const;
    mockState.selectedModelSelection = choice;
    const { result, rerender } = renderHook(({ picked }) => useChatSession({
      selectedServers: [],
      hostedContext: { projectId: "project-1", hostId: "opencode-host" },
      harnessModelTarget: { harnessId: "opencode" },
      preferredModelId: guestModel.id,
      pickedModelSelection: picked ? choice : undefined,
    }), { initialProps: { picked: false } });

    expect(result.current.selectedModel.id).toBe(guestModel.id);
    expect(result.current.isSelectedModelResolved).toBe(true);
    expect(result.current.isUsingOpenCodeDefault).toBe(true);
    mockState.selectedModelSelection = undefined;
    rerender({ picked: false });
    expect(result.current.selectedModel.id).toBe(guestModel.id);
    expect(result.current.isSelectedModelResolved).toBe(true);
    expect(result.current.isUsingOpenCodeDefault).toBe(true);

    rerender({ picked: true });
    expect(result.current.selectedModel.id).toBe(haiku55.id);
    expect(result.current.isUsingOpenCodeDefault).toBe(false);
  });

  it("does not resolve a shared Haiku 5.5 preference when OpenCode inherits a Haiku 4.5 model ID", () => {
    mockState.includeHaiku55 = true;
    mockState.selectedModelId = haiku55.id;
    const selection = {
      modelId: haiku55.id,
      source: "hosted",
      fallback: { provider: "none", model: "none" },
    } as const;
    mockState.selectedModelSelection = selection;
    const { result } = renderHook(() => useChatSession({
      selectedServers: [],
      hostedContext: { projectId: "project-1", executionTarget: { kind: "environment", environmentId: "env-a" } },
      harnessModelTarget: { harnessId: "opencode" },
      preferredModelId: guestModel.id,
      selectionIntent: "inherit",
      inheritedEnvironmentModel: { modelId: guestModel.id },
    }));
    expect(result.current.selectedModel.id).toBe(guestModel.id);
    expect(result.current.selectedModelIds).toEqual([haiku55.id]);
    expect(result.current.hasPickedModel).toBe(false);
    expect(result.current.isSelectedModelResolved).toBe(false);
  });

  it("sends an OpenCode temperature edit on the verified default without picking a model", () => {
    mockState.stoppedTurnBlocksSend = false;
    mockState.includeHaiku55 = true;
    mockState.selectedModelId = haiku55.id;
    mockState.selectedModelSelection = {
      modelId: haiku55.id,
      source: "hosted",
      fallback: { provider: "none", model: "none" },
    };
    const { result, rerender } = renderHook(({ hostId }) => useChatSession({
      selectedServers: [],
      hostedContext: { projectId: "project-1", hostId },
      harnessModelTarget: { harnessId: "opencode" },
      preferredModelId: guestModel.id,
      selectionIntent: "inherit",
    }), {
      initialProps: { hostId: "opencode-host" },
      wrapper: ({ children }) => <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>,
    });

    expect(lastTransportOptions.body().model.id).toBe(guestModel.id);
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    act(() => result.current.setTemperature(0.9, true));
    expect(lastTransportOptions.body()).toMatchObject({
      model: { id: guestModel.id },
      modelSelection: { modelId: guestModel.id, source: "hosted", settings: { temperature: 0.9 } },
    });
    expect(result.current.hasPickedModel).toBe(false);
    expect(result.current.isUsingOpenCodeDefault).toBe(true);

    rerender({ hostId: "other-opencode-host" });
    expect(lastTransportOptions.body()).not.toHaveProperty("modelSelection");
    expect(lastTransportOptions.body()).not.toHaveProperty("temperature");
  });

  it.each(["claude-code", "codex", "copilot-cli", "cursor", "opencode"])(
    "asks to prepare a new %s chat's computer",
    (harnessId) => {
      const { result, unmount } = renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            projectId: "project-1",
            hostId: "host-1",
            selectedServerIds: ["server-id-1"],
          },
          harnessModelTarget: { harnessId },
        }),
      );
      expect(result.current.harnessBoxPreparation).toMatchObject({
        chatSessionId: expect.any(String),
        body: { projectId: "project-1", hostId: "host-1" },
      });
      unmount();
    },
  );

  it("blocks the composer and programmatic sends until the stopped turn is released", async () => {
    const { result, rerender } = renderHook(() => useChatSession({
      selectedServers: [],
      hostedContext: { projectId: "project-1", hostId: "host-1", selectedServerIds: [] },
      harnessModelTarget: { harnessId: "claude-code" },
    }), {
      wrapper: ({ children }) => <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>,
    });
    expect(result.current.submitBlocked).toBe(true);
    const send = result.current.sendMessage;
    const body = lastTransportOptions.body;
    mockState.stoppedTurnBlocksSend = true;
    rerender();
    expect(result.current.stoppedTurnSendBlock).toContain("MCPJam couldn't confirm whether the last action completed");
    expect(result.current.inputDisabled).toBe(true);
    mockState.authFetch.mockClear();
    await expect(send({ text: "try again" })).resolves.toBe(false);
    await expect(result.current.addToolApprovalResponse({ id: "mjfg1:{}", approved: true })).resolves.toBe(false);
    expect(body).toThrow("MCPJam couldn't confirm whether the last action completed");
    expect(mockState.authFetch).not.toHaveBeenCalled();

    mockState.stoppedTurnBlocksSend = false;
    rerender();
    expect(result.current.stoppedTurnSendBlock).toBeNull();
    expect(result.current.submitBlocked).toBe(false);
    expect(body).not.toThrow();
  });

  it("blocks a fresh chat while another chat's stopped write has an unknown result", async () => {
    mockState.stoppedTurnBlocksSend = false;
    mockState.stoppedTurnInOtherChat = true;
    const { result, rerender } = renderHook(() => useChatSession({
      selectedServers: [],
      hostedContext: { projectId: "project-1", hostId: "host-1", selectedServerIds: [] },
      harnessModelTarget: { harnessId: "codex" },
    }), {
      wrapper: ({ children }) => <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>,
    });
    expect(result.current.stoppedTurnSendBlock).toBe(OTHER_CHAT_UNKNOWN_TURN_NOTICE);
    expect(result.current.submitBlocked).toBe(true);
    mockState.authFetch.mockClear();
    await expect(result.current.sendMessage({ text: "retry the write" })).resolves.toBe(false);
    await expect(result.current.addToolApprovalResponse({ id: "mjfg1:{}", approved: true })).resolves.toBe(false);
    expect(mockState.authFetch).not.toHaveBeenCalled();

    mockState.stoppedTurnBlocksSend = true;
    rerender();
    expect(result.current.stoppedTurnSendBlock).toBe(UNKNOWN_TURN_NOTICE);
    mockState.stoppedTurnBlocksSend = false;
    // A resubscribing read keeps the last known warning.
    mockState.stoppedTurnInOtherChat = undefined;
    rerender();
    expect(result.current.stoppedTurnSendBlock).toBe(OTHER_CHAT_UNKNOWN_TURN_NOTICE);
    mockState.stoppedTurnInOtherChat = false;
    rerender();
    expect(result.current.stoppedTurnSendBlock).toBeNull();
    expect(result.current.submitBlocked).toBe(false);
  });

  it("keeps the known Stop check during an auth pause only for the same member and chat", () => {
    const owner = { projectId: "project-1", chatSessionId: "chat-1", harnessId: "claude-code" } as const;
    const { result, rerender } = renderHook(
      ({ member, subject }: { member?: boolean; subject: string }) =>
        useStoppedTurnSendBlock(owner, member, subject),
      { initialProps: { member: true, subject: "actor" } },
    );
    expect(result.current.reason).toContain("Checking");
    mockState.stoppedTurnBlocksSend = false;
    rerender({ member: true, subject: "actor" });
    expect(result.current.reason).toBeNull();
    mockState.stoppedTurnBlocksSend = undefined;
    rerender({ member: undefined, subject: "actor" });
    expect(result.current.reason).toBeNull();
    rerender({ member: undefined, subject: "different-actor" });
    expect(result.current.reason).toContain("Checking");
  });

  it("keeps the draft when a stopped turn blocks a send during server preparation", async () => {
    mockState.stoppedTurnBlocksSend = false;
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "toast-id");
    onTestFinished(() => toastError.mockRestore());
    let resolveServers!: (value: Array<{ serverId: string }>) => void;
    const ensureServerIds = vi.fn(() => new Promise<Array<{ serverId: string }>>((resolve) => {
      resolveServers = resolve;
    }));
    const { result, rerender } = renderHook(() => useChatSession({
      selectedServers: ["server-1"],
      hostedContext: { projectId: "project-1", hostId: "host-1", selectedServerIds: [], ensureServerIds },
      harnessModelTarget: { harnessId: "claude-code" },
    }), {
      wrapper: ({ children }) => <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>,
    });
    let dispatched!: Promise<boolean>;
    act(() => { dispatched = result.current.sendMessage({ text: "unsent draft" }); });
    expect(ensureServerIds).toHaveBeenCalledWith(["server-1"]);
    mockState.stoppedTurnBlocksSend = true;
    rerender();
    mockState.authFetch.mockClear();
    resolveServers([{ serverId: "server-id-1" }]);
    expect(await act(async () => await dispatched)).toBe(false);
    expect(toastError).toHaveBeenCalledWith(result.current.stoppedTurnSendBlock);
    expect(mockState.authFetch).not.toHaveBeenCalled();
  });

  it("asks nothing for a chat on MCPJam's own agent", () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          hostId: "host-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );
    expect(result.current.harnessBoxPreparation).toBeNull();
    unmount();
  });

  it("does not report a selection resolved before the saved one is read", () => {
    mockState.persistedModelInitialized = false;
    mockState.selectedModelId = null as unknown as string;
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: { projectId: "project-1", selectedServerIds: ["server-id-1"] },
      }),
    );
    expect(result.current.isSelectedModelResolved).toBe(false);
    unmount();
    mockState.persistedModelInitialized = undefined;
    mockState.selectedModelId = "anthropic/claude-haiku-4.5";
  });

  it.each(["anthropic/claude-haiku-4.5", ""])(
    "keeps the saved selection unresolved while policy loads (%s)",
    async (savedId) => {
      mockState.selectedModelId = savedId;
      const { result, rerender, unmount } = renderHook(
        ({ pending }) =>
          useChatSession({
            selectedServers: ["server-1"],
            hostedOrgModelConfig: { providers: [], pending },
          }),
        { initialProps: { pending: true } },
      );
      await waitFor(() => {
        expect(result.current.availableModels.length).toBeGreaterThan(0);
      });
      expect(result.current.availableModels.every((row) => row.disabled)).toBe(true);
      expect(result.current.isSelectedModelResolved).toBe(false);
      expect(mockState.setSelectedModelId).not.toHaveBeenCalled();
      rerender({ pending: false });
      expect(result.current.isSelectedModelResolved).toBe(true);
      unmount();
    },
  );

  it("uses organization provider config to expose BYOK hosted models", async () => {
    mockState.selectedModelId = "gpt-4o-mini";

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedOrgModelConfig: {
          providers: [
            {
              providerKey: "openai",
              enabled: true,
              hasSecret: true,
            },
          ],
        },
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.availableModels.map((model) => model.id)).toContain(
        "gpt-4o-mini",
      );
    });
    expect(result.current.selectedModel.id).toBe("gpt-4o-mini");
    expect(result.current.isMcpJamModel).toBe(false);
    expect(result.current.traceViewsSupported).toBe(true);
    unmount();
  });

  /**
   * A chat whose saved model is hosted Claude Haiku, in an organization that
   * now requires its own keys and offers only its OpenAI connection.
   */
  async function renderStrictOrgChatOnSavedHostedModel() {
    mockState.selectedModelId = "anthropic/claude-haiku-4.5";
    // The real builder drops hosted rows under the policy; this mock stands
    // in for it (the unrestricted lookup still sees the hosted rows).
    const original = vi
      .mocked(buildAvailableModelsFromOrgConfig)
      .getMockImplementation();
    vi.mocked(buildAvailableModelsFromOrgConfig).mockImplementation(
      (config?: { aiKeyPolicy?: { requireOrgKeys: boolean } }) =>
        config?.aiKeyPolicy?.requireOrgKeys
          ? [{ ...orgOpenAiModel, hosted: false }]
          : [orgOpenAiModel, allowedHostedModel, allowedOpenAiModel, guestModel],
    );
    onTestFinished(() => {
      vi.mocked(buildAvailableModelsFromOrgConfig).mockImplementation(
        original!,
      );
    });

    const rendered = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedOrgModelConfig: {
          providers: [
            {
              id: "conn_openai",
              providerKey: "openai",
              enabled: true,
              hasSecret: true,
              policyEligibility: { eligible: true },
            },
          ],
          aiKeyPolicy: { requireOrgKeys: true, revision: 1 },
        },
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(String(rendered.result.current.selectedModel.id)).toBe(
        "anthropic/claude-haiku-4.5",
      );
    });
    return rendered;
  }

  it("keeps a saved hosted model selected, locked, once the org requires its own keys", async () => {
    const { result, unmount } = await renderStrictOrgChatOnSavedHostedModel();
    expect(result.current.selectedModel).toMatchObject({
      disabled: true,
      disabledReason: "Choose a model from an organization provider.",
    });
    expect(
      result.current.availableModels.some(
        (model) => model.hosted === true && !model.disabled,
      ),
    ).toBe(false);
    // It never sends: a personal key in local mode has no server-side check.
    expect(result.current.submitBlocked).toBe(true);
    unmount();
  });

  it("refuses to send on a disallowed saved model outside the composer too", async () => {
    const { result, unmount } = await renderStrictOrgChatOnSavedHostedModel();
    const toastError = vi
      .spyOn(toast, "error")
      .mockImplementation(() => "toast-id");
    onTestFinished(() => toastError.mockRestore());
    mockState.authFetch.mockClear();

    // Retry, the eval handoff and widget follow-ups call `sendMessage`
    // directly, never through `submitBlocked`. The refusal is synchronous, so
    // nothing here waits on the hook's own async work.
    let sent!: Promise<boolean>;
    act(() => {
      sent = result.current.sendMessage({ text: "try again" });
    });

    expect(toastError).toHaveBeenCalledWith(
      "Choose a model from an organization provider.",
    );
    await expect(sent).resolves.toBe(false);
    expect(mockState.authFetch).not.toHaveBeenCalled();
    unmount();
  });

  it("blocks sending with no organization model at all instead of crashing", async () => {
    mockState.selectedModelId = "";
    const original = vi
      .mocked(buildAvailableModelsFromOrgConfig)
      .getMockImplementation();
    vi.mocked(buildAvailableModelsFromOrgConfig).mockImplementation(() => []);
    onTestFinished(() => {
      vi.mocked(buildAvailableModelsFromOrgConfig).mockImplementation(
        original!,
      );
    });

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedOrgModelConfig: {
          providers: [],
          aiKeyPolicy: { requireOrgKeys: true, revision: 1 },
        },
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.availableModels).toEqual([]);
    });
    expect(result.current.selectedModel).toMatchObject({
      name: "No model available",
      disabled: true,
    });
    expect(result.current.submitBlocked).toBe(true);
    expect(result.current.isSelectedModelResolved).toBe(false);
    unmount();
  });

  it("locks every row and blocks sending while the org's AI settings load", async () => {
    mockState.selectedModelId = "";

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedOrgModelConfig: { providers: [], pending: true },
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.availableModels.length).toBeGreaterThan(0);
    });
    expect(result.current.availableModels.every((model) => model.disabled)).toBe(
      true,
    );
    expect(result.current.submitBlocked).toBe(true);
    expect(result.current.isSelectedModelResolved).toBe(false);
    unmount();
  });

  it("preserves the conversation on equivalent JWT refresh and resets on changed authority", async () => {
    const claims = { iss: "https://auth.example", sub: "disposable-user", org_id: "org", exp: 100, iat: 1, jti: "first" };
    const token = (value: Record<string, unknown>) => `e30.${btoa(JSON.stringify(value)).replaceAll("=", "")}.signature`;
    mockState.getAccessToken = vi.fn(async () => token(claims));
    vi.mocked(generateId).mockReturnValueOnce("original-thread").mockReturnValue("changed-thread");
    const onReset = vi.fn();
    const { result, rerender } = renderHook(() => useChatSession({ selectedServers: [], hostedContext: { projectId: "project", hostId: "client", selectedServerIds: [] }, onReset }));
    await waitFor(() => expect(result.current.isSessionBootstrapComplete).toBe(true));
    mockState.setMessages.mockClear();
    onReset.mockClear();
    mockState.getAccessToken = vi.fn(async () => token({ ...claims, exp: 200, iat: 101, jti: "refreshed" }));
    rerender();
    await waitFor(() => expect(result.current.authHeaders?.Authorization).toContain(token({ ...claims, exp: 200, iat: 101, jti: "refreshed" })));
    expect(result.current.chatSessionId).toBe("original-thread");
    expect(mockState.setMessages).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    mockState.getAccessToken = vi.fn(async () => token({ ...claims, sub: "another-user" }));
    rerender();
    await waitFor(() => expect(result.current.chatSessionId).toBe("changed-thread"));
    expect(onReset).toHaveBeenCalledWith("auth-bootstrap");
  });

  it("resets the thread when the hosted scope changes under the same auth header", async () => {
    vi.mocked(generateId)
      .mockImplementationOnce(() => "chat-session-id")
      .mockImplementation(() => "chat-session-id-2");
    const onReset = vi.fn();

    const { result, rerender } = renderHook(
      ({
        hostedContext,
      }: {
        hostedContext: {
          projectId: string;
          selectedServerIds: string[];
          scenarioId: string;
          accessVersion: number;
        };
      }) =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext,
          onReset,
        }),
      {
        initialProps: {
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: ["server-id-1"],
            scenarioId: "cbx_1",
            accessVersion: 1,
          },
        },
      },
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });

    expect(result.current.chatSessionId).toBe("chat-session-id");

    mockState.setMessages.mockClear();
    onReset.mockClear();

    rerender({
      hostedContext: {
        projectId: "project-2",
        selectedServerIds: ["server-id-2"],
        scenarioId: "cbx_2",
        accessVersion: 1,
      },
    });

    await waitFor(() => {
      expect(result.current.chatSessionId).toBe("chat-session-id-2");
    });

    expect(mockState.setMessages).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledWith("auth-bootstrap");
  });

  it("restores a saved host before hydrating, so its scope reset cannot erase the reopened session", async () => {
    const onReset = vi.fn();
    const { result } = renderHook(() => {
      const [hostId, setHostId] = useState<string | null>("host-a");
      const chat = useChatSession({
        selectedServers: [],
        hostedContext: {
          projectId: "project-1",
          hostId: hostId ?? undefined,
          selectedServerIds: [],
        },
        onReset,
      });
      const restoration = useConversationTargetRestoration({
        projectId: "project-1",
        composer: { kind: "host", hostId },
        settled: chat.isSessionBootstrapComplete,
        hostsLoading: false,
        hostIds: ["host-a", "host-b"],
        environmentsEnabled: false,
        selectHost: setHostId,
        selectEnvironment: () => {},
        clearEnvironment: () => {},
      });
      return { chat, restoration, hostId };
    });
    await waitFor(() =>
      expect(result.current.chat.isSessionBootstrapComplete).toBe(true),
    );
    onReset.mockClear();
    let resumed!: Promise<void>;
    act(() => {
      resumed = result.current.restoration
        .restoreTarget({ kind: "host", hostId: "host-b" }, () => true)
        .then(async (apply) => {
          expect(apply).toBe(true);
          await result.current.chat.loadChatSession({
            chatSessionId: "saved-chat",
            messagesBlobUrl: null,
            version: 3,
          });
        });
    });
    await waitFor(() =>
      expect(result.current.chat.chatSessionId).toBe("saved-chat"),
    );
    await resumed;
    expect(result.current.hostId).toBe("host-b");
    expect(result.current.chat.chatSessionId).toBe("saved-chat");
    expect(result.current.chat.resumedVersion).toBe(3);
    expect(onReset.mock.calls.map(([reason]) => reason)).toEqual([
      "auth-bootstrap",
      "hydrate",
    ]);
    expect(onReset.mock.calls[0]).toEqual([
      "auth-bootstrap",
      { from: "host-a", to: "host-b" },
    ]);
  });

  it("marks session bootstrap complete only after auth setup finishes", async () => {
    let resolveAccessToken: (value: string) => void = () => {};
    mockState.getAccessToken.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveAccessToken = resolve;
        }),
    );

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    expect(result.current.isSessionBootstrapComplete).toBe(false);

    resolveAccessToken("access-token");

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });
  });

  it("uses the latest hosted selectedServerIds on the next send without changing chatSessionId", async () => {
    const { result, rerender } = renderHook(
      ({
        selectedServers,
        hostedSelectedServerIds,
      }: {
        selectedServers: string[];
        hostedSelectedServerIds: string[];
      }) =>
        useChatSession({
          selectedServers,
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: hostedSelectedServerIds,
          },
        }),
      {
        initialProps: {
          selectedServers: ["server-1"],
          hostedSelectedServerIds: ["server-id-1"],
        },
      },
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });

    const initialChatSessionId = result.current.chatSessionId;
    mockState.authFetch.mockClear();

    act(() => {
      result.current.sendMessage({ text: "first" });
    });

    await waitFor(() => {
      expect(mockState.authFetch).toHaveBeenCalledTimes(1);
    });

    expect(
      JSON.parse(
        String(
          (
            mockState.authFetch.mock.calls.at(-1)?.[1] as
              RequestInit | undefined
          )?.body ?? "{}",
        ),
      ),
    ).toMatchObject({
      chatSessionId: initialChatSessionId,
      selectedServerIds: ["server-id-1"],
    });

    rerender({
      selectedServers: ["server-2"],
      hostedSelectedServerIds: ["server-id-2"],
    });

    expect(result.current.chatSessionId).toBe(initialChatSessionId);

    act(() => {
      result.current.sendMessage({ text: "second" });
    });

    await waitFor(() => {
      expect(mockState.authFetch).toHaveBeenCalledTimes(2);
    });

    expect(
      JSON.parse(
        String(
          (
            mockState.authFetch.mock.calls.at(-1)?.[1] as
              RequestInit | undefined
          )?.body ?? "{}",
        ),
      ),
    ).toMatchObject({
      chatSessionId: initialChatSessionId,
      selectedServerIds: ["server-id-2"],
    });
  });

  it("writes prompt turns only after a send is admitted", async () => {
    let resolvePreflight!: (value: Array<{ serverId: string }>) => void;
    const ensureServerIds = vi.fn(
      () =>
        new Promise<Array<{ serverId: string }>>((resolve) => {
          resolvePreflight = resolve;
        }),
    );
    const skillTurn = {
      id: "skill-context-1",
      role: "user" as const,
      parts: [{ type: "text" as const, text: "skill body" }],
    };
    let admitted = true;

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-a"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          ensureServerIds,
        },
      }),
    );

    mockState.setMessages.mockClear();
    mockState.authFetch.mockClear();
    let sendPromise: Promise<boolean> | undefined;
    act(() => {
      sendPromise = result.current.sendMessage({
        text: "hi",
        prependMessages: [skillTurn],
        isCurrent: () => admitted,
      });
    });
    expect(ensureServerIds).toHaveBeenCalledTimes(1);
    expect(mockState.setMessages).not.toHaveBeenCalled();

    admitted = false;
    resolvePreflight([{ serverId: "id-a" }]);
    const refused = await act(async () => await sendPromise);
    expect(refused).toBe(false);
    expect(mockState.setMessages).not.toHaveBeenCalled();
    expect(mockState.authFetch).not.toHaveBeenCalled();

    admitted = true;
    let resolveAgain!: (value: Array<{ serverId: string }>) => void;
    ensureServerIds.mockImplementationOnce(
      () =>
        new Promise<Array<{ serverId: string }>>((resolve) => {
          resolveAgain = resolve;
        }),
    );
    act(() => {
      sendPromise = result.current.sendMessage({
        text: "hi",
        prependMessages: [skillTurn],
        isCurrent: () => admitted,
      });
    });
    resolveAgain([{ serverId: "id-a" }]);
    const sent = await act(async () => await sendPromise);
    expect(sent).toBe(true);
    const written = mockState.setMessages.mock.calls.map(([update]) =>
      typeof update === "function" ? update([]) : update,
    );
    expect(written).toContainEqual([skillTurn]);
  });

  it("fails closed when the server selection changes mid-preflight", async () => {
    let resolvePreflight!: (value: Array<{ serverId: string }>) => void;
    const ensureServerIds = vi.fn(
      () =>
        new Promise<Array<{ serverId: string }>>((resolve) => {
          resolvePreflight = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ selectedServers }: { selectedServers: string[] }) =>
        useChatSession({
          selectedServers,
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: [],
            ensureServerIds,
          },
        }),
      { initialProps: { selectedServers: ["server-a", "server-b"] } },
    );

    mockState.authFetch.mockClear();

    // Send starts: the async preflight is now in flight for [server-a, server-b].
    let sendPromise: Promise<boolean> | undefined;
    act(() => {
      sendPromise = result.current.sendMessage({ text: "hi" });
    });
    expect(ensureServerIds).toHaveBeenCalledWith(["server-a", "server-b"]);

    // Selection changes BEFORE the preflight resolves.
    rerender({ selectedServers: ["server-a"] });

    resolvePreflight([{ serverId: "id-a" }, { serverId: "id-b" }]);
    const dispatched = await act(async () => await sendPromise);

    // Ids resolved for the old selection never run under the new one.
    expect(dispatched).toBe(false);
    expect(mockState.authFetch).not.toHaveBeenCalled();
  });

  it.each(["session", "saved config"])("fails closed when %s changes during preparation", async (change) => {
    vi.mocked(generateId)
      .mockImplementationOnce(() => "chat-session-id")
      .mockImplementation(() => "chat-session-id-2");

    let resolvePreflight!: (value: Array<{ serverId: string }>) => void;
    const ensureServerIds = vi.fn(
      () =>
        new Promise<Array<{ serverId: string }>>((resolve) => {
          resolvePreflight = resolve;
        }),
    );

    const { result, rerender } = renderHook(({ systemPrompt }) =>
      useChatSession({
        selectedServers: ["server-a"],
        savedClientConfig: {
          id: "config-a", schemaVersion: 2, hostStyle: "claude",
          modelId: guestModel.id, systemPrompt, temperature: 0.7,
          requireToolApproval: false, serverIds: [], optionalServerIds: [],
          connectionDefaults: {}, clientCapabilities: {}, hostContext: {},
        },
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          ensureServerIds,
        },
      }),
      { initialProps: { systemPrompt: "First prompt" } },
    );

    mockState.authFetch.mockClear();

    let sendPromise: Promise<boolean> | undefined;
    act(() => {
      sendPromise = result.current.sendMessage({ text: "hi" });
    });
    expect(ensureServerIds).toHaveBeenCalledWith(["server-a"]);

    if (change === "session") {
      act(() => result.current.resetChat());
      expect(result.current.chatSessionId).toBe("chat-session-id-2");
    } else {
      rerender({ systemPrompt: "Changed prompt" });
    }

    resolvePreflight([{ serverId: "id-a" }]);
    const dispatched = await act(async () => await sendPromise);

    expect(dispatched).toBe(false);
    expect(mockState.authFetch).not.toHaveBeenCalled();
  });

  it("keeps a sent turn's continuation valid when the server selection changes", async () => {
    const { result, rerender } = renderHook(
      ({ selectedServers, selectedServerIds }) =>
        useChatSession({
          selectedServers,
          hostedContext: { projectId: "project-1", selectedServerIds },
        }),
      {
        initialProps: {
          selectedServers: ["server-a"],
          selectedServerIds: ["id-a"],
        },
      },
    );
    await act(async () => {
      await result.current.sendMessage({ text: "hi" });
    });

    // A server reconnecting or joining changes the selection while an
    // approval is pending; the approval's request must still build.
    rerender({
      selectedServers: ["server-a", "server-b"],
      selectedServerIds: ["id-a", "id-b"],
    });

    expect(() => lastTransportOptions.body()).not.toThrow();
  });

  it("builds a continuation on the ids its send resolved", async () => {
    const ensureServerIds = vi.fn(async (names: string[]) =>
      names.map((name) => ({ serverId: `id-${name}` })),
    );
    const { result, rerender } = renderHook(
      ({ selectedServers }) =>
        useChatSession({
          selectedServers,
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: [],
            ensureServerIds,
          },
        }),
      { initialProps: { selectedServers: ["adhoc-server"] } },
    );
    await act(async () => {
      await result.current.sendMessage({ text: "hi" });
    });

    // The approval's request runs before the saved id reaches this selection.
    expect(lastTransportOptions.body()).toMatchObject({
      selectedServerIds: ["id-adhoc-server"],
      selectedServerNames: ["adhoc-server"],
    });

    // A different selection was never resolved, so it still needs saving.
    rerender({ selectedServers: ["adhoc-server", "other-server"] });
    expect(() => lastTransportOptions.body()).toThrow(
      "Save the selected servers before sending this message.",
    );
  });

  it("builds a scenario request whose servers come from the scenario", async () => {
    lastTransportOptions = undefined;
    renderHook(() =>
      useChatSession({
        selectedServers: ["server-a"],
        hostedContext: {
          projectId: "project-1",
          scenarioId: "scenario-1",
          accessVersion: 1,
          selectedServerIds: [],
        },
      }),
    );
    await waitFor(() => expect(lastTransportOptions).toBeDefined());

    expect(() => lastTransportOptions.body()).not.toThrow();
  });

  it("sends a scenario message whose servers have no ids here", async () => {
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-a"],
        hostedContext: {
          projectId: "project-1",
          scenarioId: "scenario-1",
          accessVersion: 1,
          selectedServerIds: [],
        },
      }),
    );
    mockState.authFetch.mockClear();

    let dispatched: boolean | undefined;
    await act(async () => {
      dispatched = await result.current.sendMessage({ text: "hi" });
    });

    expect(dispatched).toBe(true);
    expect(mockState.authFetch).toHaveBeenCalled();
  });

  it("does not block submit on unresolved server ids when a send-time resolver is provided", async () => {
    const ensureServerIds = vi.fn(async (names: string[]) =>
      names.map((name) => ({ serverId: `id-${name}` })),
    );
    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["adhoc-server"],
        hostedContext: {
          projectId: "project-1",
          // Ad-hoc/App servers have no pre-resolved Convex ids — the
          // sendMessage preflight is what persists them.
          selectedServerIds: [],
          ensureServerIds,
        },
      }),
    );
    await waitFor(() => {
      expect(result.current.inputDisabled).toBe(false);
    });
  });

  it("ingests hosted rpc logs from chat error responses", async () => {
    mockState.authFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "INTERNAL_ERROR",
          message: "chat failed",
          _rpcLogs: [
            {
              serverId: "server-id-1",
              serverName: "server-1",
              direction: "send",
              timestamp: "2026-04-10T12:00:00.000Z",
              message: {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/list",
              },
            },
          ],
        }),
        {
          status: 500,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const { result } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });

    act(() => {
      result.current.sendMessage({ text: "hello" });
    });

    await waitFor(() => {
      expect(useTrafficLogStore.getState().mcpServerItems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            serverId: "server-id-1",
            serverName: "server-1",
            method: "tools/list",
          }),
        ]),
      );
    });
  });

  it("ingests hosted rpc log data parts from the chat stream", async () => {
    renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    act(() => {
      mockState.latestOnData?.({
        type: "data-rpc-log",
        data: {
          serverId: "server-id-1",
          serverName: "server-1",
          direction: "receive",
          timestamp: "2026-04-10T12:00:00.000Z",
          message: {
            jsonrpc: "2.0",
            id: 1,
            result: { tools: [] },
          },
        },
      });
    });

    expect(useTrafficLogStore.getState().mcpServerItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          serverId: "server-id-1",
          serverName: "server-1",
          direction: "RECEIVE",
          method: "result",
        }),
      ]),
    );
  });

  it("leaves all hosted models enabled for anonymous hosted viewers (guests un-gated)", async () => {
    mockState.convexAuth.isAuthenticated = false;
    mockState.getAccessToken.mockRejectedValue(new Error("LoginRequiredError"));

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.disableForAuthentication).toBe(false);
    });

    expect(result.current.availableModels.map((model) => model.id)).toEqual([
      "anthropic/claude-opus-4.6",
      "google/gemini-3.1-pro-preview",
      "openai/gpt-5.4-pro",
      "qwen/qwen3.6-plus",
      "openai/gpt-4o-mini",
      "anthropic/claude-haiku-4.5",
    ]);
    // Guests are no longer model-curated: NO hosted model is locked with the
    // "Sign in" reason. Anonymous hosted users are still funnelled to sign in
    // by the input-level disableForAuthentication gate, not per-model locks.
    for (const model of result.current.availableModels) {
      expect(model.disabled).toBeUndefined();
    }
    unmount();
  });

  it("keeps a formerly-gated persisted model selected for an anonymous hosted viewer", async () => {
    mockState.convexAuth.isAuthenticated = false;
    mockState.getAccessToken.mockRejectedValue(new Error("LoginRequiredError"));
    mockState.selectedModelId = "google/gemini-3.1-pro-preview";

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.disableForAuthentication).toBe(false);
    });

    // No longer gated → the persisted model stays selected (no fallback).
    expect(result.current.selectedModel.id).toBe(
      "google/gemini-3.1-pro-preview",
    );
    unmount();
  });
  it("treats anonymous shared-chat viewers as guest users", async () => {
    mockState.convexAuth.isAuthenticated = false;
    mockState.getAccessToken.mockRejectedValue(new Error("LoginRequiredError"));

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.disableForAuthentication).toBe(false);
    });

    // Every hosted model is now enabled for a guest shared-chat viewer.
    expect(
      result.current.availableModels
        .filter((model) => !model.disabled)
        .map((model) => model.id),
    ).toEqual([
      "anthropic/claude-opus-4.6",
      "google/gemini-3.1-pro-preview",
      "openai/gpt-5.4-pro",
      "qwen/qwen3.6-plus",
      "openai/gpt-4o-mini",
      "anthropic/claude-haiku-4.5",
    ]);
    expect(result.current.isAuthReady).toBe(true);
    unmount();
  });

  it("passes persisted widget snapshot tool call ids to the capture hook after loading history", async () => {
    mockState.useSharedChatWidgetCapture.mockClear();
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });

    await result.current.loadChatSession({
      chatSessionId: "history-session-1",
      messagesBlobUrl: null,
      version: 3,
      widgetSnapshots: [
        {
          toolCallId: "tool-call-1",
          toolName: "search",
          serverId: "server-id-1",
          uiType: "mcp-apps",
          widgetCsp: null,
          widgetPermissions: null,
          widgetPermissive: false,
          prefersBorder: false,
        },
      ],
    });

    await waitFor(() => {
      expect(mockState.useSharedChatWidgetCapture).toHaveBeenLastCalledWith(
        expect.objectContaining({
          chatSessionId: "history-session-1",
          persistedSnapshotToolCallIds: ["tool-call-1"],
        }),
      );
    });

    unmount();
  });

  it("hydrates persisted widget snapshot tool output for replayed widgets", async () => {
    const toolOutput = {
      content: [{ type: "text", text: "rendered" }],
      structuredContent: { checkpointId: "checkpoint-1" },
      _meta: {
        ui: { resourceUri: "ui://excalidraw/mcp-app.html" },
        _serverId: "server-id-1",
      },
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(toolOutput), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });

    await result.current.loadChatSession({
      chatSessionId: "history-session-2",
      messagesBlobUrl: null,
      version: 4,
      widgetSnapshots: [
        {
          toolCallId: "tool-call-1",
          toolName: "create_view",
          serverId: "server-id-1",
          uiType: "mcp-apps",
          resourceUri: "ui://excalidraw/mcp-app.html",
          widgetCsp: null,
          widgetPermissions: null,
          widgetPermissive: false,
          prefersBorder: false,
          toolOutputUrl: "https://storage.example.com/tool-output.json",
        },
      ],
    });

    await waitFor(() => {
      expect(
        result.current.restoredToolRenderOverrides["tool-call-1"]?.toolOutput,
      ).toEqual(toolOutput);
      expect(
        result.current.restoredToolRenderOverrides["tool-call-1"]?.restoredChat,
      ).toBe(true);
    });

    fetchSpy.mockRestore();
    unmount();
  });

  it("sets liveFetchPreferred for mcp-apps revisits but leaves openai-apps on the cached path", async () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.isSessionBootstrapComplete).toBe(true);
    });

    await result.current.loadChatSession({
      chatSessionId: "history-session-revisit",
      messagesBlobUrl: null,
      version: 5,
      widgetSnapshots: [
        {
          toolCallId: "tool-call-mcp",
          toolName: "create_view",
          serverId: "server-id-1",
          uiType: "mcp-apps",
          resourceUri: "ui://excalidraw/mcp-app.html",
          widgetCsp: null,
          widgetPermissions: null,
          widgetPermissive: false,
          prefersBorder: false,
          widgetHtmlUrl: "https://storage.example.com/mcp-widget.html",
        },
        {
          toolCallId: "tool-call-openai",
          toolName: "show_pizzeria",
          serverId: "server-id-1",
          uiType: "openai-apps",
          widgetCsp: null,
          widgetPermissions: null,
          widgetPermissive: false,
          prefersBorder: false,
          widgetHtmlUrl: "https://storage.example.com/openai-widget.html",
        },
      ],
    });

    await waitFor(() => {
      const mcp = result.current.restoredToolRenderOverrides["tool-call-mcp"];
      const openai =
        result.current.restoredToolRenderOverrides["tool-call-openai"];
      expect(mcp).toBeDefined();
      expect(openai).toBeDefined();
      // MCP Apps revisit: live-first with cached fallback. Cached URL is
      // preserved so the renderer can fall back if the server is no longer
      // connected.
      expect(mcp?.liveFetchPreferred).toBe(true);
      expect(mcp?.cachedWidgetHtmlUrl).toBe(
        "https://storage.example.com/mcp-widget.html",
      );
      // OpenAI Apps revisit: cached path only (cannot live-fetch
      // `outputTemplate = "__cached__"`).
      expect(openai?.liveFetchPreferred).toBe(false);
      expect(openai?.cachedWidgetHtmlUrl).toBe(
        "https://storage.example.com/openai-widget.html",
      );
      expect(openai?.isOffline).toBe(true);
    });

    unmount();
  });

  it("keeps even gated hosted models available for authenticated viewers", async () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          scenarioId: "cbx_test",
          accessVersion: 1,
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.availableModels.map((model) => model.id)).toContain(
        "openai/gpt-5.4-pro",
      );
    });
    expect(
      result.current.availableModels.find(
        (model) => model.id === "openai/gpt-5.4-pro",
      )?.disabled,
    ).toBeUndefined();
    unmount();
  });
});

// ── Project Environments — Phase 2.3 (request serialization) ────────────────
//
// The wire contract these cover is not "an extra optional field". It is a
// closed union that `normalizeExecutionTarget` REJECTS ambiguity in, plus an
// override envelope whose absent / `[]` distinction is load-bearing all the way
// to the backend resolver. Both are exactly the kind of thing that regresses
// silently — a body that still carries `hostId` 400s, and a body that always
// carries `environmentOverrides` would pin the environment's own set as if the
// user had chosen it.
describe("useChatSession — environment execution target", () => {
  const environmentContext = {
    projectId: "project-1",
    selectedServerIds: ["server-id-1"],
    requiresWebChatApi: true,
    executionTarget: { kind: "environment" as const, environmentId: "env_1" },
  };

  it("sends executionTarget and NEVER a legacy hostId alongside it", () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: environmentContext,
      }),
    );

    const body = lastTransportOptions.body();
    expect(body).toMatchObject({
      executionTarget: { kind: "environment", environmentId: "env_1" },
    });
    // `hostId` + `executionTarget` is a 400, not a precedence question.
    expect(body).not.toHaveProperty("hostId");
    unmount();
  });

  it("omits environmentOverrides entirely before the user overrides anything", () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: environmentContext,
      }),
    );

    // Absent ⇒ "resolve the environment's own server set". Sending an envelope
    // here would freeze whatever the set happened to be at page load.
    expect(lastTransportOptions.body()).not.toHaveProperty(
      "environmentOverrides",
    );
    unmount();
  });

  it("sends an EMPTY explicit override as an override, not as absence", () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          ...environmentContext,
          environmentOverrides: { serverIds: [] },
        },
      }),
    );

    // `[]` means "run this turn with no MCP servers" and must survive the trip.
    expect(lastTransportOptions.body()).toMatchObject({
      environmentOverrides: { serverIds: [] },
    });
    unmount();
  });

  it("forwards an explicit narrowing by id", () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          ...environmentContext,
          environmentOverrides: { serverIds: ["srv_a", "srv_b"] },
        },
      }),
    );

    expect(lastTransportOptions.body()).toMatchObject({
      environmentOverrides: { serverIds: ["srv_a", "srv_b"] },
    });
    unmount();
  });

  it("never runs the name→id persistence preflight for an environment turn", async () => {
    // Environment servers already carry authoritative Convex ids, and
    // plugin-contributed ones are deliberately hidden from
    // `servers:getProjectServers` — resolving them BY NAME would fail outright
    // or persist a shadow copy that bypasses plugin lifecycle semantics.
    const ensureServerIds = vi.fn(async () => [
      { serverName: "server-1", serverId: "server-id-1" },
    ]);
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: { ...environmentContext, ensureServerIds },
      }),
    );

    await act(async () => {
      await result.current.sendMessage("hello");
    });

    expect(ensureServerIds).not.toHaveBeenCalled();
    unmount();
  });

  it("does not gate submit on browser-resolved server ids", async () => {
    // The hosted environment path is server-connected: the backend resolves and
    // connects the set. Requiring one browser-known id per selected server would
    // never open for a plugin-contributed environment.
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1", "hidden-plugin-server"],
        hostedContext: { ...environmentContext, selectedServerIds: [] },
      }),
    );

    await waitFor(() => expect(result.current.submitBlocked).toBe(false));

    // Control: the same shape WITHOUT an environment target stays blocked,
    // because that path really does need one Convex id per selected server.
    const hostMode = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1", "hidden-plugin-server"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: [],
          requiresWebChatApi: true,
          hostId: "host_1",
        },
      }),
    );
    expect(hostMode.result.current.submitBlocked).toBe(true);
    hostMode.unmount();
    unmount();
  });

  it("caches the harness workdir under the PRESENTATION host, not the project fallback", () => {
    // An environment target carries no `hostId` on the wire (the server
    // re-resolves the host from the environment), so the workdir cache used to
    // land under the project key — while the Playground Shell reads it by the
    // environment's resolved host id. The terminal then opened at the box home
    // instead of inside the harness session directory.
    useHarnessWorkdirStore.setState({ byKey: {} });
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          ...environmentContext,
          presentationHostId: "host_env",
        },
      }),
    );

    act(() => {
      mockState.latestOnData?.({
        type: "data-harness-session",
        data: { workdir: "/home/user/claude-code-abc" },
      });
    });

    // `h:<hostId>` is the store's own key shape, and the rail reads it with the
    // previewed host id — which in environment mode IS the environment's host.
    expect(useHarnessWorkdirStore.getState().byKey["h:host_env"]).toBe(
      "/home/user/claude-code-abc",
    );
    unmount();
  });

  it("says a replaced computer reset the session, without guessing why", () => {
    // `sandbox-replaced` fires for an idle timeout, the box's max age, a
    // changed environment or secrets, and a first turn after deploy alike, so
    // the copy names none of them.
    const info = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: environmentContext,
      }),
    );

    act(() => {
      mockState.latestOnData?.({
        type: "data-harness-reset",
        data: { reason: "sandbox-replaced" },
      });
    });

    expect(info).toHaveBeenCalledWith(
      "Started a new session — this conversation's computer was replaced, so earlier context isn't available.",
    );
    info.mockRestore();
    unmount();
  });

  it("says a restored session kept the conversation but not the files", () => {
    const info = vi.spyOn(toast, "info").mockImplementation(() => "toast-id");
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: environmentContext,
      }),
    );

    act(() => {
      mockState.latestOnData?.({
        type: "data-harness-reset",
        data: { reason: "sandbox-restored" },
      });
    });

    expect(info).toHaveBeenCalledWith(
      "This conversation's computer was replaced. The agent still has the conversation, but files from earlier turns are gone.",
    );
    info.mockRestore();
    unmount();
  });

  it("aborts a send whose target changed while the name→id preflight was in flight", async () => {
    // The preflight is async and the transport body is built from the LATEST
    // props when the request finally goes out. A message composed against a
    // host would otherwise resume into the environment the user just selected
    // and run against a different bundle entirely.
    let resolvePreflight!: (value: Array<{ serverId: string }>) => void;
    const ensureServerIds = vi.fn(
      () =>
        new Promise<Array<{ serverId: string }>>((resolve) => {
          resolvePreflight = resolve;
        }),
    );

    const { result, rerender, unmount } = renderHook(
      ({ inEnvironment }: { inEnvironment: boolean }) =>
        useChatSession({
          selectedServers: ["server-a"],
          hostedContext: inEnvironment
            ? environmentContext
            : {
                projectId: "project-1",
                selectedServerIds: [],
                requiresWebChatApi: true,
                hostId: "host_1",
                ensureServerIds,
              },
        }),
      { initialProps: { inEnvironment: false } },
    );
    mockState.authFetch.mockClear();

    let sendPromise: Promise<void> | undefined;
    act(() => {
      sendPromise = result.current.sendMessage({ text: "hi" });
    });
    expect(ensureServerIds).toHaveBeenCalledWith(["server-a"]);

    // The user switches to an environment before the preflight settles.
    rerender({ inEnvironment: true });
    resolvePreflight([{ serverId: "id-a" }]);
    await act(async () => {
      await sendPromise;
    });

    // Fail CLOSED: nothing goes out. The user resends against the target they
    // can actually see.
    expect(mockState.authFetch).not.toHaveBeenCalled();
    unmount();
  });

  describe("scenario access recovery", () => {
    const TURN_URL = "/api/web/chat-v2";

    function turnInit(accessVersion: number) {
      return {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scenarioId: "cbx_recover",
          accessVersion,
          messages: [{ role: "user", content: "hi" }],
        }),
      } satisfies RequestInit;
    }

    function accessErrorResponse(code: string, status: number) {
      return new Response(JSON.stringify({ code, message: "no" }), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }

    function renderScenario(hostedOverrides: Record<string, unknown>) {
      return renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: ["server-id-1"],
            scenarioId: "cbx_recover",
            accessVersion: 1,
            requiresWebChatApi: true,
            ...hostedOverrides,
          },
        }),
      );
    }

    /** The transport's fetch IS chatFetch — call it directly. */
    function chatFetch() {
      return lastTransportOptions.fetch as (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>;
    }

    it("recovers from a 409 stale turn and replays it with the fresh accessVersion", async () => {
      const refreshAccessSession = vi
        .fn()
        .mockResolvedValue({ ok: true, accessVersion: 12 });
      const onAccessRevoked = vi.fn();
      const { unmount } = renderScenario({
        refreshAccessSession,
        onAccessRevoked,
      });

      mockState.authFetch
        .mockResolvedValueOnce(
          accessErrorResponse("SCENARIO_ACCESS_STALE", 409),
        )
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const response = await chatFetch()(TURN_URL, turnInit(1));

      expect(response.status).toBe(200);
      expect(refreshAccessSession).toHaveBeenCalledTimes(1);
      expect(mockState.authFetch).toHaveBeenCalledTimes(2);

      // The replay is byte-identical except for the field that went stale.
      const replayInit = mockState.authFetch.mock.calls[1][1] as RequestInit;
      expect(JSON.parse(replayInit.body as string)).toEqual({
        scenarioId: "cbx_recover",
        accessVersion: 12,
        messages: [{ role: "user", content: "hi" }],
      });
      expect(onAccessRevoked).not.toHaveBeenCalled();
      unmount();
    });

    it("recovers from a direct denial too — /redeem re-mints the link grant", async () => {
      const refreshAccessSession = vi
        .fn()
        .mockResolvedValue({ ok: true, accessVersion: 3 });
      const { unmount } = renderScenario({ refreshAccessSession });

      mockState.authFetch
        .mockResolvedValueOnce(
          accessErrorResponse("SCENARIO_ACCESS_DENIED", 403),
        )
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const response = await chatFetch()(TURN_URL, turnInit(1));

      expect(response.status).toBe(200);
      expect(refreshAccessSession).toHaveBeenCalledTimes(1);
      unmount();
    });

    it.each([false, true])(
      "keeps an OAuth challenge out of study-access recovery (after recovery: %s)",
      async (afterRecovery) => {
        const refreshAccessSession = vi
          .fn()
          .mockResolvedValue({ ok: true, accessVersion: 2 });
        const onAccessRevoked = vi.fn();
        const { unmount } = renderScenario({
          refreshAccessSession,
          onAccessRevoked,
        });
        const challenge = {
          code: "UNAUTHORIZED",
          message: 'Server "Asana" requires authorization.',
          details: { oauthRequired: true, serverId: "server-id-1" },
        };
        const response = new Response(JSON.stringify(challenge), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
        if (afterRecovery) {
          mockState.authFetch.mockResolvedValueOnce(
            accessErrorResponse("SCENARIO_ACCESS_STALE", 409),
          );
        }
        mockState.authFetch.mockResolvedValue(response);

        const result = await chatFetch()(TURN_URL, turnInit(1));

        expect(result).toBe(response);
        await expect(result.json()).resolves.toEqual(challenge);
        expect(refreshAccessSession).toHaveBeenCalledTimes(afterRecovery ? 1 : 0);
        expect(mockState.authFetch).toHaveBeenCalledTimes(afterRecovery ? 2 : 1);
        expect(onAccessRevoked).not.toHaveBeenCalled();
        unmount();
      },
    );

    it("never recovers twice — a replay that also fails is final", async () => {
      const refreshAccessSession = vi
        .fn()
        .mockResolvedValue({ ok: true, accessVersion: 2 });
      const onAccessRevoked = vi.fn();
      const { unmount } = renderScenario({
        refreshAccessSession,
        onAccessRevoked,
      });

      mockState.authFetch
        .mockResolvedValueOnce(
          accessErrorResponse("SCENARIO_ACCESS_STALE", 409),
        )
        .mockResolvedValueOnce(
          accessErrorResponse("SCENARIO_ACCESS_STALE", 409),
        );

      const response = await chatFetch()(TURN_URL, turnInit(1));

      expect(response.status).toBe(409);
      expect(refreshAccessSession).toHaveBeenCalledTimes(1);
      expect(mockState.authFetch).toHaveBeenCalledTimes(2);
      // A still-stale replay is not a revocation.
      expect(onAccessRevoked).not.toHaveBeenCalled();
      unmount();
    });

    it("revokes when the replay itself comes back denied", async () => {
      const refreshAccessSession = vi
        .fn()
        .mockResolvedValue({ ok: true, accessVersion: 2 });
      const onAccessRevoked = vi.fn();
      const { unmount } = renderScenario({
        refreshAccessSession,
        onAccessRevoked,
      });

      mockState.authFetch
        .mockResolvedValueOnce(
          accessErrorResponse("SCENARIO_ACCESS_DENIED", 403),
        )
        .mockResolvedValueOnce(
          accessErrorResponse("SCENARIO_ACCESS_DENIED", 403),
        );

      await chatFetch()(TURN_URL, turnInit(1));

      expect(onAccessRevoked).toHaveBeenCalledTimes(1);
      expect(onAccessRevoked).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 403,
          code: "SCENARIO_ACCESS_DENIED",
        }),
      );
      unmount();
    });

    it("revokes when the recovery redeem is itself definitively refused", async () => {
      const error = {
        status: 403,
        code: "SCENARIO_MEMBERS_ONLY",
        message: "no",
      };
      const refreshAccessSession = vi
        .fn()
        .mockResolvedValue({ ok: false, reason: "denied", error });
      const onAccessRevoked = vi.fn();
      const { unmount } = renderScenario({
        refreshAccessSession,
        onAccessRevoked,
      });

      mockState.authFetch.mockResolvedValue(
        accessErrorResponse("SCENARIO_ACCESS_DENIED", 403),
      );

      const response = await chatFetch()(TURN_URL, turnInit(1));

      expect(response.status).toBe(403);
      // No replay — the redeem already said no.
      expect(mockState.authFetch).toHaveBeenCalledTimes(1);
      expect(onAccessRevoked).toHaveBeenCalledWith(error);
      unmount();
    });

    it("leaves a transient recovery failure to the normal error path", async () => {
      const refreshAccessSession = vi
        .fn()
        .mockResolvedValue({ ok: false, reason: "transient" });
      const onAccessRevoked = vi.fn();
      const { unmount } = renderScenario({
        refreshAccessSession,
        onAccessRevoked,
      });

      mockState.authFetch.mockResolvedValue(
        accessErrorResponse("SCENARIO_ACCESS_STALE", 409),
      );

      const response = await chatFetch()(TURN_URL, turnInit(1));

      // The original error surfaces; the next send gets a fresh attempt.
      expect(response.status).toBe(409);
      expect(mockState.authFetch).toHaveBeenCalledTimes(1);
      expect(onAccessRevoked).not.toHaveBeenCalled();
      unmount();
    });

    it("skips classification entirely on a non-scenario turn", async () => {
      const refreshAccessSession = vi.fn();
      const { unmount } = renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: ["server-id-1"],
            requiresWebChatApi: true,
            refreshAccessSession,
          },
        }),
      );

      mockState.authFetch.mockResolvedValue(
        accessErrorResponse("SCENARIO_ACCESS_STALE", 409),
      );

      await chatFetch()(TURN_URL, turnInit(1));

      expect(refreshAccessSession).not.toHaveBeenCalled();
      unmount();
    });
  });
});

it("hands back a browser keyed by an unprovisioned local project", async () => {
  mockState.appState = {
    activeProjectId: "local-project",
    projects: {},
    servers: {},
  };
  const release = vi.fn(async () => false);
  try {
    const view = renderHook(() => {
      const chat = useChatSession({ selectedServers: [] });
      useBrowserChatHandoff({
        projectId: "local-project",
        sessionId: chat.chatSessionId,
        holding: true,
        release,
      });
      return chat;
    });
    await act(async () => {
      await view.result.current.sendMessage({ text: "continue" });
    });
    expect(release).toHaveBeenCalledOnce();
    view.unmount();
  } finally {
    mockState.appState = null;
  }
});

describe("useChatSession — hidden environment (a Playground chat's plugins)", () => {
  const TURN_URL = "/api/web/chat-v2";
  const clientContext = {
    projectId: "project-1",
    selectedServerIds: ["server-id-1"],
    hostId: "host_1",
  };

  function sentBody(index = -1) {
    return JSON.parse(
      String(
        (mockState.authFetch.mock.calls.at(index)?.[1] as RequestInit)?.body ??
          "{}",
      ),
    );
  }

  it("a client turn without one sends exactly the client turn", () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: clientContext,
      }),
    );
    const plain = lastTransportOptions.body();
    unmount();

    const again = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: { ...clientContext, hiddenEnvironment: undefined },
      }),
    );
    expect(again.result.current.hiddenEnvironmentActive).toBe(false);
    const body = lastTransportOptions.body();
    expect(body).toEqual({
      ...plain,
      harnessStartupRequestId: expect.any(String),
    });
    expect(body.harnessStartupRequestId).not.toBe(plain.harnessStartupRequestId);
    expect(body.hostId).toBe("host_1");
    expect(body).not.toHaveProperty("executionTarget");
    expect(body).not.toHaveProperty("environmentOverrides");
    expect(body).not.toHaveProperty("includeProjectSkills");
    again.unmount();
  });

  it("sends the composed environment INSTEAD of hostId, with the chat's servers plus its plugins'", () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          ...clientContext,
          hiddenEnvironment: {
            environmentId: "env_hidden",
            // A plugin server the user also selected is named once.
            pluginServerIds: ["srv_plugin", "server-id-1"],
          },
        },
      }),
    );
    expect(result.current.hiddenEnvironmentActive).toBe(true);
    const body = lastTransportOptions.body();
    expect(body).toMatchObject({
      executionTarget: { kind: "environment", environmentId: "env_hidden" },
      environmentOverrides: { serverIds: ["server-id-1", "srv_plugin"] },
      includeProjectSkills: true,
      selectedServerIds: ["server-id-1"],
    });
    // `hostId` + `executionTarget` is a 400.
    expect(body).not.toHaveProperty("hostId");
    expect(lastTransportOptions.api).toBe(TURN_URL);
    unmount();
  });

  it("names an empty server set explicitly — never 'follow the environment'", () => {
    const { unmount } = renderHook(() =>
      useChatSession({
        selectedServers: [],
        hostedContext: {
          ...clientContext,
          selectedServerIds: [],
          hiddenEnvironment: {
            environmentId: "env_hidden",
            pluginServerIds: [],
          },
        },
      }),
    );
    expect(lastTransportOptions.body()).toMatchObject({
      environmentOverrides: { serverIds: [] },
    });
    unmount();
  });

  it("still resolves the chat's own server names before the send, and uses the ids it got", async () => {
    const ensureServerIds = vi.fn(async () => [
      { serverName: "server-1", serverId: "server-id-fresh" },
    ]);
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          ...clientContext,
          selectedServerIds: [],
          ensureServerIds,
          hiddenEnvironment: {
            environmentId: "env_hidden",
            pluginServerIds: ["srv_plugin"],
          },
        },
      }),
    );
    await waitFor(() =>
      expect(result.current.isSessionBootstrapComplete).toBe(true),
    );
    mockState.authFetch.mockResolvedValue(new Response(null, { status: 200 }));
    mockState.authFetch.mockClear();

    await act(async () => {
      await result.current.sendMessage({ text: "hi" });
    });

    expect(ensureServerIds).toHaveBeenCalledWith(["server-1"]);
    expect(sentBody()).toMatchObject({
      executionTarget: { kind: "environment", environmentId: "env_hidden" },
      environmentOverrides: { serverIds: ["server-id-fresh", "srv_plugin"] },
    });
    unmount();
  });

  it("holds sends while the environment is being composed", async () => {
    const { result, rerender, unmount } = renderHook(
      ({ environmentId }: { environmentId: string | null }) =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            ...clientContext,
            hiddenEnvironment: { environmentId, pluginServerIds: [] },
          },
        }),
      { initialProps: { environmentId: null as string | null } },
    );
    await waitFor(() =>
      expect(result.current.isSessionBootstrapComplete).toBe(true),
    );
    expect(result.current.submitBlocked).toBe(true);
    rerender({ environmentId: "env_hidden" });
    await waitFor(() => expect(result.current.submitBlocked).toBe(false));
    unmount();
  });

  it("keeps the conversation when the composition changes between messages", async () => {
    vi.mocked(generateId)
      .mockImplementationOnce(() => "chat-session-id")
      .mockImplementation(() => "chat-session-id-2");
    const onReset = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ environmentId }: { environmentId: string | null }) =>
        useChatSession({
          selectedServers: ["server-1"],
          onReset,
          hostedContext: {
            ...clientContext,
            ...(environmentId
              ? {
                  hiddenEnvironment: {
                    environmentId,
                    pluginServerIds: ["srv_plugin"],
                  },
                }
              : {}),
          },
        }),
      { initialProps: { environmentId: null as string | null } },
    );
    await waitFor(() =>
      expect(result.current.isSessionBootstrapComplete).toBe(true),
    );
    const sessionId = result.current.chatSessionId;
    onReset.mockClear();

    // Plugins load, then a plugin version changes: the chat stays keyed by
    // its client, so neither forks the transcript.
    rerender({ environmentId: "env_a" });
    rerender({ environmentId: "env_b" });

    expect(result.current.chatSessionId).toBe(sessionId);
    expect(onReset).not.toHaveBeenCalled();
    expect(lastTransportOptions.body()).toMatchObject({
      executionTarget: { kind: "environment", environmentId: "env_b" },
    });
    unmount();
  });

  it("is ignored beside an explicit environment target", () => {
    const { result, unmount } = renderHook(() =>
      useChatSession({
        selectedServers: ["server-1"],
        hostedContext: {
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          requiresWebChatApi: true,
          executionTarget: { kind: "environment", environmentId: "env_named" },
          hiddenEnvironment: {
            environmentId: "env_hidden",
            pluginServerIds: ["srv_plugin"],
          },
        },
      }),
    );
    expect(result.current.hiddenEnvironmentActive).toBe(false);
    const body = lastTransportOptions.body();
    expect(body.executionTarget).toEqual({
      kind: "environment",
      environmentId: "env_named",
    });
    expect(body).not.toHaveProperty("environmentOverrides");
    expect(body).not.toHaveProperty("includeProjectSkills");
    unmount();
  });

  describe("one retry when a plugin changed under the chat", () => {
    function hiddenInit() {
      return {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "project-1",
          selectedServerIds: ["server-id-1"],
          executionTarget: { kind: "environment", environmentId: "env_old" },
          environmentOverrides: { serverIds: ["server-id-1", "srv_old"] },
          includeProjectSkills: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      } satisfies RequestInit;
    }

    function refusal(code: string) {
      return new Response(
        JSON.stringify({
          code: "CONFLICT",
          message:
            'Plugin "Bits" can no longer provide its server (disabled). Remove the pin from this environment.',
          details: { code, reason: "disabled" },
        }),
        {
          status: 409,
          headers: {
            "Content-Type": "application/json",
            "x-request-id": "req_1",
          },
        },
      );
    }

    function renderHidden(recover: ReturnType<typeof vi.fn>) {
      return renderHook(() =>
        useChatSession({
          selectedServers: ["server-1"],
          hostedContext: {
            ...clientContext,
            hiddenEnvironment: {
              environmentId: "env_old",
              pluginServerIds: ["srv_old"],
              recover,
            },
          },
        }),
      );
    }

    function chatFetch() {
      return lastTransportOptions.fetch as (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>;
    }

    beforeEach(() => {
      mockState.authFetch.mockReset();
    });

    it("recomposes and replays once on ENV_PLUGIN_UNAVAILABLE", async () => {
      const recover = vi.fn().mockResolvedValue({
        ok: true,
        environmentId: "env_new",
        pluginServerIds: ["srv_new"],
      });
      const { unmount } = renderHidden(recover);
      mockState.authFetch
        .mockResolvedValueOnce(refusal("ENV_PLUGIN_UNAVAILABLE"))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const response = await chatFetch()(TURN_URL, hiddenInit());

      expect(response.status).toBe(200);
      expect(recover).toHaveBeenCalledTimes(1);
      expect(mockState.authFetch).toHaveBeenCalledTimes(2);
      // Only what the composition owns changed.
      expect(sentBody(1)).toEqual({
        projectId: "project-1",
        selectedServerIds: ["server-id-1"],
        executionTarget: { kind: "environment", environmentId: "env_new" },
        environmentOverrides: { serverIds: ["server-id-1", "srv_new"] },
        autoContributedPluginServerIds: ["srv_new"],
        includeProjectSkills: true,
        messages: [{ role: "user", content: "hi" }],
      });
      unmount();
    });

    it("recovers from ENV_PLUGIN_COMPONENT_UNSUPPORTED the same way", async () => {
      const recover = vi.fn().mockResolvedValue({
        ok: true,
        environmentId: "env_new",
        pluginServerIds: [],
      });
      const { unmount } = renderHidden(recover);
      mockState.authFetch
        .mockResolvedValueOnce(refusal("ENV_PLUGIN_COMPONENT_UNSUPPORTED"))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      const response = await chatFetch()(TURN_URL, hiddenInit());
      expect(response.status).toBe(200);
      expect(recover).toHaveBeenCalledTimes(1);
      unmount();
    });

    it("replays as a plain client turn when no plugin is runnable any more", async () => {
      const recover = vi
        .fn()
        .mockResolvedValue({ ok: true, environmentId: null });
      const { unmount } = renderHidden(recover);
      mockState.authFetch
        .mockResolvedValueOnce(refusal("ENV_PLUGIN_UNAVAILABLE"))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));

      await chatFetch()(TURN_URL, hiddenInit());

      expect(sentBody(1)).toEqual({
        projectId: "project-1",
        selectedServerIds: ["server-id-1"],
        hostId: "host_1",
        messages: [{ role: "user", content: "hi" }],
      });
      unmount();
    });

    it("never retries twice, and says so in plain words", async () => {
      const recover = vi.fn().mockResolvedValue({
        ok: true,
        environmentId: "env_new",
        pluginServerIds: [],
      });
      const { unmount } = renderHidden(recover);
      mockState.authFetch
        .mockResolvedValueOnce(refusal("ENV_PLUGIN_UNAVAILABLE"))
        .mockResolvedValueOnce(refusal("ENV_PLUGIN_UNAVAILABLE"));

      const response = await chatFetch()(TURN_URL, hiddenInit());

      expect(recover).toHaveBeenCalledTimes(1);
      expect(mockState.authFetch).toHaveBeenCalledTimes(2);
      expect(response.status).toBe(409);
      expect(response.headers.get("x-request-id")).toBe("req_1");
      const payload = await response.json();
      expect(payload).toEqual({
        code: "CONFLICT",
        message:
          "A plugin this chat uses changed and couldn't be loaded. Check the plugin in Servers, then send your message again.",
      });
      expect(JSON.stringify(payload)).not.toMatch(/environment/i);
      unmount();
    });

    it("a recovery that can't finish fails plainly without a replay", async () => {
      const recover = vi.fn().mockResolvedValue({ ok: false });
      const { unmount } = renderHidden(recover);
      mockState.authFetch.mockResolvedValueOnce(
        refusal("ENV_PLUGIN_UNAVAILABLE"),
      );

      const response = await chatFetch()(TURN_URL, hiddenInit());

      expect(mockState.authFetch).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(409);
      expect((await response.json()).message).not.toMatch(/environment/i);
      unmount();
    });

    it("leaves any other refusal alone", async () => {
      const recover = vi.fn();
      const { unmount } = renderHidden(recover);
      mockState.authFetch.mockResolvedValueOnce(refusal("ENV_HOST_MISSING"));

      const response = await chatFetch()(TURN_URL, hiddenInit());

      expect(recover).not.toHaveBeenCalled();
      expect(mockState.authFetch).toHaveBeenCalledTimes(1);
      expect((await response.json()).details.code).toBe("ENV_HOST_MISSING");
      unmount();
    });
  });
});

describe("Cursor models query on study links (PLB-674)", () => {
  beforeEach(() => {
    mockState.convexAuth.isAuthenticated = true;
    mockState.convexAuth.isLoading = false;
    mockState.workOsUser = { id: "user-outsider" };
    mockState.queryCalls = [];
  });

  it("skips organizationHarnessModels:listForProject for a signed-in user on a study link", () => {
    const { unmount } = renderHook(
      () =>
        useChatSession({
          selectedServers: [],
          hostedContext: {
            projectId: "project-study-owner",
            selectedServerIds: [],
            scenarioId: "scenario-1",
          },
        }),
      {
        wrapper: ({ children }) => (
          <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>
        ),
      },
    );

    const cursorQueries = mockState.queryCalls.filter(
      (call) => call.name === "organizationHarnessModels:listForProject",
    );
    expect(cursorQueries.length).toBeGreaterThan(0);
    expect(cursorQueries.every((call) => call.args === "skip")).toBe(true);
    unmount();
  });

  it("queries organizationHarnessModels:listForProject for a signed-in user in a project chat", () => {
    const { unmount } = renderHook(
      () =>
        useChatSession({
          selectedServers: [],
          hostedContext: {
            projectId: "project-1",
            selectedServerIds: [],
          },
        }),
      {
        wrapper: ({ children }) => (
          <DbUserReadyProvider isUserReady>{children}</DbUserReadyProvider>
        ),
      },
    );

    const cursorQueries = mockState.queryCalls.filter(
      (call) => call.name === "organizationHarnessModels:listForProject",
    );
    expect(cursorQueries).toContainEqual({
      name: "organizationHarnessModels:listForProject",
      args: { projectId: "project-1", harnessId: "cursor" },
    });
    unmount();
  });
});
