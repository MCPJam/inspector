import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessageChunk } from "ai";
import { useChatSession } from "../use-chat-session";
import { useHostedMrtrStore } from "@/stores/hosted-mrtr-store";
import { authFetch } from "@/lib/session-token";
import { HOSTED_MRTR_DATA_PART_TYPE } from "@/shared/mrtr-continuation";

/**
 * Regression test for #6893 using the REAL AI SDK (`@ai-sdk/react` `useChat`
 * and `ai` `DefaultChatTransport` + SSE `parseJsonEventStream`) and
 * step-delimited `UIMessageChunk` streams.
 *
 * Verifies that a one-shot `mrtrResume` descriptor is sent on the initial MRTR
 * resume request, omitted on an automatic client-tool continuation, and sent
 * normally for a later independent MRTR resume.
 */

const mockState = vi.hoisted(() => ({
  empty: [] as never[],
  prepareAnswer: vi.fn(async (_value: unknown) => "blob-1"),
  getAccessToken: vi.fn(async () => "member"),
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
}));

const mcpJamModel = {
  id: "openai/gpt-5-mini",
  name: "GPT-5 Mini",
  provider: "openai" as const,
};

vi.mock("@/lib/config", async () => ({
  ...(await vi.importActual("@/lib/config")),
  HOSTED_MODE: false,
}));

vi.mock("@/components/chat-v2/shared/model-helpers", () => ({
  buildAvailableModels: vi.fn(() => [mcpJamModel]),
  getDefaultModel: vi.fn(() => mcpJamModel),
  isMCPJamProvidedModelMenuItem: vi.fn((model: { id: string }) =>
    String(model.id).includes("/"),
  ),
}));

vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => ({
    hostedCatalog: mockState.empty,
    status: "fallback",
  }),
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
    customProviders: mockState.empty,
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

vi.mock("@/lib/apis/private-form-answer", () => ({
  createPrivateFormAnswer: () => ({
    prepare: mockState.prepareAnswer,
    dispose: vi.fn(),
  }),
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

vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
    useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
    useConvexAuth: () => mockState.convexAuth,
    useQuery: () => undefined,
  }),
);

