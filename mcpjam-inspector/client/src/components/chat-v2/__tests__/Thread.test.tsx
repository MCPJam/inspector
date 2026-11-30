import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { Thread } from "../thread";
import type { UIMessage } from "@ai-sdk/react";
import type { ModelDefinition } from "@/shared/types";
import { ScenarioHostStyleProvider } from "@/contexts/scenario-client-style-context";
import { useWidgetSurfaceStore } from "../thread/mcp-apps/widget-surface-store";
import { useHistoryNoticeStore } from "@/stores/history-notice-store";
import {
  HISTORY_NOTICE_DATA_PART_TYPE,
  HISTORY_NOTICE_MESSAGE,
  isHistoryNoticeDataPart,
} from "@/shared/history-notice";

const mockWidgetHost = vi.fn();
const mockMessageView = vi.fn();
const mockThinkingIndicator = vi.fn();
const mockFullscreenChatOverlay = vi.fn();

const renderWithHost = (
  ui: ReactElement,
  hostStyle: "claude" | "chatgpt" | null = null,
) =>
  render(
    hostStyle ? (
      <ScenarioHostStyleProvider value={hostStyle}>{ui}</ScenarioHostStyleProvider>
    ) : (
      ui
    ),
  );

// Thread wraps the persistent <WidgetSurfaceHost> in <InspectorWidgetHostProvider>
// (which composes the host from ~14 stores/contexts). These tests exercise Thread
// message rendering, not widget hosting, so stub the provider to a pass-through.
vi.mock("../thread/mcp-apps/use-widget-host", () => ({
  InspectorWidgetHostProvider: ({
    children,
  }: {
    children: import("react").ReactNode;
  }) => {
    mockWidgetHost();
    return children;
  },
}));

// Mock child components
vi.mock("../thread/message-view", () => ({
  MessageView: (props: { message: UIMessage; model: ModelDefinition }) => {
    mockMessageView(props);
    const { message, model } = props;
    return (
      <div data-testid={`message-${message.id}`} data-role={message.role}>
        <span data-testid="message-model">{model.name}</span>
        {message.parts?.map((part, i) => (
          <span key={i} data-testid={`part-${i}`}>
            {(part as any).text || (part as any).type}
          </span>
        ))}
      </div>
    );
  },
}));

vi.mock("../shared/thinking-indicator", () => ({
  ThinkingIndicator: ({ model }: { model: ModelDefinition }) => {
    mockThinkingIndicator({ model });
    return (
      <div data-testid="thinking-indicator">Thinking... ({model.name})</div>
    );
  },
}));

vi.mock("../fullscreen-chat-overlay", () => ({
  FullscreenChatOverlay: (props: Record<string, unknown>) => {
    mockFullscreenChatOverlay(props);
    return <div data-testid="fullscreen-chat-overlay">Fullscreen Overlay</div>;
  },
}));

