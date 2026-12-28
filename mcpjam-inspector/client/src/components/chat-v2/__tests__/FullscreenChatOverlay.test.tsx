import type { HarnessStartupPhase } from "@/shared/harness-startup";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ReactElement } from "react";
import { flushSync } from "react-dom";
import type { UIMessage } from "@ai-sdk/react";

import {
  ScenarioHostStyleProvider,
  ScenarioHostThemeProvider,
} from "@/contexts/scenario-client-style-context";
import {
  useAppToolInvocationLog,
  useAppToolsRegistry,
} from "@/components/chat-v2/thread/mcp-apps/app-tools-registry";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { FullscreenChatOverlay } from "../fullscreen-chat-overlay";
import { makeAppInstance } from "@/test/factories";
import { AppSessionScopeContext } from "../thread/app-session-scope";
import { TRANSCRIPT_TOOL_VIEWS, withDevtools } from "@/test/devtools";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";

// Mock loading-indicator-content so the test can assert which brand path
// LoadingIndicatorContent took without depending on the registry's actual
// indicator markup. The mock renders the host-style id from context (via a
// shared helper) or falls back to "default".
vi.mock("../shared/loading-indicator-content", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../shared/loading-indicator-content")
    >();
  const { useScenarioHostStyle } = await import(
    "@/contexts/scenario-client-style-context"
  );
  return {
    ...actual,
    LoadingIndicatorContent: ({
      modelProvider,
      startupPhase,
    }: {
      className?: string;
      modelProvider?: string | null;
      startupPhase?: HarnessStartupPhase | null;
    }) => {
      const hostStyle = useScenarioHostStyle();
      if (startupPhase) return <actual.LoadingIndicatorContent modelProvider={modelProvider} startupPhase={startupPhase} />;
      let resolved: string | null = hostStyle;
      if (!resolved && modelProvider) {
        const normalized = modelProvider.toLowerCase();
        if (normalized === "openai") resolved = "chatgpt";
        else if (normalized === "anthropic") resolved = "claude";
      }
      const variant =
        resolved === "claude"
          ? "claude-mark"
          : resolved === "chatgpt"
          ? "chatgpt-dot"
          : "default";
      return <div data-testid={`loading-indicator-${variant}`} />;
    },
    useResolvedHostStyleForIndicator: (modelProvider?: string | null) => {
      const hostStyle = useScenarioHostStyle();
      if (hostStyle) return hostStyle;
      if (!modelProvider) return null;
      const normalized = modelProvider.toLowerCase();
      if (normalized === "openai") return "chatgpt";
      if (normalized === "anthropic") return "claude";
      return null;
    },
  };
});

vi.mock("@/lib/client-styles/indicators/claude-mark", () => ({
  ClaudeMarkIndicator: () => <div data-testid="claude-indicator" />,
}));