function sseResponse(chunks: UIMessageChunk[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function mrtrSuspendedChunks(opts: {
  messageId: string;
  toolCallId: string;
  toolName: string;
  continuationId: string;
  round: number;
  pluginModelOperation?: {
    instanceToken: string;
    toolCallId: string;
    toolName: string;
  };
}): UIMessageChunk[] {
  return [
    { type: "start", messageId: opts.messageId },
    { type: "start-step" },
    {
      type: "tool-input-available",
      toolCallId: opts.toolCallId,
      toolName: opts.toolName,
      input: {},
    },
    {
      type: HOSTED_MRTR_DATA_PART_TYPE,
      transient: true,
      data: {
        kind: "input_required",
        version: 1,
        continuationId: opts.continuationId,
        serverId: "srv-1",
        serverName: "GitHub",
        method: "tools/call",
        operationLabel: opts.toolName,
        round: opts.round,
        inputRequests: [
          {
            key: "branch",
            mode: "form",
            message: "Pick a branch",
            requestedSchema: { type: "object", properties: {} },
          },
        ],
        expiresAt: Date.now() + 300_000,
        ...(opts.pluginModelOperation
          ? { pluginModelOperation: opts.pluginModelOperation }
          : {}),
      },
    } as UIMessageChunk,
    { type: "finish-step" },
    { type: "finish" },
  ];
}

function appToolChunks(opts: {
  messageId: string;
  toolCallId: string;
}): UIMessageChunk[] {
  return [
    { type: "start", messageId: opts.messageId },
    { type: "start-step" },
    {
      type: "tool-input-available",
      toolCallId: opts.toolCallId,
      toolName: "app_deadbeef",
      input: {},
    },
    { type: "finish-step" },
    { type: "finish" },
  ];
}

function textTurnChunks(messageId: string, text: string): UIMessageChunk[] {
  return [
    { type: "start", messageId },
    { type: "start-step" },
    { type: "text-start", id: "t1" },
    { type: "text-delta", id: "t1", delta: text },
    { type: "text-end", id: "t1" },
    { type: "finish-step" },
    { type: "finish" },
  ];
}

const answers = {
  branch: { action: "accept" as const, content: { b: "main" } },
};

const selectedServers: string[] = [];

describe("MRTR resume one-shot descriptor with real AI SDK", () => {
  let postedBodies: Record<string, unknown>[];

  beforeEach(() => {
    vi.clearAllMocks();
    useHostedMrtrStore.getState().__reset();
    postedBodies = [];
  });

  function installChatResponses(responses: UIMessageChunk[][]) {
    vi.mocked(authFetch).mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.endsWith("/chat-v2")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        postedBodies.push(body);
        const next = responses.shift();
        if (!next) {
          throw new Error(
            `Unexpected chat request #${postedBodies.length}: ${JSON.stringify(body)}`,
          );
        }
        return sseResponse(next);
      }
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
  }

  it("includes mrtrResume on the initial resume, omits it on automatic client-tool continuation, and sends a later independent resume", async () => {
    installChatResponses([
      mrtrSuspendedChunks({
        messageId: "assistant-1",
        toolCallId: "mrtr-call-1",
        toolName: "create_issue",
        continuationId: "cont-1",
        round: 0,
      }),
      appToolChunks({
        messageId: "assistant-1",
        toolCallId: "app-call-1",
      }),
      textTurnChunks("assistant-1", "First turn complete."),
      mrtrSuspendedChunks({
        messageId: "assistant-2",
        toolCallId: "mrtr-call-2",
        toolName: "create_pr",
        continuationId: "cont-2",
        round: 0,
      }),
      textTurnChunks("assistant-2", "Second turn complete."),
    ]);

    const { result, unmount } = renderHook(() =>
      useChatSession({ selectedServers }),
    );
    try {
      await act(async () => {
        await result.current.sendMessage({ text: "create an issue" });
      });

      await waitFor(() =>
        expect(useHostedMrtrStore.getState().rounds).toHaveLength(1),
      );
      expect(postedBodies).toHaveLength(1);
      expect(postedBodies[0].mrtrResume).toBeUndefined();

      const firstRoundKey = useHostedMrtrStore.getState().rounds[0]!.key;
      await act(async () => {
        await useHostedMrtrStore.getState().submit(firstRoundKey, answers);
      });

      await waitFor(() => expect(postedBodies).toHaveLength(3));
      await waitFor(() => expect(result.current.status).toBe("ready"));

      expect(postedBodies[1].mrtrResume).toEqual({
        toolCallId: "mrtr-call-1",
        serverId: "srv-1",
        continuationId: "cont-1",
        round: 0,
        responses: answers,
      });
      expect(postedBodies[2]).not.toHaveProperty("mrtrResume");

      await act(async () => {
        await result.current.sendMessage({ text: "now create a PR" });
      });

      await waitFor(() =>
        expect(useHostedMrtrStore.getState().rounds).toHaveLength(1),
      );
      const secondRoundKey = useHostedMrtrStore.getState().rounds[0]!.key;
      await act(async () => {
        await useHostedMrtrStore.getState().submit(secondRoundKey, answers);
      });

      await waitFor(() => expect(postedBodies).toHaveLength(5));
      await waitFor(() => expect(result.current.status).toBe("ready"));

      expect(postedBodies[3]).not.toHaveProperty("mrtrResume");
      expect(postedBodies[4].mrtrResume).toEqual({
        toolCallId: "mrtr-call-2",
        serverId: "srv-1",
        continuationId: "cont-2",
        round: 0,
        responses: answers,
      });
    } finally {
      unmount();
    }
  });

  it("omits owned mrtrResume on automatic client-tool continuation too", async () => {
    const ownedOp = {
      instanceToken: "a".repeat(43),
      toolCallId: "mrtr-owned-call-1",
      toolName: "create_issue",
    };
    installChatResponses([
      mrtrSuspendedChunks({
        messageId: "assistant-owned-1",
        toolCallId: "mrtr-owned-call-1",
        toolName: "create_issue",
        continuationId: "cont-owned-1",
        round: 0,
        pluginModelOperation: ownedOp,
      }),
      appToolChunks({
        messageId: "assistant-owned-1",
        toolCallId: "app-call-owned-1",
      }),
      textTurnChunks("assistant-owned-1", "Owned turn complete."),
    ]);

    const { result, unmount } = renderHook(() =>
      useChatSession({ selectedServers }),
    );
    try {
      await act(async () => {
        await result.current.sendMessage({ text: "run owned tool" });
      });

      await waitFor(() =>
        expect(useHostedMrtrStore.getState().rounds).toHaveLength(1),
      );
      const roundKey = useHostedMrtrStore.getState().rounds[0]!.key;
      await act(async () => {
        await useHostedMrtrStore.getState().submit(roundKey, answers);
      });

      await waitFor(() => expect(postedBodies).toHaveLength(3));
      await waitFor(() => expect(result.current.status).toBe("ready"));

      expect(postedBodies[1].mrtrResume).toEqual({
        toolCallId: "mrtr-owned-call-1",
        serverId: "srv-1",
        continuationId: "cont-owned-1",
        round: 0,
        pluginModelOperation: ownedOp,
        responsesBlobId: "blob-1",
      });
      expect(postedBodies[2]).not.toHaveProperty("mrtrResume");
    } finally {
      unmount();
    }
  });
});