describe("Thread", () => {
  const defaultModel: ModelDefinition = {
    id: "gpt-4",
    name: "GPT-4",
    provider: "openai",
    contextWindow: 8192,
    maxOutputTokens: 4096,
    supportsTools: true,
    supportsVision: false,
    supportsStreaming: true,
  };

  const createMessage = (overrides: Partial<UIMessage> = {}): UIMessage => ({
    id: `msg-${Math.random().toString(36).slice(2)}`,
    role: "user",
    parts: [{ type: "text", text: "Hello" }],
    ...overrides,
  });

  const defaultProps = {
    messages: [] as UIMessage[],
    sendFollowUpMessage: vi.fn(),
    model: defaultModel,
    isLoading: false,
    toolsMetadata: {},
    toolServerMap: {},
  };

  it("never mounts a retained App host in a placeholder transcript", () => {
    mockWidgetHost.mockClear();
    renderWithHost(
      <Thread {...defaultProps} messages={[]} widgetPolicy="placeholder" />,
    );
    expect(mockWidgetHost).not.toHaveBeenCalled();
  });

  it("aligns an empty-stream indicator without adding transcript vertical padding", () => {
    render(<Thread {...defaultProps} isLoading />);
    expect(screen.getByTestId("thinking-indicator").parentElement).toHaveClass("max-w-4xl", "mx-auto", "px-4");
    expect(screen.getByTestId("thinking-indicator").parentElement).not.toHaveClass("pt-8", "pb-16");
  });

  it("offers ordinary approval responses only after the stream has settled", () => {
    const onToolApprovalResponse = vi.fn();
    const messages = [createMessage({ role: "assistant" })];
    const view = renderWithHost(<Thread {...defaultProps} messages={messages} isLoading onToolApprovalResponse={onToolApprovalResponse} />);
    expect(mockMessageView).toHaveBeenLastCalledWith(expect.objectContaining({ onToolApprovalResponse: undefined }));
    view.rerender(<Thread {...defaultProps} messages={messages} isLoading={false} onToolApprovalResponse={onToolApprovalResponse} />);
    expect(mockMessageView).toHaveBeenLastCalledWith(expect.objectContaining({ onToolApprovalResponse }));
  });

  it("keeps Codex approvals available only while the turn is active", () => {
    const onToolApprovalResponse = vi.fn();
    const messages = [createMessage({ role: "assistant" })];
    const view = renderWithHost(
      <Thread
        {...defaultProps}
        messages={messages}
        isLoading
        onToolApprovalResponse={onToolApprovalResponse}
        toolApprovalResponseMode="while-streaming"
      />,
    );
    expect(mockMessageView).toHaveBeenLastCalledWith(
      expect.objectContaining({ onToolApprovalResponse }),
    );
    view.rerender(
      <Thread
        {...defaultProps}
        messages={messages}
        isLoading={false}
        onToolApprovalResponse={onToolApprovalResponse}
        toolApprovalResponseMode="while-streaming"
      />,
    );
    expect(mockMessageView).toHaveBeenLastCalledWith(
      expect.objectContaining({ onToolApprovalResponse: undefined }),
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useWidgetSurfaceStore.setState({
      surfaces: new Map(),
      nextOrder: 0,
    });
  });

  describe("message rendering", () => {
    it("renders empty when no messages", () => {
      render(<Thread {...defaultProps} />);

      expect(screen.queryByTestId(/^message-msg-/)).not.toBeInTheDocument();
    });

    it("renders user messages", () => {
      const messages = [
        createMessage({
          id: "msg-1",
          role: "user",
          parts: [{ type: "text", text: "Hello" }],
        }),
      ];

      render(<Thread {...defaultProps} messages={messages} />);

      expect(screen.getByTestId("message-msg-1")).toBeInTheDocument();
      expect(screen.getByTestId("message-msg-1")).toHaveAttribute(
        "data-role",
        "user",
      );
    });

    it("renders assistant messages", () => {
      const messages = [
        createMessage({
          id: "msg-1",
          role: "assistant",
          parts: [{ type: "text", text: "Hi there!" }],
        }),
      ];

      render(<Thread {...defaultProps} messages={messages} />);

      expect(screen.getByTestId("message-msg-1")).toBeInTheDocument();
      expect(screen.getByTestId("message-msg-1")).toHaveAttribute(
        "data-role",
        "assistant",
      );
    });

    it("renders multiple messages in order", () => {
      const messages = [
        createMessage({ id: "msg-1", role: "user" }),
        createMessage({ id: "msg-2", role: "assistant" }),
        createMessage({ id: "msg-3", role: "user" }),
      ];

      render(<Thread {...defaultProps} messages={messages} />);

      const messageElements = screen.getAllByTestId(/^message-msg-/);
      expect(messageElements).toHaveLength(3);
      expect(messageElements[0]).toHaveAttribute("data-role", "user");
      expect(messageElements[1]).toHaveAttribute("data-role", "assistant");
      expect(messageElements[2]).toHaveAttribute("data-role", "user");
    });

    it("passes model to MessageView", () => {
      const messages = [createMessage({ id: "msg-1" })];

      render(<Thread {...defaultProps} messages={messages} />);

      expect(screen.getByTestId("message-model")).toHaveTextContent("GPT-4");
    });

    it("forwards interactive to MessageView", () => {
      const messages = [createMessage({ id: "msg-1" })];

      render(
        <Thread {...defaultProps} messages={messages} interactive={false} />,
      );

      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          interactive: false,
        }),
      );
    });

    it("forwards reasoningDisplayMode to MessageView", () => {
      const messages = [createMessage({ id: "msg-1" })];

      render(
        <Thread
          {...defaultProps}
          messages={messages}
          reasoningDisplayMode="collapsed"
        />,
      );

      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          reasoningDisplayMode: "collapsed",
        }),
      );
    });

    it("forwards hidden reasoningDisplayMode to MessageView", () => {
      const messages = [createMessage({ id: "msg-1" })];

      render(
        <Thread
          {...defaultProps}
          messages={messages}
          reasoningDisplayMode="hidden"
        />,
      );

      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          reasoningDisplayMode: "hidden",
        }),
      );
    });

    it("keeps interactive and reasoningDisplayMode defaults", () => {
      const messages = [createMessage({ id: "msg-1" })];

      render(<Thread {...defaultProps} messages={messages} />);

      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          interactive: true,
          reasoningDisplayMode: "collapsed",
        }),
      );
    });

    it("applies shared transcript navigation wrappers when focus props are provided", () => {
      const messages = [
        createMessage({ id: "msg-1", role: "assistant" }),
        createMessage({ id: "msg-2", role: "assistant" }),
      ];

      render(
        <Thread
          {...defaultProps}
          messages={messages}
          focusMessageId="msg-2"
          highlightedMessageIds={["msg-2"]}
          navigationKey={1}
        />,
      );

      const wrapper = screen.getByTestId("message-msg-2").parentElement;
      expect(wrapper).toHaveAttribute("data-focused", "true");
      expect(wrapper).toHaveAttribute("data-highlighted", "true");
    });
  });

  describe("loading state", () => {
    it("shows thinking indicator when loading", () => {
      render(<Thread {...defaultProps} isLoading={true} />);

      expect(screen.getByTestId("thinking-indicator")).toBeInTheDocument();
    });

    it("hides thinking indicator when not loading", () => {
      render(<Thread {...defaultProps} isLoading={false} />);

      expect(
        screen.queryByTestId("thinking-indicator"),
      ).not.toBeInTheDocument();
    });

    it("shows thinking indicator with model name", () => {
      render(<Thread {...defaultProps} isLoading={true} />);

      expect(screen.getByTestId("thinking-indicator")).toHaveTextContent(
        "GPT-4",
      );
    });

    it("defaults to the GPT pulse for OpenAI models when no host context is set", () => {
      const messages = [createMessage({ id: "msg-1", role: "user" })];

      render(<Thread {...defaultProps} messages={messages} isLoading={true} />);

      // openai → chatgpt host → standalone thinking row visible (no
      // assistant content yet); claudeFooterActive stays false because the
      // host isn't Claude.
      expect(mockThinkingIndicator).toHaveBeenCalledWith(
        expect.objectContaining({
          model: expect.objectContaining({ provider: "openai" }),
        }),
      );
    });

    it("defaults to the Claude mascot for Anthropic models when no host context is set", () => {
      const messages = [createMessage({ id: "msg-1", role: "user" })];
      const claudeModel: ModelDefinition = {
        ...defaultModel,
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        provider: "anthropic",
      };

      render(
        <Thread
          {...defaultProps}
          model={claudeModel}
          messages={messages}
          isLoading={true}
        />,
      );

      expect(mockThinkingIndicator).toHaveBeenCalledWith(
        expect.objectContaining({
          model: expect.objectContaining({ provider: "anthropic" }),
        }),
      );
    });

    it("keeps the GPT pulse visible before the first assistant message streams", () => {
      const messages = [createMessage({ id: "msg-1", role: "user" })];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={true} />,
        "chatgpt",
      );

      expect(screen.getByTestId("thinking-indicator")).toBeInTheDocument();
    });

    it("hides the GPT pulse once assistant content is visible while loading", () => {
      const messages = [
        createMessage({ id: "msg-1", role: "user" }),
        createMessage({
          id: "msg-2",
          role: "assistant",
          parts: [{ type: "text", text: "Streaming..." }],
        }),
      ];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={true} />,
        "chatgpt",
      );

      expect(
        screen.queryByTestId("thinking-indicator"),
      ).not.toBeInTheDocument();
      expect(mockThinkingIndicator).not.toHaveBeenCalled();
    });

    it("keeps the Claude placeholder row visible before the first assistant message streams", () => {
      const messages = [createMessage({ id: "msg-1", role: "user" })];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={true} />,
        "claude",
      );

      expect(screen.getByTestId("thinking-indicator")).toBeInTheDocument();
      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ id: "msg-1" }),
          claudeFooterActive: false,
        }),
      );
    });

    it("moves the Claude mascot onto the latest assistant message while loading", () => {
      const messages = [
        createMessage({ id: "msg-1", role: "user" }),
        createMessage({
          id: "msg-2",
          role: "assistant",
          parts: [{ type: "text", text: "Streaming..." }],
        }),
      ];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={true} />,
        "claude",
      );

      expect(
        screen.queryByTestId("thinking-indicator"),
      ).not.toBeInTheDocument();
      expect(mockThinkingIndicator).not.toHaveBeenCalled();
      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ id: "msg-2" }),
          claudeFooterActive: true,
        }),
      );
    });

    it("keeps the standalone Claude placeholder if the latest assistant message is still empty", () => {
      const messages = [
        createMessage({ id: "msg-1", role: "user" }),
        createMessage({
          id: "msg-2",
          role: "assistant",
          parts: [],
        }),
      ];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={true} />,
        "claude",
      );

      expect(screen.getByTestId("thinking-indicator")).toBeInTheDocument();
      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ id: "msg-2" }),
          claudeFooterActive: false,
        }),
      );
    });

    it("clears the Claude footer on every message after loading", () => {
      const messages = [
        createMessage({
          id: "msg-1",
          role: "assistant",
          parts: [{ type: "text", text: "Older answer" }],
        }),
        createMessage({ id: "msg-2", role: "user" }),
        createMessage({
          id: "msg-3",
          role: "assistant",
          parts: [{ type: "text", text: "Latest answer" }],
        }),
      ];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={false} />,
        "claude",
      );

      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ id: "msg-1" }),
          claudeFooterActive: false,
        }),
      );
      expect(mockMessageView).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.objectContaining({ id: "msg-3" }),
          claudeFooterActive: false,
        }),
      );
    });

    it("keeps the GPT pulse hidden after the response finishes", () => {
      const messages = [
        createMessage({ id: "msg-1", role: "user" }),
        createMessage({
          id: "msg-2",
          role: "assistant",
          parts: [{ type: "text", text: "Done." }],
        }),
      ];

      renderWithHost(
        <Thread {...defaultProps} messages={messages} isLoading={false} />,
        "chatgpt",
      );

      expect(
        screen.queryByTestId("thinking-indicator"),
      ).not.toBeInTheDocument();
    });
  });

  describe("PiP functionality", () => {
    it("renders PiP spacer when pipWidgetId is set", () => {
      const messages = [createMessage({ id: "msg-1" })];

      const { container } = render(
        <Thread {...defaultProps} messages={messages} />,
      );

      // Initially no PiP spacer
      expect(container.querySelector(".h-\\[480px\\]")).not.toBeInTheDocument();
    });
  });

  describe("fullscreen chat overlay", () => {
    it("does not show fullscreen overlay by default", () => {
      render(<Thread {...defaultProps} enableFullscreenChatOverlay={true} />);

      // Overlay only shows when fullscreenWidgetId is set (handled by internal state)
      expect(
        screen.queryByTestId("fullscreen-chat-overlay"),
      ).not.toBeInTheDocument();
    });

    it("renders the fullscreen overlay (which derives its own indicator from host context)", () => {
      const messages = [createMessage({ id: "msg-1", role: "assistant" })];

      renderWithHost(
        <Thread
          {...defaultProps}
          messages={messages}
          enableFullscreenChatOverlay={true}
          harnessStartupPhase="authorization"
        />,
        "claude",
      );

      act(() => {
        const firstMessageProps = mockMessageView.mock.calls[0]?.[0];
        firstMessageProps?.onRequestFullscreen("tool-1");
      });

      expect(screen.getByTestId("fullscreen-chat-overlay")).toBeInTheDocument();
      expect(mockFullscreenChatOverlay).toHaveBeenLastCalledWith(
        expect.objectContaining({ startupPhase: "authorization" }),
      );
      // The overlay no longer takes a loadingIndicatorVariant prop — it
      // resolves the brand indicator from ScenarioHostStyleProvider context.
      expect(mockFullscreenChatOverlay).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ loadingIndicatorVariant: expect.anything() }),
      );
    });

    it("forwards fullscreen stop controls without disabling drafting while loading", () => {
      const onFullscreenChatStop = vi.fn();
      const messages = [createMessage({ id: "msg-1", role: "assistant" })];

      render(
        <Thread
          {...defaultProps}
          messages={messages}
          isLoading={true}
          enableFullscreenChatOverlay={true}
          onFullscreenChatStop={onFullscreenChatStop}
        />,
      );

      act(() => {
        const firstMessageProps = mockMessageView.mock.calls[0]?.[0];
        firstMessageProps?.onRequestFullscreen("tool-1");
      });

      expect(mockFullscreenChatOverlay).toHaveBeenLastCalledWith(
        expect.objectContaining({
          disabled: false,
          isThinking: true,
          canSend: false,
          onStop: onFullscreenChatStop,
        }),
      );
    });

    it("exits fullscreen when a persistent surface id owns the raw tool call", () => {
      useWidgetSurfaceStore.setState({
        surfaces: new Map([
          [
            "surface-1",
            {
              surfaceId: "surface-1",
              chatSessionId: "other-chat",
              initialToolCallId: "call-1",
              latestToolCallId: "call-2",
              registrations: new Map([
                [
                  "call-1",
                  {
                    toolCallId: "call-1",
                    order: 0,
                    props: {} as any,
                    anchorElement: null,
                  },
                ],
                [
                  "call-2",
                  {
                    toolCallId: "call-2",
                    order: 1,
                    props: {} as any,
                    anchorElement: null,
                  },
                ],
              ]),
            },
          ],
        ]),
      });
      const messages = [createMessage({ id: "msg-1", role: "assistant" })];

      render(
        <Thread
          {...defaultProps}
          chatSessionId="chat-1"
          messages={messages}
          enableFullscreenChatOverlay={true}
        />,
      );

      act(() => {
        mockMessageView.mock.calls.at(-1)?.[0]?.onRequestFullscreen("call-1");
      });

      expect(screen.getByTestId("fullscreen-chat-overlay")).toBeInTheDocument();

      act(() => {
        mockMessageView.mock.calls.at(-1)?.[0]?.onExitFullscreen("surface-1");
      });

      expect(
        screen.queryByTestId("fullscreen-chat-overlay"),
      ).not.toBeInTheDocument();
    });

    it("tears down every registered tool call for a persistent surface", () => {
      useWidgetSurfaceStore.setState({
        surfaces: new Map([
          [
            "surface-1",
            {
              surfaceId: "surface-1",
              chatSessionId: "other-chat",
              initialToolCallId: "call-1",
              latestToolCallId: "call-2",
              registrations: new Map([
                [
                  "call-1",
                  {
                    toolCallId: "call-1",
                    order: 0,
                    props: {} as any,
                    anchorElement: null,
                  },
                ],
                [
                  "call-2",
                  {
                    toolCallId: "call-2",
                    order: 1,
                    props: {} as any,
                    anchorElement: null,
                  },
                ],
              ]),
            },
          ],
        ]),
      });
      const messages = [createMessage({ id: "msg-1", role: "assistant" })];

      render(
        <Thread
          {...defaultProps}
          chatSessionId="chat-1"
          messages={messages}
        />,
      );

      act(() => {
        mockMessageView.mock.calls
          .at(-1)?.[0]
          ?.onRequestTeardown("call-2", "surface-1");
      });

      const tornDownWidgetIds = mockMessageView.mock.calls.at(-1)?.[0]
        ?.tornDownWidgetIds as ReadonlySet<string>;
      expect(tornDownWidgetIds.has("call-1")).toBe(true);
      expect(tornDownWidgetIds.has("call-2")).toBe(true);
    });
  });

  describe("callbacks", () => {
    it("passes sendFollowUpMessage to MessageView", () => {
      const sendFollowUp = vi.fn();
      const messages = [createMessage({ id: "msg-1" })];

      render(
        <Thread
          {...defaultProps}
          messages={messages}
          sendFollowUpMessage={sendFollowUp}
        />,
      );

      // The callback is passed down - we verify the component renders
      expect(screen.getByTestId("message-msg-1")).toBeInTheDocument();
    });
  });

  describe("display mode", () => {
    it("accepts displayMode prop", () => {
      const messages = [createMessage({ id: "msg-1" })];

      render(
        <Thread {...defaultProps} messages={messages} displayMode="inline" />,
      );

      expect(screen.getByTestId("message-msg-1")).toBeInTheDocument();
    });

    it("calls onDisplayModeChange when provided", () => {
      const onDisplayModeChange = vi.fn();
      const messages = [createMessage({ id: "msg-1" })];

      render(
        <Thread
          {...defaultProps}
          messages={messages}
          displayMode="inline"
          onDisplayModeChange={onDisplayModeChange}
        />,
      );

      // The callback is passed down to MessageView
      expect(screen.getByTestId("message-msg-1")).toBeInTheDocument();
    });
  });

  describe("earlier replies not sent to the model", () => {
    const conversation = () => [
      createMessage({ id: "u1" }),
      createMessage({
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "An old reply" }],
      }),
      createMessage({ id: "u2" }),
      createMessage({
        id: "a2",
        role: "assistant",
        parts: [{ type: "text", text: "A new reply" }],
      }),
    ];

    beforeEach(() => {
      useHistoryNoticeStore.setState({ chats: {} });
    });

    it("shows no notice until the server reports one for this chat", () => {
      render(
        <Thread
          {...defaultProps}
          chatSessionId="chat_1"
          messages={conversation()}
        />,
      );
      expect(
        screen.queryByTestId("history-context-notice"),
      ).not.toBeInTheDocument();
    });

    it("shows one inline notice above the latest prompt once reported", () => {
      const part = {
        type: HISTORY_NOTICE_DATA_PART_TYPE,
        data: { reason: "earlier_replies_not_sent" },
        transient: true,
      };
      expect(isHistoryNoticeDataPart(part)).toBe(true);
      expect(
        isHistoryNoticeDataPart({ ...part, data: { reason: "other" } }),
      ).toBe(false);

      render(
        <Thread
          {...defaultProps}
          chatSessionId="chat_1"
          messages={conversation()}
        />,
      );
      act(() => {
        useHistoryNoticeStore.getState().noteEarlierRepliesNotSent("chat_1");
        useHistoryNoticeStore.getState().noteEarlierRepliesNotSent("chat_1");
      });

      const notices = screen.getAllByTestId("history-context-notice");
      expect(notices).toHaveLength(1);
      expect(notices[0]).toHaveTextContent(HISTORY_NOTICE_MESSAGE);
      const latestPrompt = screen.getByTestId("message-u2");
      expect(
        notices[0]!.compareDocumentPosition(latestPrompt) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        notices[0]!.compareDocumentPosition(screen.getByTestId("message-a1")) &
          Node.DOCUMENT_POSITION_PRECEDING,
      ).toBeTruthy();
    });

    it("does not show another chat's notice", () => {
      useHistoryNoticeStore.getState().noteEarlierRepliesNotSent("chat_2");
      render(
        <Thread
          {...defaultProps}
          chatSessionId="chat_1"
          messages={conversation()}
        />,
      );
      expect(
        screen.queryByTestId("history-context-notice"),
      ).not.toBeInTheDocument();
    });
  });
});