describe("FullscreenChatOverlay", () => {
  beforeEach(() => {
    useAppToolsRegistry.setState({
      activeBridgeByParent: new Map(),
      aliases: new Map(),
      instancesByBridgeId: new Map(),
      pendingControllers: new Map(),
    });
    useAppToolInvocationLog.getState().clear();
  });

  const createMessage = (overrides: Partial<UIMessage> = {}): UIMessage => ({
    id: `msg-${Math.random().toString(36).slice(2)}`,
    role: "user",
    parts: [{ type: "text", text: "Hello" }],
    ...overrides,
  });

  const defaultProps = {
    messages: [] as UIMessage[],
    open: true,
    onOpenChange: vi.fn(),
    input: "",
    onInputChange: vi.fn(),
    placeholder: "Message…",
    disabled: false,
    canSend: false,
    isThinking: false,
    onStop: vi.fn(),
    onSend: vi.fn(),
  };

  const renderWithProviders = (ui: ReactElement) =>
    render(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        {ui}
      </PreferencesStoreProvider>
    );

  const renderWithHostStyle = (
    hostStyle: "chatgpt" | "claude",
    theme: "light" | "dark",
    ui: ReactElement
  ) =>
    renderWithProviders(
      <ScenarioHostStyleProvider value={hostStyle}>
        <ScenarioHostThemeProvider value={theme}>{ui}</ScenarioHostThemeProvider>
      </ScenarioHostStyleProvider>
    );

  it.each([false, true])("keeps draft context visible and removable with collapsed messages (contained=%s)", (contained) => {
    const removeMention = vi.fn();
    const removeApp = vi.fn();
    const removeOtherApp = vi.fn();
    const view = renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        open={false}
        contained={contained}
        contextAttachments={[
          { id: "mention", title: "Design notes", remove: removeMention },
          { id: "first-a", title: "Bearing", group: { id: "first", title: "Parts", removeAll: removeApp }, block: { kind: "text", detail: "8mm bearing" } },
          { id: "first-b", title: "Preview", group: { id: "first", title: "Parts", removeAll: removeApp }, block: { kind: "image", format: "PNG" } },
          { id: "second", title: "Washer", group: { id: "second", title: "Parts", removeAll: removeOtherApp } },
        ]}
      />,
    );
    const composer = within(screen.getByTestId("fullscreen-composer"));
    expect(composer.getByText("Design notes")).toBeVisible();
    expect(composer.getAllByTestId("context-group-chip")).toHaveLength(2);
    fireEvent.click(composer.getByRole("button", { name: "Parts context, 2 items" }));
    expect(screen.getByText("8mm bearing")).toBeVisible();
    expect(screen.getByText("PNG")).toBeVisible();
    fireEvent.click(composer.getAllByRole("button", { name: "Remove all Parts context" })[0]);
    expect(removeApp).toHaveBeenCalledOnce();
    expect(removeOtherApp).not.toHaveBeenCalled();
    fireEvent.click(composer.getByRole("button", { name: "Remove Design notes" }));
    expect(removeMention).toHaveBeenCalledOnce();

    view.rerender(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        <FullscreenChatOverlay {...defaultProps} open={false} contained={contained} contextAttachments={[]} />
      </PreferencesStoreProvider>,
    );
    expect(screen.queryByText("Design notes")).not.toBeInTheDocument();
    expect(screen.queryByTestId("context-group-chip")).not.toBeInTheDocument();
  });

  it("shows a startup phase immediately and restores the brand indicator when it ends", () => {
    const view = renderWithProviders(
      <FullscreenChatOverlay {...defaultProps} isThinking modelProvider="openai" startupPhase="computer" />,
    );
    expect(screen.getByText("Starting your computer…")).toBeInTheDocument();
    expect(screen.queryByTestId("loading-indicator-chatgpt-dot")).not.toBeInTheDocument();
    view.rerender(
      <PreferencesStoreProvider themeMode="light" themePreset="default">
        <FullscreenChatOverlay {...defaultProps} isThinking modelProvider="openai" startupPhase={null} />
      </PreferencesStoreProvider>,
    );
    expect(screen.queryByText("Starting your computer…")).not.toBeInTheDocument();
    expect(screen.getByTestId("loading-indicator-chatgpt-dot")).toBeInTheDocument();
  });

  it("shows a standalone Claude placeholder row before the first assistant token appears", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="claude">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[createMessage({ id: "msg-1", role: "user" })]}
          isThinking={true}
        />
      </ScenarioHostStyleProvider>
    );

    expect(screen.getByTestId("fullscreen-thinking-row")).toBeInTheDocument();
    expect(
      screen.getByTestId("loading-indicator-claude-mark")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("fullscreen-claude-footer")
    ).not.toBeInTheDocument();
  });

  it("shows a standalone GPT pulse before the first assistant token appears", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="chatgpt">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[createMessage({ id: "msg-1", role: "user" })]}
          isThinking={true}
        />
      </ScenarioHostStyleProvider>
    );

    expect(screen.getByTestId("fullscreen-thinking-row")).toBeInTheDocument();
    expect(
      screen.getByTestId("loading-indicator-chatgpt-dot")
    ).toBeInTheDocument();
  });

  it("hides the GPT pulse once assistant preview text is visible while streaming", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="chatgpt">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
            createMessage({ id: "msg-1", role: "user" }),
            createMessage({
              id: "msg-2",
              role: "assistant",
              parts: [{ type: "text", text: "Streaming..." }],
            }),
          ]}
          isThinking={true}
        />
      </ScenarioHostStyleProvider>
    );

    expect(
      screen.queryByTestId("fullscreen-thinking-row")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("loading-indicator-chatgpt-dot")
    ).not.toBeInTheDocument();
  });

  it("keeps tool-only assistant activity visible while streaming", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="chatgpt">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
            createMessage({ id: "msg-1", role: "user" }),
            createMessage({
              id: "msg-2",
              role: "assistant",
              parts: [
                {
                  type: "dynamic-tool",
                  toolName: "search_docs",
                  toolCallId: "tool-1",
                  state: "input-streaming",
                  input: {},
                } as any,
              ],
            }),
          ]}
          isThinking={true}
        />
      </ScenarioHostStyleProvider>
    );

    expect(screen.getByText("search_docs")).toBeInTheDocument();
    expect(screen.getByTitle("Input streaming")).toBeInTheDocument();
    expect(
      screen.queryByTestId("fullscreen-thinking-row")
    ).not.toBeInTheDocument();
  });

  it("renders assistant markdown like thread text parts", () => {
    renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[
          createMessage({ id: "msg-1", role: "user" }),
          createMessage({
            id: "msg-2",
            role: "assistant",
            parts: [{ type: "text", text: "Invoked `start_game`" }],
          }),
        ]}
      />
    );

    expect(screen.getByText("start_game")).toBeInTheDocument();
    expect(screen.queryByText(/`start_game`/)).not.toBeInTheDocument();
  });

  it("keeps tool-only assistant output details collapsed until expanded", () => {
    // The Playground's overlay, whose tool cards open to their details.
    const PlaygroundTools = withDevtools(
      createPlaygroundTools("playground", TRANSCRIPT_TOOL_VIEWS),
    );
    renderWithProviders(
      <PlaygroundTools>
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[
          createMessage({ id: "msg-1", role: "user" }),
          createMessage({
            id: "msg-2",
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolName: "search_docs",
                toolCallId: "tool-1",
                state: "output-available",
                input: {},
                output: {
                  content: [{ type: "text", text: "Found the matching doc." }],
                },
              } as any,
            ],
          }),
        ]}
      />
      </PlaygroundTools>
    );

    expect(screen.getByText("search_docs")).toBeInTheDocument();
    expect(screen.queryByText("Result")).not.toBeInTheDocument();

    const toolHeader = screen.getByText("search_docs").closest('[role="button"]');
    expect(toolHeader).not.toBeNull();
    fireEvent.click(toolHeader!);

    expect(screen.getByText("Result")).toBeInTheDocument();
  });

  it("keeps assistant content visible when a tool part is added to the same message", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="claude">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
            createMessage({ id: "msg-1", role: "user" }),
            createMessage({
              id: "msg-2",
              role: "assistant",
              content: "Let me check the board state." as any,
              parts: [
                {
                  type: "dynamic-tool",
                  toolName: "make_move",
                  toolCallId: "tool-1",
                  state: "output-available",
                  input: {},
                } as any,
              ],
            } as Partial<UIMessage>),
          ]}
          isThinking={true}
        />
      </ScenarioHostStyleProvider>
    );

    expect(
      screen.getByText("Let me check the board state.")
    ).toBeInTheDocument();
    expect(screen.getByText("make_move")).toBeInTheDocument();
    expect(screen.queryByText("Used make_move")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("fullscreen-thinking-row")
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("fullscreen-claude-footer")
    ).toBeInTheDocument();
  });

  it("resolves app-provided tool aliases in fullscreen tool cards", () => {
    useAppToolsRegistry.setState({
      activeBridgeByParent: new Map([["parent-1", "bridge-1"]]),
      aliases: new Map([
        [
          "app_951c1f5d",
          {
            alias: "app_951c1f5d",
            bridgeId: "bridge-1",
            rawName: "move_piece",
            readOnly: false,
          },
        ],
      ]),
      instancesByBridgeId: new Map([
        [
          "bridge-1",
          {
            appName: "Chess",
            bridge: {} as any,
            bridgeId: "bridge-1",
            parentToolCallId: "parent-1",
            registeredAtMs: Date.now(),
            serverId: "server-1",
            surface: "inline",
            tools: [],
          },
        ],
      ]),
      pendingControllers: new Map(),
    });

    renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[
          createMessage({ id: "msg-1", role: "user" }),
          createMessage({
            id: "msg-2",
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolName: "app_951c1f5d",
                toolCallId: "tool-1",
                state: "output-available",
                input: {},
              } as any,
            ],
          }),
        ]}
      />
    );

    expect(screen.getByText("move_piece")).toBeInTheDocument();
    expect(screen.getByText("from Chess")).toBeInTheDocument();
    expect(screen.queryByText(/app_951c1f5d/)).not.toBeInTheDocument();
  });

  it.each(["explicit", "inherited"])(
    "keeps pending App tool labels on a conflict continuation with %s scope",
    async (scopeSource) => {
      useAppToolsRegistry.getState().setEnabled(true);
      await act(async () => useAppToolsRegistry.getState().registerInstance(
        makeAppInstance({ chatSessionId: "source", appName: "Chess" }),
      ));
      const alias = [...useAppToolsRegistry.getState().aliases.keys()][0];
      expect(alias).toBeTruthy();
      renderWithProviders(
        <AppSessionScopeContext.Provider value={scopeSource === "inherited" ? "source" : undefined}>
          <FullscreenChatOverlay
            {...defaultProps}
            chatSessionId="fork-row"
            appSessionScopeId={scopeSource === "explicit" ? "source" : undefined}
            messages={[createMessage({
              role: "assistant",
              parts: [{ type: "dynamic-tool", toolCallId: "pending", toolName: alias, state: "input-available", input: {} }],
            })]}
          />
        </AppSessionScopeContext.Provider>,
      );
      expect(screen.getByText("make_move")).toBeInTheDocument();
      expect(screen.getByText("from Chess")).toBeInTheDocument();
      expect(screen.queryByText(alias)).not.toBeInTheDocument();
    },
  );

  it("keeps the GPT pulse hidden after the response finishes", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="chatgpt">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
            createMessage({ id: "msg-1", role: "user" }),
            createMessage({
              id: "msg-2",
              role: "assistant",
              parts: [{ type: "text", text: "Done." }],
            }),
          ]}
          isThinking={false}
        />
      </ScenarioHostStyleProvider>
    );

    expect(
      screen.queryByTestId("fullscreen-thinking-row")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("loading-indicator-chatgpt-dot")
    ).not.toBeInTheDocument();
  });

  it("keeps autoscrolling as the latest assistant text grows", () => {
    const hadScrollIntoView = "scrollIntoView" in Element.prototype;
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });

    try {
      const userMessage = createMessage({ id: "msg-1", role: "user" });
      const assistantMessage = (text: string) =>
        createMessage({
          id: "msg-2",
          role: "assistant",
          parts: [{ type: "text", text }],
        });

      const { rerender } = renderWithProviders(
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[userMessage, assistantMessage("First chunk")]}
          isThinking={true}
        />
      );

      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      rerender(
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
            userMessage,
            assistantMessage("First chunk\nMore streamed content"),
          ]}
          isThinking={true}
        />
      );

      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    } finally {
      if (hadScrollIntoView) {
        Object.defineProperty(Element.prototype, "scrollIntoView", {
          configurable: true,
          value: originalScrollIntoView,
        });
      } else {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
    }
  });

  it("moves the Claude mascot onto the latest assistant bubble while streaming", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="claude">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
            createMessage({ id: "msg-1", role: "user" }),
            createMessage({
              id: "msg-2",
              role: "assistant",
              parts: [{ type: "text", text: "Streaming..." }],
            }),
          ]}
          isThinking={true}
        />
      </ScenarioHostStyleProvider>
    );

    expect(
      screen.queryByTestId("fullscreen-thinking-row")
    ).not.toBeInTheDocument();
    expect(
      screen.getByTestId("fullscreen-claude-footer")
    ).toBeInTheDocument();
    expect(screen.getByTestId("claude-indicator")).toBeInTheDocument();
  });

  it("clears the Claude footer once loading finishes", () => {
    renderWithProviders(
      <ScenarioHostStyleProvider value="claude">
        <FullscreenChatOverlay
          {...defaultProps}
          messages={[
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
          ]}
          isThinking={false}
        />
      </ScenarioHostStyleProvider>
    );

    expect(
      screen.queryByTestId("fullscreen-thinking-row")
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("fullscreen-claude-footer")
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("claude-indicator")).not.toBeInTheDocument();
  });

  it("uses Claude host shell colors in the fullscreen overlay", () => {
    renderWithHostStyle(
      "claude",
      "light",
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[createMessage({ id: "msg-1", role: "user" })]}
        input="Follow up"
        canSend={true}
      />
    );

    expect(screen.getByTestId("fullscreen-composer")).toHaveClass(
      "scenario-host-composer"
    );
    expect(screen.getByTestId("fullscreen-composer")).toHaveStyle(
      "background-color: rgba(249, 247, 243, 1)"
    );
  });

  it("uses Claude dark host thread colors on the fullscreen composer", () => {
    renderWithHostStyle(
      "claude",
      "dark",
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[createMessage({ id: "msg-1", role: "user" })]}
        input="Follow up"
        canSend={true}
      />
    );

    expect(screen.getByTestId("fullscreen-composer")).toHaveClass(
      "scenario-host-composer"
    );
    expect(screen.getByTestId("fullscreen-composer")).toHaveStyle(
      "background-color: rgba(38, 38, 36, 1)"
    );
  });

  it("uses ChatGPT light host thread colors on the fullscreen composer", () => {
    renderWithHostStyle(
      "chatgpt",
      "light",
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[createMessage({ id: "msg-1", role: "user" })]}
        input="Follow up"
        canSend={true}
      />
    );

    expect(screen.getByTestId("fullscreen-composer")).toHaveClass(
      "scenario-host-composer"
    );
    expect(screen.getByTestId("fullscreen-composer")).toHaveStyle(
      "background-color: rgba(255, 255, 255, 1)"
    );
  });

  it("uses ChatGPT dark host thread colors on the fullscreen composer", () => {
    renderWithHostStyle(
      "chatgpt",
      "dark",
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[createMessage({ id: "msg-1", role: "user" })]}
        input="Follow up"
        canSend={true}
      />
    );

    expect(screen.getByTestId("fullscreen-composer")).toHaveClass(
      "scenario-host-composer"
    );
    expect(screen.getByTestId("fullscreen-composer")).toHaveStyle(
      "background-color: rgba(33, 33, 33, 1)"
    );
  });

  it("keeps the default fullscreen composer styling when no host style is active", () => {
    renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        messages={[createMessage({ id: "msg-1", role: "user" })]}
        input="Follow up"
        canSend={true}
      />
    );

    expect(screen.getByTestId("fullscreen-composer")).toHaveClass(
      "rounded-full",
      "bg-background/95"
    );
  });

  it("keeps the fullscreen textarea editable while thinking", () => {
    renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        input="Draft while thinking"
        isThinking={true}
      />
    );

    expect(screen.getByPlaceholderText("Message…")).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Stop generating" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Send message" })
    ).not.toBeInTheDocument();
  });

  it("calls onStop from the fullscreen composer while thinking", () => {
    const onStop = vi.fn();

    renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        input="Draft while thinking"
        isThinking={true}
        onStop={onStop}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Stop generating" }));

    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("preserves the draft and re-enables send after thinking stops", () => {
    const { rerender } = renderWithProviders(
      <FullscreenChatOverlay
        {...defaultProps}
        input="Draft while thinking"
        isThinking={true}
      />
    );

    expect(screen.getByPlaceholderText("Message…")).toHaveValue(
      "Draft while thinking"
    );

    rerender(
      <FullscreenChatOverlay
        {...defaultProps}
        input="Draft while thinking"
        canSend={true}
        isThinking={false}
      />
    );

    expect(screen.getByPlaceholderText("Message…")).toHaveValue(
      "Draft while thinking"
    );
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  describe("notice slot", () => {
    // The overlay REPLACES the docked composer, so anything that disables Send
    // has to be able to state its case — and offer its way out — here. Without
    // this slot a gate whose control lives in the docked composer leaves the
    // user unable to send AND unable to un-disable sending.
    it("renders the notice above the composer", () => {
      renderWithProviders(
        <FullscreenChatOverlay
          {...defaultProps}
          notice={<div data-testid="test-notice">Continue here?</div>}
        />
      );

      const notice = screen.getByTestId("test-notice");
      expect(notice).toBeInTheDocument();
      // Interactive, not decoration: it sits inside the pinned, clickable
      // shell rather than under the `pointer-events-none` backdrop.
      expect(screen.getByTestId("fullscreen-composer-notice")).toContainElement(
        notice,
      );
    });

    it("keeps the notice visible when the thread is collapsed", () => {
      // Collapsed is exactly the state in which the composer is all there is,
      // so a notice that lived inside the message list would vanish.
      renderWithProviders(
        <FullscreenChatOverlay
          {...defaultProps}
          open={false}
          messages={[createMessage()]}
          notice={<div data-testid="test-notice">Continue here?</div>}
        />
      );

      expect(screen.getByTestId("test-notice")).toBeInTheDocument();
    });

    it("renders nothing extra when there is no notice", () => {
      renderWithProviders(<FullscreenChatOverlay {...defaultProps} />);

      expect(
        screen.queryByTestId("fullscreen-composer-notice"),
      ).not.toBeInTheDocument();
    });
  });

  // PLB-456: the same refusal and spinner as the docked composer while a send
  // is being prepared.
  describe("send in progress", () => {
    it("shows a disabled spinner and ignores Enter and submit", () => {
      const onSend = vi.fn();
      renderWithProviders(
        <FullscreenChatOverlay
          {...defaultProps}
          input="Follow up"
          canSend={true}
          isSubmitting={true}
          onSend={onSend}
        />,
      );

      const sending = screen.getByRole("button", { name: "Cancel sending" });
      expect(sending).toBeDisabled();
      expect(sending.querySelector("svg.animate-spin")).not.toBeNull();
      fireEvent.keyDown(screen.getByPlaceholderText("Message…"), {
        key: "Enter",
      });
      fireEvent.submit(screen.getByTestId("fullscreen-composer"));
      expect(onSend).not.toHaveBeenCalled();
    });

    it("cancels the send and focuses the text box when the spinner is clicked", () => {
      const onCancelSubmit = vi.fn();
      renderWithProviders(
        <FullscreenChatOverlay
          {...defaultProps}
          input="Follow up"
          canSend={true}
          isSubmitting={true}
          onCancelSubmit={onCancelSubmit}
        />,
      );

      // A click focuses the button it lands on.
      const cancel = screen.getByRole("button", { name: "Cancel sending" });
      cancel.focus();
      fireEvent.click(cancel);

      expect(onCancelSubmit).toHaveBeenCalledTimes(1);
      expect(screen.getByPlaceholderText("Message…")).toHaveFocus();
    });

    it("does not send when Send takes the place of the clicked Cancel sending", () => {
      const onSend = vi.fn();
      // A browser renders the cancel before the click's default action runs;
      // flushSync does the same here.
      function Overlay() {
        const [isSubmitting, setIsSubmitting] = useState(true);
        return (
          <FullscreenChatOverlay
            {...defaultProps}
            input="Follow up"
            canSend={true}
            isSubmitting={isSubmitting}
            onSend={onSend}
            onCancelSubmit={() => flushSync(() => setIsSubmitting(false))}
          />
        );
      }
      renderWithProviders(<Overlay />);

      fireEvent.click(screen.getByRole("button", { name: "Cancel sending" }));

      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeEnabled();
      expect(onSend).not.toHaveBeenCalled();
    });

    it("sends on Enter again once the preparation is over", () => {
      const onSend = vi.fn();
      renderWithProviders(
        <FullscreenChatOverlay
          {...defaultProps}
          input="Follow up"
          canSend={true}
          isSubmitting={false}
          onSend={onSend}
        />,
      );

      fireEvent.keyDown(screen.getByPlaceholderText("Message…"), {
        key: "Enter",
      });
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeEnabled();
    });
  });
});
