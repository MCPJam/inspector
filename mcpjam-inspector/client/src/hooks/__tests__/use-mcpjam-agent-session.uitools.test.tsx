/**
 * WebMCP UI tools round-trip through the MCPJam agent hook:
 * the transport body ships the registry snapshot, a streamed `ui_*` tool
 * call is fulfilled in-page via `handleUiToolCall` → `addToolOutput`, and
 * the turn is configured to auto-resume once every tool call has output.
 *
 * The `Chat` instance is hoisted OUTSIDE React (agent-chat-instances.ts) so
 * an in-flight stream survives the hook unmounting — e.g. `ui_navigate`
 * leaving the Home takeover mid-turn. Transport/onToolCall/
 * sendAutomaticallyWhen are therefore asserted on the captured Chat init,
 * not on `useChat` options (the hook attaches via `useChat({ chat })`).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import type { UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  lastChatInit: null as any,
  lastChatInstance: null as any,
  lastUseChatOptions: null as any,
  lastTransportOptions: null as any,
  addToolOutput: vi.fn(),
  sendMessage: vi.fn(),
  stop: vi.fn(),
  setMessages: vi.fn(),
  clearError: vi.fn(),
  sendAutomaticallyWhenSentinel: vi.fn(),
  approvalsCompleteSentinel: vi.fn(),
}));

vi.mock("@ai-sdk/react", () => ({
  Chat: class MockChat {
    id: string;
    messages: unknown[] = [];
    status = "ready";
    error: Error | undefined;
    addToolOutput = mockState.addToolOutput;
    constructor(init: { id: string }) {
      mockState.lastChatInit = init;
      mockState.lastChatInstance = this;
      this.id = init.id;
    }
  },
  useChat: vi.fn((options: unknown) => {
    mockState.lastUseChatOptions = options;
    return {
      messages: [],
      sendMessage: mockState.sendMessage,
      status: "ready",
      error: undefined,
      stop: mockState.stop,
      setMessages: mockState.setMessages,
      clearError: mockState.clearError,
    };
  }),
}));

vi.mock("ai", () => ({
  DefaultChatTransport: class MockTransport {
    constructor(options: unknown) {
      mockState.lastTransportOptions = options;
    }
  },
  generateId: vi.fn(() => "generated-session"),
  lastAssistantMessageIsCompleteWithToolCalls:
    mockState.sendAutomaticallyWhenSentinel,
  lastAssistantMessageIsCompleteWithApprovalResponses:
    mockState.approvalsCompleteSentinel,
}));

vi.mock("@/lib/analytics", () => ({
  track: vi.fn(),
}));

vi.mock("@/lib/session-token", () => ({
  authFetch: vi.fn(),
}));

vi.mock("@/hooks/use-hosted-org-model-config", () => ({
  useHostedOrgModelConfig: () => null,
}));

vi.mock("@/hooks/use-persisted-model", () => ({
  usePersistedModel: () => ({ selectedModelId: "gpt-4.1-mini" }),
}));

vi.mock("@/components/chat-v2/shared/model-helpers", () => ({
  buildAvailableModelsFromOrgConfig: vi.fn(() => []),
  getDefaultModel: vi.fn(() => undefined),
}));

vi.mock("@/lib/transcript-to-ui-messages", () => ({
  preserveHydratedMessageIds: vi.fn((_current: unknown, next: unknown) => next),
  transcriptToUIMessages: vi.fn(() => []),
}));

vi.mock("@/lib/apis/web/chat-history-api", () => ({
  getChatHistoryDetail: vi.fn(async () => null),
}));

import { useMcpjamAgentSession } from "../use-mcpjam-agent-session";
import { __resetAgentChatInstancesForTests } from "@/lib/mcpjam-agent/agent-chat-instances";
import {
  useUiToolsRegistry,
  type UiToolDefinition,
} from "@/lib/webmcp/ui-tools-registry";
import { getChatHistoryDetail } from "@/lib/apis/web/chat-history-api";
import { transcriptToUIMessages } from "@/lib/transcript-to-ui-messages";
import { UI_CONTEXT_PART_TYPE } from "@/shared/ui-context";
import {
  registerAskUserQuestion,
  useAskUserStore,
  __resetAskUserStoreForTests,
} from "@/lib/webmcp/ask-user-store";

const SESSION_ID = "agent-session-1";

function registerTool(extra?: Partial<UiToolDefinition>): UiToolDefinition {
  const def: UiToolDefinition = {
    name: "ui_navigate",
    description: "Navigate the MCPJam inspector",
    inputSchema: { type: "object", properties: {} },
    readOnly: false,
    execute: vi.fn(async () => ({
      content: [{ type: "text" as const, text: '{"ok":true}' }],
    })),
    ...extra,
  };
  useUiToolsRegistry.getState().registerUiTool(def);
  return def;
}

describe("useMcpjamAgentSession — WebMCP UI tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.lastChatInit = null;
    mockState.lastChatInstance = null;
    mockState.lastUseChatOptions = null;
    mockState.lastTransportOptions = null;
    __resetAgentChatInstancesForTests();
    __resetAskUserStoreForTests();
    useUiToolsRegistry.setState({
      tools: new Map(),
      shippedNames: new Set(),
    });
  });

  function render() {
    return renderHook(() =>
      useMcpjamAgentSession({
        chatSessionId: SESSION_ID,
        projectId: "project-1",
      }),
    );
  }

  it("attaches useChat to the hoisted Chat instance", async () => {
    render();
    await waitFor(() => expect(mockState.lastUseChatOptions).not.toBeNull());
    expect(mockState.lastUseChatOptions.chat).toBe(mockState.lastChatInstance);
  });

  it("removes rejected input before sending a shorter replacement", async () => {
    const { result } = render();
    const completed = { id: "completed", role: "assistant", parts: [] };
    mockState.lastChatInstance.messages = [
      completed,
      {
        id: "rejected",
        role: "user",
        parts: [{ type: "text", text: "too long" }],
      },
    ];
    mockState.lastChatInstance.error = new Error(
      JSON.stringify({ code: "guest_input_too_large" }),
    );
    mockState.setMessages.mockImplementationOnce((messages: UIMessage[]) => {
      mockState.lastChatInstance.messages = messages;
    });
    await act(() => result.current.submit("shorter"));
    expect(mockState.setMessages).toHaveBeenCalledWith([completed]);
    expect(mockState.clearError).toHaveBeenCalledOnce();
    expect(mockState.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        parts: expect.arrayContaining([{ type: "text", text: "shorter" }]),
      }),
    );
    expect(mockState.setMessages.mock.invocationCallOrder[0]).toBeLessThan(
      mockState.sendMessage.mock.invocationCallOrder[0],
    );
  });

  it("keeps executed tools and sends nothing after a later step hits the size limit", async () => {
    const { result } = render();
    const messages: UIMessage[] = [
      {
        id: "request",
        role: "user",
        parts: [{ type: "text", text: "Create a server" }],
      },
      {
        id: "tool-reply",
        role: "assistant",
        parts: [
          {
            type: "tool-ui_create_server",
            toolCallId: "create-server",
            state: "output-available",
            input: {},
            output: { serverId: "created-server" },
          },
        ],
      },
    ];
    mockState.lastChatInstance.messages = messages;
    mockState.lastChatInstance.error = new Error(
      JSON.stringify({ code: "guest_input_too_large" }),
    );
    act(() => {
      expect(result.current.editRejectedMessage()).toBeNull();
    });
    await act(() => result.current.submit("What already happened?"));
    expect(mockState.lastChatInstance.messages).toBe(messages);
    expect(mockState.setMessages).not.toHaveBeenCalled();
    expect(mockState.clearError).not.toHaveBeenCalled();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });

  it("returns a rejected message for editing without sending it", async () => {
    const { result } = render();
    mockState.lastChatInstance.messages = [
      {
        id: "rejected",
        role: "user",
        parts: [{ type: "text", text: "original" }],
      },
    ];
    mockState.lastChatInstance.error = new Error(
      JSON.stringify({ code: "guest_input_too_large" }),
    );
    let draft: string | null = null;
    act(() => {
      draft = result.current.editRejectedMessage();
    });
    expect(draft).toBe("original");
    expect(mockState.setMessages).toHaveBeenCalledWith([]);
    expect(mockState.clearError).toHaveBeenCalledOnce();
    expect(mockState.sendMessage).not.toHaveBeenCalled();
  });

  it("ships the registry snapshot in the transport body", async () => {
    registerTool();
    render();

    await waitFor(() => expect(mockState.lastTransportOptions).not.toBeNull());
    const body = mockState.lastTransportOptions.body();
    expect(body.chatSessionId).toBe(SESSION_ID);
    expect(body.projectId).toBe("project-1");
    expect(body.uiTools).toEqual([
      {
        name: "ui_navigate",
        description: "Navigate the MCPJam inspector",
        inputSchema: { type: "object", properties: {} },
        readOnly: false,
      },
    ]);
    // Snapshotting marks the name as shipped (page-lifetime, no eviction).
    expect(useUiToolsRegistry.getState().wasShipped("ui_navigate")).toBe(true);
  });

  it("fulfills streamed ui_* tool calls via addToolOutput and auto-resumes", async () => {
    const def = registerTool();
    render();

    await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());
    // The composed auto-resume predicate delegates to the SDK's
    // tool-calls-complete helper, and to the approval-responses helper
    // regardless of the current toggle (a pill minted before a toggle-off
    // must still resume the turn).
    const predicate = mockState.lastChatInit.sendAutomaticallyWhen;
    mockState.sendAutomaticallyWhenSentinel.mockReturnValueOnce(true);
    expect(predicate({ messages: [] })).toBe(true);
    mockState.sendAutomaticallyWhenSentinel.mockReturnValue(false);
    mockState.approvalsCompleteSentinel.mockReturnValueOnce(true);
    expect(predicate({ messages: [] })).toBe(true);
    mockState.approvalsCompleteSentinel.mockReturnValue(false);
    expect(predicate({ messages: [] })).toBe(false);

    await mockState.lastChatInit.onToolCall({
      toolCall: {
        toolName: "ui_navigate",
        toolCallId: "tc-1",
        input: { target: "playground" },
      },
    });

    // The context carries this session's id, which is what lets a parked
    // `ui_ask_user` be cancelled per conversation — and names Ask MCPJam as
    // the caller, which is what a browser-native call never is.
    expect(def.execute).toHaveBeenCalledWith(
      { target: "playground" },
      { toolCallId: "tc-1", caller: "ask_mcpjam", scope: SESSION_ID },
    );
    expect(mockState.addToolOutput).toHaveBeenCalledWith({
      tool: "ui_navigate",
      toolCallId: "tc-1",
      output: { content: [{ type: "text", text: '{"ok":true}' }] },
    });
  });

  it("delivers the tool output even when the surface unmounts mid-execute", async () => {
    // The headline regression: `ui_navigate` from the Home takeover commits
    // the route (unmounting the hook) INSIDE execute. With the instance
    // hoisted, `addToolOutput` targets the instance — not the dead hook —
    // so the paused stream still resumes.
    let releaseExecute!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseExecute = resolve;
    });
    const def = registerTool({
      execute: vi.fn(async () => {
        await gate;
        return { content: [{ type: "text" as const, text: '{"ok":true}' }] };
      }),
    });
    const { unmount } = render();
    await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());

    const callPromise = mockState.lastChatInit.onToolCall({
      toolCall: {
        toolName: "ui_navigate",
        toolCallId: "tc-unmount",
        input: { target: "servers" },
      },
    });
    unmount();
    releaseExecute();
    await callPromise;

    expect(def.execute).toHaveBeenCalled();
    expect(mockState.addToolOutput).toHaveBeenCalledWith(
      expect.objectContaining({ toolCallId: "tc-unmount" }),
    );
  });

  it("never seeds hydrated history over a live instance", async () => {
    // Panel adoption during a navigation handoff mounts a second hook on an
    // instance that already holds the in-flight conversation. Hydration
    // must not setMessages() over it.
    vi.mocked(getChatHistoryDetail).mockResolvedValue({
      session: { messagesBlobUrl: "https://blob.example/transcript" },
    } as any);
    const hydrated = [{ id: "m1", role: "user", parts: [] }];
    vi.mocked(transcriptToUIMessages).mockReturnValue(hydrated as any);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => [{}] } as any);
    try {
      // Pre-create the instance and make it look live before the hook mounts.
      const { getOrCreateAgentChat } = await import(
        "@/lib/mcpjam-agent/agent-chat-instances"
      );
      const entry = getOrCreateAgentChat(SESSION_ID);
      (entry.chat as any).messages = [{ id: "live", role: "user", parts: [] }];
      (entry.chat as any).status = "streaming";

      render();
      // Give hydration a chance to complete; the guard must have skipped it.
      await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 0));
      expect(mockState.setMessages).not.toHaveBeenCalled();
      expect(entry.config.seeded).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("seeds hydrated history into a fresh idle instance", async () => {
    vi.mocked(getChatHistoryDetail).mockResolvedValue({
      session: { messagesBlobUrl: "https://blob.example/transcript" },
    } as any);
    const hydrated = [{ id: "m1", role: "user", parts: [] }];
    vi.mocked(transcriptToUIMessages).mockReturnValue(hydrated as any);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => [{}] } as any);
    try {
      render();
      await waitFor(() =>
        expect(mockState.setMessages).toHaveBeenCalledWith(hydrated),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("loads a chat another tab started once its transcript is saved and this tab comes back", async () => {
    render();
    await waitFor(() => expect(getChatHistoryDetail).toHaveBeenCalledTimes(1));
    expect(mockState.setMessages).not.toHaveBeenCalled();

    vi.mocked(getChatHistoryDetail).mockResolvedValue({
      session: { messagesBlobUrl: "https://blob.example/transcript" },
    } as any);
    const hydrated = [{ id: "m1", role: "user", parts: [] }];
    vi.mocked(transcriptToUIMessages).mockReturnValue(hydrated as any);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => [{}] } as any);
    try {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() =>
        expect(mockState.setMessages).toHaveBeenCalledWith(hydrated),
      );
      expect(getChatHistoryDetail).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("prepends hydrated history when the user sent before hydration finished", async () => {
    // The race: resumed session, user types + sends while the transcript
    // fetch is in flight. Everything live is new by construction (the hook
    // found the instance pristine), so the prior transcript must be
    // prepended — not dropped forever.
    let releaseHydration!: (value: unknown) => void;
    vi.mocked(getChatHistoryDetail).mockReturnValue(
      new Promise((resolve) => {
        releaseHydration = resolve;
      }) as any,
    );
    const hydrated = [{ id: "old-1", role: "user", parts: [] }];
    vi.mocked(transcriptToUIMessages).mockReturnValue(hydrated as any);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => [{}] } as any);
    try {
      render();
      await waitFor(() => expect(mockState.lastChatInstance).not.toBeNull());
      // User sends before hydration lands.
      const live = [{ id: "new-1", role: "user", parts: [] }];
      mockState.lastChatInstance.messages = live;

      releaseHydration({
        session: { messagesBlobUrl: "https://blob.example/transcript" },
      });
      await waitFor(() =>
        expect(mockState.setMessages).toHaveBeenCalledWith([
          ...hydrated,
          ...live,
        ]),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("re-evaluates pristineness when chatSessionId changes without a remount", async () => {
    // Regression: the pristine verdict must be per-instance, not per hook
    // mount. Mounting on an ADOPTED live session (never seed) and then
    // switching to a fresh resumed session in place must still seed the
    // fresh session's transcript.
    vi.mocked(getChatHistoryDetail).mockResolvedValue({
      session: { messagesBlobUrl: "https://blob.example/transcript" },
    } as any);
    const hydrated = [{ id: "old-1", role: "user", parts: [] }];
    vi.mocked(transcriptToUIMessages).mockReturnValue(hydrated as any);
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue({ ok: true, json: async () => [{}] } as any);
    try {
      const { getOrCreateAgentChat } = await import(
        "@/lib/mcpjam-agent/agent-chat-instances"
      );
      // Session A: adopted live instance → not pristine, never seeded.
      const liveEntry = getOrCreateAgentChat("session-live");
      (liveEntry.chat as any).messages = [
        { id: "live", role: "user", parts: [] },
      ];
      (liveEntry.chat as any).status = "streaming";

      const { rerender } = renderHook(
        ({ id }: { id: string }) =>
          useMcpjamAgentSession({ chatSessionId: id, projectId: "project-1" }),
        { initialProps: { id: "session-live" } },
      );
      await new Promise((r) => setTimeout(r, 0));
      expect(mockState.setMessages).not.toHaveBeenCalled();

      // Switch in place to a fresh resumed session → must seed.
      rerender({ id: "session-fresh" });
      await waitFor(() =>
        expect(mockState.setMessages).toHaveBeenCalledWith(hydrated),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("answers shipped-then-unregistered tools with an error so the stream resumes", async () => {
    registerTool();
    render();
    await waitFor(() => expect(mockState.lastTransportOptions).not.toBeNull());
    mockState.lastTransportOptions.body(); // snapshot → marks shipped
    useUiToolsRegistry.getState().unregisterUiTool("ui_navigate");

    await mockState.lastChatInit.onToolCall({
      toolCall: { toolName: "ui_navigate", toolCallId: "tc-2", input: {} },
    });

    expect(mockState.addToolOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        toolCallId: "tc-2",
        output: expect.objectContaining({ isError: true }),
      }),
    );
  });

  it("leaves non-UI tool calls untouched (docs-server tools resolve server-side)", async () => {
    render();
    await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());

    await mockState.lastChatInit.onToolCall({
      toolCall: { toolName: "search_docs", toolCallId: "tc-3", input: {} },
    });

    expect(mockState.addToolOutput).not.toHaveBeenCalled();
  });

  describe("per-turn UI context", () => {
    it("attaches an orientation part ahead of the user's text", async () => {
      const { result } = render();
      await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());

      result.current.submit("open the playground");

      expect(mockState.sendMessage).toHaveBeenCalledTimes(1);
      const payload = mockState.sendMessage.mock.calls[0][0];
      expect(payload.metadata).toEqual({
        timestampMs: expect.any(Number),
      });
      expect(payload.parts).toEqual([
        {
          type: UI_CONTEXT_PART_TYPE,
          data: expect.objectContaining({
            path: expect.any(String),
            activeTab: expect.any(String),
            timestamp: expect.any(String),
          }),
        },
        { type: "text", text: "open the playground" },
      ]);
    });

    it("rebuilds the context per turn rather than reusing the first one", async () => {
      // The user navigates between turns; stale orientation is worse than
      // none, because the model states it with confidence.
      const { result } = render();
      await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());

      window.history.pushState({}, "", "/servers");
      result.current.submit("first");
      window.history.pushState({}, "", "/playground");
      result.current.submit("second");

      const first = mockState.sendMessage.mock.calls[0][0].parts[0].data;
      const second = mockState.sendMessage.mock.calls[1][0].parts[0].data;
      expect(first.activeTab).toBe("servers");
      expect(second.activeTab).toBe("playground");
    });

    it("still trims the user's text", async () => {
      const { result } = render();
      await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());

      result.current.submit("  padded  ");

      expect(mockState.sendMessage.mock.calls[0][0].parts[1]).toEqual({
        type: "text",
        text: "padded",
      });
    });
  });

  describe("pending clarifying questions", () => {
    // A parked `ui_ask_user` promise IS the turn: `execute` is awaiting it and
    // the server stream stays paused until it settles. Every way the user
    // abandons the question has to resolve it, or the turn hangs for good.
    const parkQuestion = (toolCallId: string, scope: string) =>
      registerAskUserQuestion({
        toolCallId,
        question: "What are you trying to do?",
        options: [
          { label: "Local", value: "local" },
          { label: "Remote", value: "remote" },
        ],
        scope,
      });

    it("settles the question when the user types instead of answering", async () => {
      const { result } = render();
      await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());
      const answer = parkQuestion("call-1", SESSION_ID);

      // `submit` is async now: it must not send until the dismissal's tool
      // output exists, or the request carries a tool call with no result.
      const sent = result.current.submit("actually, show me the evals");

      await expect(answer).resolves.toEqual({
        kind: "dismissed",
        reason: "new_message",
      });
      await sent;
      // The new message is the next thing the user wanted to say — NOT the
      // answer to a question the model can no longer see in context.
      expect(mockState.sendMessage.mock.calls[0][0].parts[1]).toEqual({
        type: "text",
        text: "actually, show me the evals",
      });
    });

    it("settles the question when generation is stopped", async () => {
      const { result } = render();
      await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());
      const answer = parkQuestion("call-1", SESSION_ID);

      result.current.stop();

      await expect(answer).resolves.toEqual({
        kind: "dismissed",
        reason: "stopped",
      });
      expect(mockState.stop).toHaveBeenCalled();
    });

    it("leaves another session's question alone", async () => {
      const { result } = render();
      await waitFor(() => expect(mockState.lastChatInit).not.toBeNull());
      parkQuestion("call-mine", SESSION_ID);
      parkQuestion("call-theirs", "other-session");

      result.current.stop();

      // A background turn in a second session keeps streaming on its own
      // instance; stopping this one must not cancel its question.
      expect(useAskUserStore.getState().pending.has("call-theirs")).toBe(true);
    });
  });
});
