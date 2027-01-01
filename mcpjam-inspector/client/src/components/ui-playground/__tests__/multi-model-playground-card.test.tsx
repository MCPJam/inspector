import { eventAgent } from "@/components/playground/events/event-agent-bridge";
import { useCallback, useMemo, useRef, useState } from "react";
import { createCompareBroadcast } from "../compare-broadcast";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessage } from "ai";
import { MultiModelPlaygroundCard } from "../multi-model-playground-card";
import { CompareElicitationQueue } from "../compare-elicitation-queue";
import { getScenarioShellStyle } from "@/lib/scenario-client-style";
import type { MultiModelCardSummary } from "@/components/chat-v2/model-compare-card-header";
import type { BroadcastChatTurnRequest } from "@/components/chat-v2/multi-model-chat-card";
import { showPluginNotice } from "@/lib/plugins/plugin-notice-display";
import type { LiveChatTraceEnvelope } from "@/shared/live-chat-trace";
import { useBrowserComparisonStore } from "@/stores/browser-comparison-store";
import { usePaneDisplay } from "@/contexts/pane-display-context";
import { useHarnessApprovalStop } from "@/hooks/use-harness-approval-stop";
import type { LocalHarnessAvailabilityView } from "@/lib/local-harness-consent";

const localConsent = vi.hoisted(() => ({
  pending: false,
  availability: vi.fn(),
  query: vi.fn(async () => []),
  mutation: vi.fn(async () => "cancelled"),
}));
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useConvex: () => localConsent,
}));
vi.mock("@/hooks/useComputersEnabled", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/useComputersEnabled")>(),
  useLocalHarnessRollouts: () => ({ codex: true, opencode: true }),
}));
vi.mock("@/lib/local-harness-consent", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/local-harness-consent")>(),
  fetchLocalHarnessAvailability: localConsent.availability,
}));

const composition = vi.hoisted(() => ({ wanted: false, failed: false, blockingError: undefined as string | undefined, inputs: vi.fn() }));
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));

vi.mock("@/hooks/use-playground-hidden-environment", () => ({
  usePlaygroundHiddenEnvironment: (input: { computerAttached?: boolean }) => {
    composition.inputs(input);
    return ({
    wanted: composition.wanted,
    failed: composition.failed,
    blockingError: composition.blockingError,
    environmentId: "env_column",
    pluginServerIds: ["plugin_server"],
    pluginServers: [{ serverId: "plugin_server", name: "Plugin" }],
    venue: "hosted",
  });
  },
}));

vi.mock("@/lib/plugins/plugin-notice-display", () => ({ showPluginNotice: vi.fn() }));

const traceCost = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/useTraceCostEnabled", () => ({
  useTraceCostEnabled: () => traceCost.on,
}));

vi.mock("use-stick-to-bottom", () => {
  const StickToBottomComponent = ({
    children,
  }: {
    children: import("react").ReactNode;
  }) => <div data-testid="stick-to-bottom">{children}</div>;
  StickToBottomComponent.Content = ({
    children,
  }: {
    children: import("react").ReactNode;
  }) => <div>{children}</div>;

  return {
    StickToBottom: StickToBottomComponent,
    useStickToBottomContext: () => ({
      isAtBottom: true,
      scrollToBottom: vi.fn(),
    }),
  };
});

const { historyDetail } = vi.hoisted(() => ({ historyDetail: vi.fn() }));
vi.mock("@/components/chat-v2/history/chat-history-prefetch", () => ({
  getCachedChatHistoryDetail: historyDetail,
}));
let sessionModel: { id: string; name: string; provider: string; hosted?: boolean } | undefined;
const emptyMessages: UIMessage[] = [];
const mockUseChatSession = {
  loadChatSession: vi.fn().mockResolvedValue(undefined),
  // Elicitation surface (hosted). These suites never elicit, but the shape
  // must match the hook's contract or the dialog crashes on undefined.
  pendingElicitations: [],
  respondToElicitation: vi.fn(),
  elicitationResponding: false,
  urlElicitationRequired: [],
  dismissUrlElicitationRequired: vi.fn(),
  hiddenEnvironmentActive: false,
  isSessionBootstrapComplete: true,
  submitBlocked: false,
  submitBlockReason: undefined,
  // The hook resolves the card's own row; a lazy read because `model` is
  // declared below this mock.
  get selectedModel() {
    return sessionModel ?? model;
  },
  // Tests restore the mock with `Object.assign`; writing the card's own row
  // back clears the per-test override.
  set selectedModel(value: typeof sessionModel) {
    sessionModel = value === model ? undefined : value;
  },
  messages: emptyMessages,
  setMessages: vi.fn(),
  sendMessage: vi.fn(),
  stop: vi.fn(),
  status: "ready",
  error: undefined,
  chatSessionId: "chat-session-1",
  appSessionScopeId: "app-owner-1",
  toolsMetadata: {},
  toolServerMap: {},
  liveTraceEnvelope: null,
  requestPayloadHistory: [],
  hasTraceSnapshot: false,
  hasLiveTimelineContent: false,
  traceViewsSupported: true,
  isStreaming: false,
  addToolApprovalResponse: vi.fn(),
  systemPrompt: "",
  startChatWithMessages: vi.fn(),
};

const lane = vi.hoisted(() => ({
  chatOptions: vi.fn(),
  owner: vi.fn(),
  view: vi.fn(),
  modelPorts: vi.fn(),
  thread: vi.fn(),
}));
vi.mock("@/components/host-workspace/OwnedModelApp", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/host-workspace/OwnedModelApp")>(),
  OwnedModelAppPortsProvider: ({ value, children }: {
    value: import("@/components/host-workspace/OwnedModelApp").OwnedModelAppPorts;
    children: import("react").ReactNode;
  }) => {
    lane.modelPorts(value);
    return children;
  },
}));
vi.mock("@/hooks/use-chat-session", () => ({
  useChatSession: (options: Parameters<typeof import("@/hooks/use-chat-session").useChatSession>[0]) => {
    lane.chatOptions(options);
    const hostId = options.hostedContext?.hostId;
    const harnessId = hostId === "codex" ? "codex" : "opencode";
    const [messages, setMessages] = useState<UIMessage[]>(() => [{
      id: "assistant", role: "assistant", parts: [{
        type: "dynamic-tool", toolName: "write", toolCallId: "tool",
        state: "approval-requested", input: {}, approval: { id: `approval-${hostId}` },
      }],
    }]);
    useHarnessApprovalStop({
      owner: localConsent.pending && hostId !== "claude" ? {
        projectId: "project-1", chatSessionId: `chat-${hostId}`, harnessId,
      } : null,
      dispatchBlocked: useRef(false),
      localConsentRevoked: options.localHarnessExecution?.consentRevoked,
      messages: localConsent.pending ? messages : emptyMessages,
      setMessages,
    });
    return localConsent.pending ? { ...mockUseChatSession, messages, setMessages } : mockUseChatSession;
  },
}));
vi.mock("@/components/host-workspace/ThreadAppPanel", () => ({
  useThreadAppWorkspace: (scope: unknown, servers: unknown, options: unknown) => {
    lane.owner(scope, servers, options);
    return { scope, contextReferences: scope ? ["lane-context"] : [] };
  },
}));
vi.mock("@/components/host-workspace/CompareLaneWorkspace", () => ({
  CompareLaneWorkspace: (props: {
    apps: unknown;
    showDiagnostics: boolean;
    diagnostics: import("react").ReactNode;
    children: import("react").ReactNode;
  }) => {
    lane.view(props);
    return props.showDiagnostics ? props.diagnostics : props.children;
  },
}));

vi.mock("@/components/chat-v2/thread", () => ({
  Thread: (props: { messages: UIMessage[] }) => {
    const display = usePaneDisplay();
    lane.thread(props);
    return <div data-testid="thread" data-pane-theme={display?.theme}>
      {localConsent.pending ? props.messages[0]?.parts[0]?.type === "dynamic-tool" &&
        props.messages[0].parts[0].state : null}
    </div>;
  },
}));

vi.mock("@/components/evals/trace-viewer", () => ({
  TraceViewer: () => <div data-testid="trace-viewer" />,
}));

vi.mock("@/components/chat-v2/error", () => ({
  ErrorBox: () => <div data-testid="error-box" />,
}));

vi.mock("@/components/chat-v2/shared/chat-helpers", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/chat-v2/shared/chat-helpers")
    >();
  return {
    ...actual,
    formatErrorMessage: () => null,
  };
});

vi.mock("@/components/chat-v2/model-compare-card-header", () => ({
  ModelCompareCardHeader: ({
    model,
    showComparisonChrome = true,
    showTraceTabs,
    identityActions,
    identitySummary,
  }: {
    model: { name: string };
    showComparisonChrome?: boolean;
    showTraceTabs: boolean;
    identityActions?: React.ReactNode;
    identitySummary?: React.ReactNode;
  }) => {
    if (!showComparisonChrome && !showTraceTabs) {
      return null;
    }
    return (
      <div data-testid="compare-card-header">
        {model.name}
        {identityActions}
        {identitySummary}
      </div>
    );
  },
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: <T,>(selector: (state: any) => T): T =>
    selector({ hostCapabilitiesOverride: null }),
}));

vi.mock("@/contexts/scenario-client-style-context", () => ({
  ScenarioHostStyleProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  ScenarioHostThemeProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  ScenarioChatUiOverrideProvider: ({
    children,
  }: {
    children: import("react").ReactNode;
  }) => <>{children}</>,
  useScenarioChatUiOverride: () => undefined,
}));

vi.mock("@/contexts/scenario-client-capabilities-override-context", () => ({
  ScenarioHostCapabilitiesOverrideProvider: ({
    children,
  }: {
    children: import("react").ReactNode;
  }) => <>{children}</>,
  useScenarioHostCapabilitiesOverride: () => undefined,
}));

vi.mock("@/contexts/active-mcp-profile-context", () => ({
  ActiveMcpProfileProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  useActiveMcpProfile: () => undefined,
}));

vi.mock("@/contexts/active-host-client-capabilities-context", () => ({
  ActiveHostCapsResolverScope: ({
    children,
  }: {
    children: import("react").ReactNode;
  }) => <>{children}</>,
}));

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: () => null,
}));

const model = {
  id: "openai/gpt-5-mini",
  name: "GPT-5 Mini",
  provider: "openai" as const,
};

function Harness({
  browserWorkspace,
  extensionBinding,
  selection,
  compareKind = "model",
  broadcastRequest = null,
  deterministicExecutionRequest = null,
  onSendReadinessChange,
  active,
  readinessNotice,
  claimBroadcastDelivery,
  hostCapsResolver,
  pluginComputerAttached,
  renderPaneHeader,
  playgroundFormConsumer = false,
  theme = "light",
}: {
  playgroundFormConsumer?: boolean;
  theme?: "light" | "dark";
  renderPaneHeader?: Parameters<
    typeof MultiModelPlaygroundCard
  >[0]["renderPaneHeader"];
  hostCapsResolver?: Parameters<typeof MultiModelPlaygroundCard>[0]["hostCapsResolver"];
  pluginComputerAttached?: boolean;
  active?: boolean;
  readinessNotice?: string;
  claimBroadcastDelivery?: Parameters<typeof MultiModelPlaygroundCard>[0]["claimBroadcastDelivery"];
  broadcastRequest?: Parameters<
    typeof MultiModelPlaygroundCard
  >[0]["broadcastRequest"];
  deterministicExecutionRequest?: Parameters<
    typeof MultiModelPlaygroundCard
  >[0]["deterministicExecutionRequest"];
  onSendReadinessChange?: Parameters<
    typeof MultiModelPlaygroundCard
  >[0]["onSendReadinessChange"];
  selection?: Parameters<typeof MultiModelPlaygroundCard>[0]["selection"];
  compareKind?: "model" | "host";
  browserWorkspace?: { id: string; order: number; clientCount: number };
  extensionBinding?: Parameters<
    typeof MultiModelPlaygroundCard
  >[0]["extensionBinding"];
}) {
  const [summaries, setSummaries] = useState<
    Record<string, MultiModelCardSummary>
  >({});
  const [messageFlags, setMessageFlags] = useState<Record<string, boolean>>({});
  const delivery = useMemo(
    () => broadcastRequest ? createCompareBroadcast(broadcastRequest, ["test-lane"]) : null,
    [broadcastRequest],
  );
  const claimDefault = useCallback(
    (request: NonNullable<typeof broadcastRequest>) => delivery?.claim(request, "test-lane") ?? false,
    [delivery],
  );

  return (
    <div>
      <div data-testid="summary-count">{Object.keys(summaries).length}</div>
      <div data-testid="message-flag-count">
        {Object.keys(messageFlags).length}
      </div>
      <MultiModelPlaygroundCard
        playgroundFormConsumer={playgroundFormConsumer}
        active={active}
        renderPaneHeader={renderPaneHeader}
        showIdentityHeader={!!renderPaneHeader}
        hostCapsResolver={hostCapsResolver}
        pluginComputerAttached={pluginComputerAttached}
        readinessNotice={readinessNotice}
        onSendReadinessChange={onSendReadinessChange}
        extensionBinding={extensionBinding}
        browserWorkspace={browserWorkspace}
        hostedContext={{ projectId: "project-1", selectedServerIds: [] }}
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind={compareKind}
        model={model}
        selection={selection}
        comparisonSummaries={Object.values(summaries)}
        selectedServers={[]}
        broadcastRequest={broadcastRequest}
        deterministicExecutionRequest={deterministicExecutionRequest}
        claimBroadcastDelivery={claimBroadcastDelivery ?? claimDefault}
        stopRequestId={0}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme={theme}
        deviceType="mobile"
        onSummaryChange={(summary) =>
          setSummaries((previous) => ({
            ...previous,
            [summary.modelId]: summary,
          }))
        }
        onHasMessagesChange={(modelId, hasMessages) =>
          setMessageFlags((previous) => ({
            ...previous,
            [modelId]: hasMessages,
          }))
        }
      />
    </div>
  );
}

describe("MultiModelPlaygroundCard", () => {
  it("sends an event to a hidden model card with the original turn metadata and drops it on close", async () => {
    const paneId = "model:" + String(model.id);
    const {unmount} = render(<Harness active={false} />);
    const agent = eventAgent(paneId);
    expect(agent?.blockedReason).toBeNull();
    mockUseChatSession.sendMessage.mockResolvedValueOnce(true);
    const event = { name: "build.failed", receivedAt: 1, origin: "server" as const };
    expect(await agent?.send("Report this", () => true, event)).toBe(true);
    expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      text: "Report this", eventAtTurn: event, isCurrent: expect.any(Function),
    }));
    expect(await agent?.send("Stale", () => false, event)).toBe(false);
    unmount();
    expect(eventAgent(paneId)).toBeNull();
  });

  it.each([
    { reset: undefined, keep: true, outcome: "restores" },
    { reset: "reset", keep: false, outcome: "discards" },
    { reset: "conflict-fork", keep: true, outcome: "restores" },
  ])("$outcome context after a refused event with reset=$reset", async ({ reset, keep }) => {
    const previous = mockUseChatSession.messages;
    onTestFinished(() => {
      mockUseChatSession.messages = previous;
    });
    mockUseChatSession.messages = [
      { id: "m", role: "user", parts: [{ type: "text", text: "Show builds" }] },
    ];
    render(<Harness />);
    const context = { structuredContent: { branch: "main" } };
    act(() => lane.thread.mock.calls.at(-1)![0].onModelContextUpdate("builds", context));
    const queued = [{ toolCallId: "builds", context }];
    const send = () => eventAgent("model:" + String(model.id))!.send("Check", () => true);
    mockUseChatSession.sendMessage
      .mockImplementationOnce(async () => {
        if (reset) lane.chatOptions.mock.calls.at(-1)![0].onReset(reset);
        return false;
      })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    await act(async () => { await send(); });
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ widgetModelContext: queued }),
    );
    await act(async () => { await send(); });
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ widgetModelContext: keep ? queued : [] }),
    );
    await act(async () => { await send(); });
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ widgetModelContext: [] }),
    );
  });

  it("drains the latest update even from an earlier sender and restores a thrown send", async () => {
    const previous = mockUseChatSession.messages;
    onTestFinished(() => { mockUseChatSession.messages = previous; });
    mockUseChatSession.messages = [
      { id: "m", role: "user", parts: [{ type: "text", text: "Show builds" }] },
    ];
    render(<Harness />);
    const send = eventAgent("model:" + String(model.id))!.send;
    const context = { structuredContent: { branch: "main" } };
    act(() => lane.thread.mock.calls.at(-1)![0].onModelContextUpdate("builds", context));
    mockUseChatSession.sendMessage.mockRejectedValueOnce(new Error("Stop pending")).mockResolvedValueOnce(true);
    await act(async () => {
      await expect(send("Check", () => true)).rejects.toThrow("Stop pending");
    });
    const expected = expect.objectContaining({widgetModelContext: [{toolCallId: "builds", context}]});
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(expected);
    await act(async () => { await send("Check", () => true); });
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(expected);
  });

  it("explains why a pane cannot send an event", () => {
    const session = { ...mockUseChatSession };
    Object.assign(mockUseChatSession, {submitBlocked: true, submitBlockReason: "Sign in first."});
    onTestFinished(() => { Object.assign(mockUseChatSession, session); });
    render(<Harness />);
    expect(eventAgent("model:" + String(model.id))?.blockedReason).toBe("Sign in first.");
  });

  it("does not restore older app data after another send consumed a newer update", async () => {
    const previous = mockUseChatSession.messages;
    onTestFinished(() => { mockUseChatSession.messages = previous; });
    mockUseChatSession.messages = [
      { id: "m", role: "user", parts: [{ type: "text", text: "Show builds" }] },
    ];
    render(<Harness />);
    const thread = () => lane.thread.mock.calls.at(-1)![0];
    const update = (branch: string) => act(() =>
      thread().onModelContextUpdate("builds", { structuredContent: { branch } }),
    );
    const send = () => eventAgent("model:" + String(model.id))!.send("Check", () => true);
    let refuse!: (value: boolean) => void;
    mockUseChatSession.sendMessage
      .mockReturnValueOnce(new Promise<boolean>((resolve) => { refuse = resolve; }))
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true);
    update("A");
    let pending!: Promise<boolean>;
    act(() => { pending = send(); });
    update("B");
    await act(async () => { await thread().sendFollowUpMessage("new"); });
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ widgetModelContext: [
        { toolCallId: "builds", context: { structuredContent: { branch: "B" } } },
      ] }),
    );
    await act(async () => { refuse(false); await pending; });
    await act(async () => { await send(); });
    expect(mockUseChatSession.sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ widgetModelContext: [] }),
    );
  });

  it("shows its own session's form request and answers it on that session", async () => {
    const previous = mockUseChatSession.pendingElicitations;
    onTestFinished(() => {
      mockUseChatSession.pendingElicitations = previous;
      mockUseChatSession.respondToElicitation.mockReset();
    });
    mockUseChatSession.pendingElicitations = [{
      kind: "request",
      chatSessionId: mockUseChatSession.chatSessionId,
      rendezvousId: "rv-ask-name",
      serverId: "stateless",
      serverName: "stateless",
      mode: "form",
      message: "What's your name?",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      expiresAt: Date.now() + 60_000,
    }] as never;
    render(
      <CompareElicitationQueue>
        <Harness compareKind="host" playgroundFormConsumer />
      </CompareElicitationQueue>,
    );

    expect(await screen.findByText(/What's your name\?/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/name/), { target: { value: "Ada" } });
    fireEvent.click(screen.getByRole("button", { name: /accept/i }));

    await waitFor(() =>
      expect(mockUseChatSession.respondToElicitation).toHaveBeenCalledWith({
        rendezvousId: "rv-ask-name",
        action: "accept",
        content: { name: "Ada" },
      }),
    );
  });

  it("exposes the resolved host pane theme to the widget display context", () => {
    const previousMessages = mockUseChatSession.messages;
    onTestFinished(() => {
      mockUseChatSession.messages = previousMessages;
    });
    mockUseChatSession.messages = [
      { id: "m-1", role: "user", parts: [{ type: "text", text: "Hello" }] },
    ];
    const { rerender } = render(<Harness compareKind="host" theme="dark" />);

    expect(screen.getByTestId("thread")).toHaveAttribute(
      "data-pane-theme",
      "dark",
    );

    rerender(<Harness compareKind="host" theme="light" />);
    expect(screen.getByTestId("thread")).toHaveAttribute(
      "data-pane-theme",
      "light",
    );
  });

  it("scopes opposite themes over entire sibling panes without changing the workspace", () => {
    const { container, rerender } = render(
      <div className="app-theme-scope dark" data-testid="workspace">
        <Harness theme="light" />
        <Harness theme="dark" />
      </div>,
    );
    const [light, dark] = screen.getAllByTestId(
      "multi-model-playground-card-root",
    );
    const expectedStyle = getScenarioShellStyle("chatgpt", "light");

    expect(light).toHaveClass(
      "app-theme-scope",
      "bg-background",
      "text-foreground",
    );
    expect(light).not.toHaveClass("dark");
    expect(light).toHaveAttribute("data-thread-theme", "light");
    expect(light.style.colorScheme).toBe("light");
    for (const [property, value] of Object.entries(expectedStyle)) {
      expect(light.style.getPropertyValue(property)).toBe(value);
    }
    expect(light).toContainElement(
      screen.getAllByTestId("compare-card-header")[0],
    );
    expect(dark).toHaveClass("app-theme-scope", "dark");
    expect(dark.style.colorScheme).toBe("dark");
    expect(
      container.querySelectorAll(".scenario-host-shell.app-theme-scope"),
    ).toHaveLength(0);

    rerender(
      <div className="app-theme-scope" data-testid="workspace">
        <Harness theme="dark" />
        <Harness theme="light" />
      </div>,
    );
    expect(screen.getByTestId("workspace")).not.toHaveClass("dark");
    expect(light).toHaveClass("dark");
    expect(light.style.colorScheme).toBe("dark");
    expect(dark).not.toHaveClass("dark");
    expect(dark.style.colorScheme).toBe("light");
  });

  it("does not borrow the parent Computer when a resolved compare client has none", () => {
    const saved = {
      id: "without_computer", schemaVersion: 2, hostStyle: "chatgpt", modelId: String(model.id),
      systemPrompt: "", temperature: 0.7, requireToolApproval: false,
      serverIds: [], optionalServerIds: [], connectionDefaults: { headers: {}, requestTimeout: 10000 },
      clientCapabilities: {}, hostContext: {},
    } satisfies NonNullable<Parameters<typeof MultiModelPlaygroundCard>[0]["hostCapsResolver"]>;
    render(<Harness compareKind="host" pluginComputerAttached hostCapsResolver={saved} />);
    expect(composition.inputs).toHaveBeenLastCalledWith(expect.objectContaining({ computerAttached: false }));
  });

  it("passes the host column's harness to its session and holds Send on a drifted row", () => {
    const saved = {
      id: "codex_client", schemaVersion: 2, hostStyle: "chatgpt", modelId: String(model.id),
      systemPrompt: "", temperature: 0.7, requireToolApproval: false, harness: "codex",
      serverIds: [], optionalServerIds: [], connectionDefaults: { headers: {}, requestTimeout: 10000 },
      clientCapabilities: {}, hostContext: {},
    } satisfies NonNullable<Parameters<typeof MultiModelPlaygroundCard>[0]["hostCapsResolver"]>;
    const readiness = vi.fn();
    const { rerender } = render(
      <Harness compareKind="host" hostCapsResolver={saved} onSendReadinessChange={readiness} />,
    );
    expect(lane.chatOptions.mock.calls.at(-1)![0]).toMatchObject({
      requestLocation: "ui_playground",
      harnessModelTarget: { harnessId: "codex" },
    });
    expect(readiness).toHaveBeenLastCalledWith(expect.any(String), true, undefined);
    sessionModel = { ...model, id: "openai/gpt-5.5", name: "GPT-5.5" };
    try {
      rerender(<Harness compareKind="host" hostCapsResolver={{ ...saved }} onSendReadinessChange={readiness} />);
      expect(readiness).toHaveBeenLastCalledWith(
        expect.any(String),
        false,
        "GPT-5 Mini's model or connection changed. Send again to use the current one.",
      );
    } finally {
      sessionModel = undefined;
    }
    rerender(<Harness compareKind="model" onSendReadinessChange={readiness} />);
    expect(lane.chatOptions.mock.calls.at(-1)![0]).toMatchObject({ harnessModelTarget: null });
  });

  it("passes a model card's selection while host cards explicitly inherit", () => {
    const selection = { modelId: String(model.id), source: "hosted" as const, fallback: { provider: "none", model: "none" } as const };
    const { rerender } = render(<Harness selection={selection} />);
    expect(lane.chatOptions.mock.calls.at(-1)![0]).toMatchObject({ pickedModelSelection: selection, selectionIntent: "picked" });
    rerender(<Harness compareKind="host" />);
    expect(lane.chatOptions.mock.calls.at(-1)![0]).toMatchObject({ selectionIntent: "inherit" });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
    composition.wanted = false;
    composition.failed = false;
    composition.blockingError = undefined;
    mockUseChatSession.status = "ready";
    mockUseChatSession.hiddenEnvironmentActive = false;
    mockUseChatSession.chatSessionId = "chat-session-1";
    mockUseChatSession.appSessionScopeId = "app-owner-1";
    useBrowserComparisonStore.setState({ clients: {}, selected: {} });
  });

  it("closes and re-authorizes only the comparison lane whose own consent was revoked", async () => {
    localConsent.pending = true;
    onTestFinished(() => { localConsent.pending = false; });
    let revoked = false;
    const availability: LocalHarnessAvailabilityView = {
      available: true,
      status: "ok",
      message: null,
      platform: "darwin",
      machineId: "machine",
      keyFingerprint: null,
      permissionProfile: "workspace-edits",
      policyVersion: "policy",
      runtime: null,
      runtimeStatus: { state: "absent" },
      runtimeRootConfigured: true,
      hostedAvailable: false,
      expectedPack: { packVersion: "1", treeDigest: "sha256:test" },
      suggestedWorkspace: { displayRoot: "/project" },
    };
    localConsent.availability.mockImplementation(async (_project, harness) => ({
      ok: true,
      availability: { ...availability, consentRevoked: revoked && harness === "codex" },
    }));
    render(<>
      {(["claude", "codex", "opencode"] as const).map((hostId) => (
        <div key={hostId} data-testid={hostId}>
          <MultiModelPlaygroundCard
            compareId={hostId}
            compareLabel={hostId}
            compareKind="host"
            model={model}
            comparisonSummaries={[]}
            selectedServers={[]}
            broadcastRequest={null}
            deterministicExecutionRequest={null}
            stopRequestId={0}
            executionConfig={{ systemPrompt: "", temperature: 0.7, requireToolApproval: true }}
            displayMode="inline"
            onDisplayModeChange={vi.fn()}
            hostStyle="chatgpt"
            effectiveThreadTheme="light"
            deviceType="desktop"
            onSummaryChange={vi.fn()}
            onHasMessagesChange={vi.fn()}
            hostedContext={{ hostId, projectId: "project-1", selectedServerIds: [] }}
            secondaryLocalConsent={hostId === "claude" ? undefined : {
              harnessId: hostId, userKey: "member",
            }}
          />
        </div>
      ))}
    </>);
    const claude = within(screen.getByTestId("claude"));
    const codex = within(screen.getByTestId("codex"));
    const opencode = within(screen.getByTestId("opencode"));
    await waitFor(() => {
      expect(localConsent.availability).toHaveBeenCalledWith("project-1", "codex");
      expect(localConsent.availability).toHaveBeenCalledWith("project-1", "opencode");
    });
    expect(codex.getByText("approval-requested")).toBeVisible();
    expect(codex.queryByRole("button", { name: "Re-authorize" })).toBeNull();
    revoked = true;
    act(() => window.dispatchEvent(new Event("local-harness-consent-changed")));
    expect(await codex.findByText("output-denied")).toBeVisible();
    expect(codex.getByText("Folder consent revoked")).toBeVisible();
    expect(claude.getByText("approval-requested")).toBeVisible();
    expect(opencode.getByText("approval-requested")).toBeVisible();
    expect(claude.queryByRole("button", { name: "Re-authorize" })).toBeNull();
    expect(opencode.queryByRole("button", { name: "Re-authorize" })).toBeNull();
    expect(localConsent.mutation).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      projectId: "project-1", harnessId: "codex", chatSessionId: "chat-codex",
      approvalIds: ["approval-codex"],
    });
    const stopped = lane.thread.mock.calls.filter(([props]) =>
      props.messages[0]?.parts[0]?.state === "output-denied",
    ).at(-1)?.[0];
    expect(stopped).toBeDefined();
    expect(stopped?.onToolApprovalResponse).toBeUndefined();
    expect(lastAssistantMessageIsCompleteWithApprovalResponses({ messages: stopped.messages })).toBe(false);
    expect(mockUseChatSession.addToolApprovalResponse).not.toHaveBeenCalled();
    fireEvent.click(codex.getByRole("button", { name: "Re-authorize" }));
    expect(await screen.findByRole("dialog", { name: "Run Codex in /project?" })).toBeVisible();
  });

  it("gives a lane with extensions its own owner, shared by its chat turns and its Apps", () => {
    const binding = {
      identity: { actorId: "actor", projectId: "project-1", hostId: "host" },
      servers: [{ serverId: "saved", name: "Saved" }],
      capabilities: {} as never,
      profile: "codex" as const,
    };
    const { rerender } = render(<Harness extensionBinding={binding} />);
    const options = lane.chatOptions.mock.calls.at(-1)![0];
    const [scope, servers, ownerOptions] = lane.owner.mock.calls.at(-1)!;
    const workspace = options.pluginWorkspace("app-owner-1");
    expect(workspace.workspaceId).toMatch(/^compare:/);
    expect(scope).toEqual({
      projectId: "project-1",
      hostId: "host",
      threadId: "app-owner-1",
      pluginWorkspace: workspace,
    });
    expect(servers).toEqual(binding.servers);
    expect(ownerOptions.launchProfile).toBe("codex");
    // The lane's Apps' context rides on the lane's own turns only.
    expect(options.pluginContextReferences(workspace.workspaceId)).toEqual([
      "lane-context",
    ]);
    expect(options.pluginContextReferences("another")).toEqual([]);
    const ports = lane.modelPorts.mock.calls.at(-1)![0];
    expect(ports.messagesEnabled).toBe(false);
    act(() => ports.publishContext("model-app", [{ id: "attachment", title: "Selected part" }], {
      projectId: scope.projectId,
      hostId: scope.hostId,
      workspaceId: workspace.workspaceId,
    }));
    expect(options.pluginContextReferences(workspace.workspaceId)).toEqual([
      "lane-context", "model-app",
    ]);
    expect(lane.view.mock.calls.at(-1)![0].apps).toMatchObject({ scope });
    // Another lane never shares the workspace.
    expect(workspace.workspaceId).toContain('"model"');
    mockUseChatSession.chatSessionId = "another-conflict";
    rerender(<Harness extensionBinding={binding} />);
    expect(lane.owner.mock.lastCall![0]).toBe(scope);
    mockUseChatSession.chatSessionId = "app-owner-1";
    rerender(<Harness extensionBinding={binding} />);
    expect(lane.owner.mock.lastCall![0]).toEqual(scope);
    expect(lane.owner.mock.lastCall![0]).not.toBe(scope);
    rerender(<Harness extensionBinding={null} />);
    expect(lane.owner.mock.calls.at(-1)![0]).toBeNull();
    expect(
      lane.chatOptions.mock.calls.at(-1)![0].pluginWorkspace("app-owner-1"),
    ).toBeUndefined();
    expect(lane.view.mock.calls.at(-1)![0].apps).toBeNull();
  });

  it("keeps injected App metadata through a conflict fork and clears it when reopening the source", async () => {
    const previousMessages = mockUseChatSession.messages;
    mockUseChatSession.chatSessionId = "source-session";
    mockUseChatSession.appSessionScopeId = "source-session";
    Object.assign(mockUseChatSession, {
      messages: [{ id: "app", role: "assistant", parts: [{ type: "text", text: "Counter" }] }],
    });
    const renderOverride = {
      serverId: "counter-server",
      resourceUri: "ui://counter",
      cachedWidgetHtmlUrl: "https://storage.test/counter.html",
    };
    try {
      const { rerender } = render(
        <Harness deterministicExecutionRequest={{
          id: 1,
          toolName: "counter",
          params: {},
          result: { content: [{ type: "text", text: "Counter" }] },
          toolMeta: undefined,
          toolCallId: "counter-call",
          renderOverride,
        }} />,
      );
      await waitFor(() => expect(lane.thread.mock.lastCall?.[0].toolRenderOverrides).toMatchObject({
        "counter-call": renderOverride,
      }));
      rerender(<Harness />);
      act(() => lane.chatOptions.mock.lastCall![0].onReset("conflict-fork"));
      mockUseChatSession.chatSessionId = "conflict-fork";
      rerender(<Harness />);
      expect(lane.thread.mock.lastCall?.[0].toolRenderOverrides).toMatchObject({
        "counter-call": renderOverride,
      });
      lane.thread.mockClear();
      mockUseChatSession.chatSessionId = "source-session";
      rerender(<Harness />);
      expect(lane.thread.mock.lastCall?.[0].toolRenderOverrides).not.toHaveProperty("counter-call");
      // The first render of the reopened row must not see the fork's live App.
      expect(lane.thread.mock.calls.length).toBeGreaterThan(0);
      for (const [props] of lane.thread.mock.calls) {
        expect(props.toolRenderOverrides).not.toHaveProperty("counter-call");
      }
    } finally {
      mockUseChatSession.messages = previousMessages;
    }
  });

  it("passes mobile lane visibility to the retained extension workspace", () => {
    const view = render(<Harness active={false} />);
    expect(lane.view.mock.calls.at(-1)![0].active).toBe(false);
    view.rerender(<Harness active />);
    expect(lane.view.mock.calls.at(-1)![0].active).toBe(true);
  });

  it("carries the column's plugin composition into its chat context", () => {
    composition.wanted = true;
    mockUseChatSession.hiddenEnvironmentActive = true;
    render(<Harness />);
    expect(
      lane.chatOptions.mock.calls.at(-1)?.[0].hostedContext.hiddenEnvironment,
    ).toMatchObject({
      environmentId: "env_column",
      pluginServerIds: ["plugin_server"],
    });
    expect(lane.owner.mock.calls.at(-1)?.[1]).toContainEqual({
      serverId: "plugin_server",
      name: "Plugin",
    });
  });

  it("gives a pane's header the hidden environment its lane composed", () => {
    composition.wanted = true;
    const renderPaneHeader = vi.fn(() => ({
      actions: <button type="button">Pane settings</button>,
      summary: <p>Pane summary</p>,
    }));
    const { rerender } = render(
      <Harness compareKind="host" renderPaneHeader={renderPaneHeader} />,
    );
    // The lane does not run the hidden environment for this model yet.
    expect(renderPaneHeader).toHaveBeenLastCalledWith({
      environmentId: null,
      pending: false,
    });
    mockUseChatSession.hiddenEnvironmentActive = true;
    rerender(
      <Harness compareKind="host" renderPaneHeader={renderPaneHeader} />,
    );
    expect(renderPaneHeader).toHaveBeenLastCalledWith({
      environmentId: "env_column",
      pending: false,
    });
    expect(
      screen.getByRole("button", { name: "Pane settings" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Pane summary")).toBeInTheDocument();
  });

  it("omits plugin Apps when this model does not run the hidden environment", () => {
    composition.wanted = true;
    mockUseChatSession.hiddenEnvironmentActive = false;
    render(<Harness />);
    expect(lane.owner.mock.calls.at(-1)?.[1]).toEqual([]);
  });

  it("only blocks on a cap for a turn that uses the hidden environment", () => {
    composition.blockingError = "Setup limit reached";
    const readiness = vi.fn();
    const { rerender } = render(<Harness onSendReadinessChange={readiness} />);
    expect(readiness).toHaveBeenLastCalledWith(expect.any(String), true, undefined);
    mockUseChatSession.hiddenEnvironmentActive = true;
    rerender(<Harness onSendReadinessChange={readiness} />);
    expect(readiness).toHaveBeenLastCalledWith(expect.any(String), false, "Setup limit reached");
  });

  it("does not announce failed composition before a send", () => {
    composition.failed = true;
    const { rerender } = render(<Harness />);
    expect(showPluginNotice).not.toHaveBeenCalled();
    mockUseChatSession.status = "submitted";
    rerender(<Harness />);
    expect(showPluginNotice).toHaveBeenCalledWith("chat-session-1", { kind: "unavailable" });
  });
  it("registers the model's own conversation under the shared browser workspace", () => {
    const view = render(
      <Harness
        browserWorkspace={{ id: "parent-chat", order: 1, clientCount: 2 }}
      />,
    );
    expect(useBrowserComparisonStore.getState().clients).toEqual({
      "chat-session-1": expect.objectContaining({
        workspaceId: "parent-chat",
        projectId: "project-1",
        sessionId: "chat-session-1",
        clientId: model.id,
        name: model.name,
        order: 1,
        clientCount: 2,
        started: false,
      }),
    });
    view.unmount();
    expect(useBrowserComparisonStore.getState().clients).toEqual({});
  });

  it("does not loop when parent passes inline summary handlers", () => {
    render(<Harness />);

    expect(screen.getByTestId("compare-card-header")).toHaveTextContent(
      "GPT-5 Mini",
    );
    expect(screen.getByTestId("summary-count")).toHaveTextContent("1");
    expect(screen.getByTestId("message-flag-count")).toHaveTextContent("1");
  });

  it("omits compare header chrome when showComparisonChrome is false (matches chat tab single-column compare)", () => {
    render(
      <MultiModelPlaygroundCard
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind="model"
        model={model}
        comparisonSummaries={[]}
        selectedServers={[]}
        broadcastRequest={null}
        deterministicExecutionRequest={null}
        stopRequestId={0}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme="light"
        deviceType="mobile"
        onSummaryChange={vi.fn()}
        showComparisonChrome={false}
      />,
    );

    expect(screen.queryByTestId("compare-card-header")).not.toBeInTheDocument();
  });

  it("hides shared-message empty hint when suppressThreadEmptyHint is true", () => {
    render(
      <MultiModelPlaygroundCard
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind="model"
        model={model}
        comparisonSummaries={[]}
        selectedServers={[]}
        broadcastRequest={null}
        deterministicExecutionRequest={null}
        stopRequestId={0}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme="light"
        deviceType="mobile"
        onSummaryChange={vi.fn()}
        suppressThreadEmptyHint
      />,
    );

    expect(
      screen.queryByText("Send a shared message to start this model’s thread."),
    ).not.toBeInTheDocument();
  });

  it("calls stop when stopRequestId changes", async () => {
    const { rerender } = render(
      <MultiModelPlaygroundCard
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind="model"
        model={model}
        comparisonSummaries={[]}
        selectedServers={[]}
        broadcastRequest={null}
        deterministicExecutionRequest={null}
        stopRequestId={0}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme="light"
        deviceType="mobile"
        onSummaryChange={vi.fn()}
      />,
    );

    rerender(
      <MultiModelPlaygroundCard
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind="model"
        model={model}
        comparisonSummaries={[]}
        selectedServers={[]}
        broadcastRequest={null}
        deterministicExecutionRequest={null}
        stopRequestId={1}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme="light"
        deviceType="mobile"
        onSummaryChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockUseChatSession.stop).toHaveBeenCalledTimes(1);
    });
  });

  it("does not stop the next turn when only the session's stop function changes", async () => {
    const card = (stopRequestId: number) => (
      <MultiModelPlaygroundCard
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind="model"
        model={model}
        comparisonSummaries={[]}
        selectedServers={[]}
        broadcastRequest={null}
        deterministicExecutionRequest={null}
        stopRequestId={stopRequestId}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme="light"
        deviceType="mobile"
        onSummaryChange={vi.fn()}
      />
    );
    const stopForPress = mockUseChatSession.stop;
    try {
      const { rerender } = render(card(0));
      rerender(card(1));
      await waitFor(() => {
        expect(stopForPress).toHaveBeenCalledTimes(1);
      });

      // The chat session hands back a new `stop` whenever its status or
      // messages change, such as when the next turn starts after a Stop.
      const stopForNextTurn = vi.fn();
      mockUseChatSession.stop = stopForNextTurn;
      rerender(card(1));

      expect(stopForNextTurn).not.toHaveBeenCalled();
      expect(stopForPress).toHaveBeenCalledTimes(1);
    } finally {
      mockUseChatSession.stop = stopForPress;
    }
  });

  describe("summary while streaming", () => {
    const idleSession = { ...mockUseChatSession };

    afterEach(() => {
      Object.assign(mockUseChatSession, idleSession);
      traceCost.on = false;
    });

    // `useChatSession` rebuilds the live trace envelope on every trace event,
    // and the server emits one per text token, so each token hands the card a
    // new turn object carrying the same numbers.
    const envelopeAtToken = (
      usage?: LiveChatTraceEnvelope["usage"],
    ): LiveChatTraceEnvelope => ({
      traceVersion: 1,
      messages: [],
      turns: [
        {
          turnId: "turn-1",
          promptIndex: 0,
          durationMs: 0,
          usage,
          actualToolCalls: [],
        },
      ],
    });

    const streamingCard = (
      onSummaryChange: (summary: MultiModelCardSummary) => void,
      broadcast: ReturnType<typeof createCompareBroadcast> | null = null,
      onHasMessagesChange?: (id: string, hasMessages: boolean) => void,
    ) => (
      <MultiModelPlaygroundCard
        compareId={String(model.id)}
        compareLabel={model.name}
        compareKind="model"
        model={model}
        comparisonSummaries={[]}
        selectedServers={[]}
        broadcastRequest={broadcast?.request ?? null}
        claimBroadcastDelivery={(request) =>
          broadcast?.claim(request, "test-lane") ?? false
        }
        deterministicExecutionRequest={null}
        stopRequestId={0}
        executionConfig={{
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
        }}
        displayMode="inline"
        onDisplayModeChange={vi.fn()}
        hostStyle="chatgpt"
        effectiveThreadTheme="light"
        deviceType="desktop"
        onSummaryChange={onSummaryChange}
        onHasMessagesChange={onHasMessagesChange}
      />
    );

    it("uses the latest handlers only when the reported values change", () => {
      mockUseChatSession.messages = [];
      const firstSummary = vi.fn();
      const firstFlag = vi.fn();
      const nextSummary = vi.fn();
      const nextFlag = vi.fn();
      const { rerender } = render(streamingCard(firstSummary, null, firstFlag));

      rerender(streamingCard(nextSummary, null, nextFlag));
      expect(nextSummary).not.toHaveBeenCalled();
      expect(nextFlag).not.toHaveBeenCalled();

      mockUseChatSession.messages = [
        { id: "u-1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ];
      rerender(streamingCard(nextSummary, null, nextFlag));
      expect(firstSummary).toHaveBeenCalledTimes(1);
      expect(firstFlag).toHaveBeenCalledTimes(1);
      expect(nextSummary).toHaveBeenCalledTimes(1);
      expect(nextFlag).toHaveBeenCalledTimes(1);
      expect(nextFlag).toHaveBeenCalledWith(String(model.id), true);
    });

    // INSPECTOR-CLIENT-2HP: in compare mode the parent stores each lifted
    // summary with `setCompareSummaries`. Lifting once per token, per card,
    // stacked enough nested updates on a fast stream to trip React's
    // "Maximum update depth exceeded".
    it("lifts the summary when its numbers change, not on every streamed token", () => {
      Object.assign(mockUseChatSession, {
        messages: [
          { id: "m-1", role: "user", parts: [{ type: "text", text: "hi" }] },
        ],
        status: "streaming",
        isStreaming: true,
        liveTraceEnvelope: envelopeAtToken(),
      });
      const onSummaryChange = vi.fn();
      const { rerender } = render(streamingCard(onSummaryChange));
      expect(onSummaryChange).toHaveBeenCalledTimes(1);

      for (let token = 0; token < 100; token++) {
        Object.assign(mockUseChatSession, {
          liveTraceEnvelope: envelopeAtToken(),
        });
        rerender(streamingCard(onSummaryChange));
      }
      expect(onSummaryChange).toHaveBeenCalledTimes(1);

      Object.assign(mockUseChatSession, {
        liveTraceEnvelope: envelopeAtToken({
          inputTokens: 30,
          outputTokens: 12,
          totalTokens: 42,
        }),
      });
      rerender(streamingCard(onSummaryChange));
      expect(onSummaryChange).toHaveBeenCalledTimes(2);
      expect(onSummaryChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "running", tokens: 42 }),
      );
    });

    it("lifts the latest turn's cost when a call is priced, not on every streamed token", () => {
      traceCost.on = true;
      const pricedAtToken = (amounts: number[]): LiveChatTraceEnvelope => ({
        ...envelopeAtToken(),
        spans: amounts.map((amountUsd, stepIndex) => ({
          id: `llm-${stepIndex}`,
          name: "LLM",
          category: "llm",
          startMs: 0,
          endMs: 10,
          promptIndex: 0,
          stepIndex,
          cost: {
            calculationVersion: 1,
            currency: "USD",
            completeness: "complete",
            amountUsd,
            source: "provider_reported",
          },
        })),
      });
      Object.assign(mockUseChatSession, {
        messages: [
          { id: "m-1", role: "user", parts: [{ type: "text", text: "hi" }] },
        ],
        status: "streaming",
        isStreaming: true,
        liveTraceEnvelope: pricedAtToken([0.002]),
      });
      const onSummaryChange = vi.fn();
      const { rerender } = render(streamingCard(onSummaryChange));
      expect(onSummaryChange).toHaveBeenCalledTimes(1);

      for (let token = 0; token < 100; token++) {
        Object.assign(mockUseChatSession, {
          liveTraceEnvelope: pricedAtToken([0.002]),
        });
        rerender(streamingCard(onSummaryChange));
      }
      expect(onSummaryChange).toHaveBeenCalledTimes(1);

      Object.assign(mockUseChatSession, {
        liveTraceEnvelope: pricedAtToken([0.002, 0.001]),
      });
      rerender(streamingCard(onSummaryChange));
      expect(onSummaryChange).toHaveBeenCalledTimes(2);
      expect(onSummaryChange.mock.calls[1]?.[0].cost).toMatchObject({
        knownSubtotalUsd: 0.003,
        totalCalls: 2,
      });
    });

    it("carries the broadcast its latest prompt answers, and none after a follow-up", () => {
      mockUseChatSession.messages = [
        { id: "m-1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ] as never;
      const onSummaryChange = vi.fn();
      const broadcast = createCompareBroadcast(
        { id: 3, text: "hi", prependMessages: [] },
        ["test-lane"],
      );
      render(streamingCard(onSummaryChange, broadcast));
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      expect(onSummaryChange.mock.calls.at(-1)?.[0].broadcastId).toBe(3);

      act(() =>
        lane.thread.mock.calls.at(-1)![0].sendFollowUpMessage("And hotels?"),
      );
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(2);
      expect(
        onSummaryChange.mock.calls.at(-1)?.[0].broadcastId,
      ).toBeUndefined();
    });
  });

  describe("height layout", () => {
    beforeEach(() => {
      mockUseChatSession.messages = [];
      mockUseChatSession.isStreaming = false;
    });

    it("card root has no forced min-height so it can shrink inside a short grid row", () => {
      render(
        <MultiModelPlaygroundCard
          compareId={String(model.id)}
          compareLabel={model.name}
          compareKind="model"
          model={model}
          comparisonSummaries={[]}
          selectedServers={[]}
          broadcastRequest={null}
          deterministicExecutionRequest={null}
          stopRequestId={0}
          executionConfig={{
            systemPrompt: "",
            temperature: 0.7,
            requireToolApproval: false,
          }}
          displayMode="inline"
          onDisplayModeChange={vi.fn()}
          hostStyle="chatgpt"
          effectiveThreadTheme="light"
          deviceType="desktop"
          onSummaryChange={vi.fn()}
        />,
      );

      const root = screen.getByTestId("multi-model-playground-card-root");
      expect(root.className).not.toMatch(/min-h-\[\d+rem\]/);
      expect(root.className).toContain("min-h-0");
    });

    it("puts a caller's class on the card root (the phone switcher hides a lane with it)", () => {
      render(
        <MultiModelPlaygroundCard
          className="hidden"
          compareId={String(model.id)}
          compareLabel={model.name}
          compareKind="model"
          model={model}
          comparisonSummaries={[]}
          selectedServers={[]}
          broadcastRequest={null}
          deterministicExecutionRequest={null}
          stopRequestId={0}
          executionConfig={{ systemPrompt: "", temperature: 0.7, requireToolApproval: false }}
          displayMode="inline"
          onDisplayModeChange={vi.fn()}
          hostStyle="chatgpt"
          effectiveThreadTheme="light"
          deviceType="desktop"
          onSummaryChange={vi.fn()}
        />,
      );

      // A class token, not a substring: the root also carries overflow-hidden.
      expect(screen.getByTestId("multi-model-playground-card-root")).toHaveClass(
        "hidden",
      );
    });

    it("shell drops its min-height in default desktop inline compare", () => {
      mockUseChatSession.messages = [
        { id: "m-1", role: "user", parts: [{ type: "text", text: "hi" }] },
        {
          id: "m-2",
          role: "assistant",
          parts: [{ type: "text", text: "hello" }],
        },
      ] as (typeof mockUseChatSession)["messages"];

      const { container } = render(
        <MultiModelPlaygroundCard
          compareId={String(model.id)}
          compareLabel={model.name}
          compareKind="model"
          model={model}
          comparisonSummaries={[]}
          selectedServers={[]}
          broadcastRequest={null}
          deterministicExecutionRequest={null}
          stopRequestId={0}
          executionConfig={{
            systemPrompt: "",
            temperature: 0.7,
            requireToolApproval: false,
          }}
          displayMode="inline"
          onDisplayModeChange={vi.fn()}
          hostStyle="chatgpt"
          effectiveThreadTheme="light"
          deviceType="desktop"
          onSummaryChange={vi.fn()}
        />,
      );

      const shell = container.querySelector(".scenario-host-shell");
      expect(shell).not.toBeNull();
      expect(shell!.className).not.toContain("min-h-[");
    });

    it("shell keeps its 34rem floor when rendering a mobile fullscreen device frame", () => {
      mockUseChatSession.messages = [
        { id: "m-1", role: "user", parts: [{ type: "text", text: "hi" }] },
        {
          id: "m-2",
          role: "assistant",
          parts: [{ type: "text", text: "hello" }],
        },
      ] as (typeof mockUseChatSession)["messages"];

      const { container } = render(
        <MultiModelPlaygroundCard
          compareId={String(model.id)}
          compareLabel={model.name}
          compareKind="model"
          model={model}
          comparisonSummaries={[]}
          selectedServers={[]}
          broadcastRequest={null}
          deterministicExecutionRequest={null}
          stopRequestId={0}
          executionConfig={{
            systemPrompt: "",
            temperature: 0.7,
            requireToolApproval: false,
          }}
          displayMode="fullscreen"
          onDisplayModeChange={vi.fn()}
          hostStyle="chatgpt"
          effectiveThreadTheme="light"
          deviceType="mobile"
          onSummaryChange={vi.fn()}
        />,
      );

      const shell = container.querySelector(".scenario-host-shell");
      expect(shell).not.toBeNull();
      expect(shell!.className).toContain("min-h-[34rem]");
    });
  });
});

describe("comparison redirect restoration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(
      {},
      "",
      "/p/project-1/playground?comparisonRecovery=group",
    );
    sessionStorage.setItem(
      "mcp-comparison-auth-v1:group",
      JSON.stringify({
        version: 1,
        id: "group",
        projectId: "project-1",
        multiModelEnabled: true,
        hostIds: [],
        modelSelections: [],
        selectedServers: [],
        continuationId: "call1",
        clickedColumn: String(model.id),
        columns: [
          {
            compareId: String(model.id),
            kind: "model",
            order: 0,
            chatSessionId: "original-chat",
            hasMessages: true,
          },
        ],
      }),
    );
  });
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    sessionStorage.clear();
  });
  it("waits for delayed history and loads the original chat without seeding or sending", async () => {
    let resolve!: (detail: unknown) => void;
    historyDetail.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(
      <Harness browserWorkspace={{ id: "group", order: 0, clientCount: 1 }} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Restoring comparison chat",
    );
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    await act(async () =>
      resolve({
        session: {
          chatSessionId: "original-chat",
          messagesBlobUrl: "https://example.test/history",
          version: 1,
        },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status")).not.toBeInTheDocument(),
    );
    expect(mockUseChatSession.loadChatSession).toHaveBeenCalledWith(
      expect.objectContaining({ chatSessionId: "original-chat" }),
      expect.anything(),
    );
    expect(mockUseChatSession.startChatWithMessages).not.toHaveBeenCalled();
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
  });
  it("sends a turn that arrives while the column restores, and not the one already there", async () => {
    let resolve!: (detail: unknown) => void;
    historyDetail.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const turn = (id: number, text: string) => ({
      id,
      text,
      prependMessages: [],
    });
    const workspace = { id: "group", order: 0, clientCount: 1 };
    const view = render(
      <Harness
        browserWorkspace={workspace}
        broadcastRequest={turn(1, "old")}
      />,
    );
    view.rerender(
      <Harness
        browserWorkspace={workspace}
        broadcastRequest={turn(2, "new")}
      />,
    );
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    await act(async () =>
      resolve({
        session: {
          chatSessionId: "original-chat",
          messagesBlobUrl: "https://example.test/history",
          version: 1,
        },
      }),
    );
    await waitFor(() =>
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1),
    );
    expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "new" }),
    );
  });

  it("applies a tool run that arrives while the column restores, and not the one already there", async () => {
    let resolve!: (detail: unknown) => void;
    historyDetail.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const run = (id: number) => ({
      id,
      toolName: "lookup",
      params: {},
      result: { content: [] },
      toolMeta: undefined,
      toolCallId: `run-${id}`,
    });
    const applied = (toolCallId: string) =>
      mockUseChatSession.setMessages.mock.calls.filter(([update]) =>
        JSON.stringify(
          typeof update === "function" ? update([]) : update,
        ).includes(toolCallId),
      ).length;
    const workspace = { id: "group", order: 0, clientCount: 1 };
    const view = render(
      <Harness
        browserWorkspace={workspace}
        deterministicExecutionRequest={run(1)}
      />,
    );
    view.rerender(
      <Harness
        browserWorkspace={workspace}
        deterministicExecutionRequest={run(2)}
      />,
    );
    expect(applied("run-2")).toBe(0);
    await act(async () =>
      resolve({
        session: {
          chatSessionId: "original-chat",
          messagesBlobUrl: "https://example.test/history",
          version: 1,
        },
      }),
    );
    await waitFor(() => expect(applied("run-2")).toBe(1));
    expect(applied("run-1")).toBe(0);
  });

  it("does not send the turn already present when a column restores", async () => {
    historyDetail.mockResolvedValue({
      session: {
        chatSessionId: "original-chat",
        messagesBlobUrl: "https://example.test/history",
        version: 1,
      },
    });
    render(
      <Harness
        browserWorkspace={{ id: "group", order: 0, clientCount: 1 }}
        broadcastRequest={{ id: 1, text: "old", prependMessages: [] }}
      />,
    );
    await waitFor(() =>
      expect(mockUseChatSession.loadChatSession).toHaveBeenCalled(),
    );
    await waitFor(() =>
      expect(screen.queryByRole("status")).not.toBeInTheDocument(),
    );
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
  });

  it("restores a column once, even when its session bootstraps again", async () => {
    historyDetail.mockResolvedValue({
      session: {
        chatSessionId: "original-chat",
        messagesBlobUrl: "https://example.test/history",
        version: 1,
      },
    });
    const view = render(<Harness />);
    await waitFor(() =>
      expect(mockUseChatSession.loadChatSession).toHaveBeenCalledTimes(1),
    );
    try {
      mockUseChatSession.isSessionBootstrapComplete = false;
      view.rerender(<Harness />);
      mockUseChatSession.isSessionBootstrapComplete = true;
      view.rerender(<Harness />);
      await act(async () => {});
    } finally {
      mockUseChatSession.isSessionBootstrapComplete = true;
    }
    expect(historyDetail).toHaveBeenCalledTimes(1);
    expect(mockUseChatSession.loadChatSession).toHaveBeenCalledTimes(1);
  });

  it("runs the next turn as a fresh column after a failed restore", async () => {
    let reject!: (error: Error) => void;
    historyDetail.mockReturnValue(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    const workspace = { id: "group", order: 0, clientCount: 1 };
    const turn = (id: number): BroadcastChatTurnRequest => ({
      id,
      text: `turn ${id}`,
      prependMessages: [],
    });
    const first = turn(1);
    const duringRestore = turn(2);
    const fresh = turn(3);
    const deliveries = new Map(
      [first, duringRestore, fresh].map((request) => [
        request,
        createCompareBroadcast(request, ["test-lane"]),
      ]),
    );
    const claim = vi.fn((request: typeof first) =>
      deliveries.get(request)?.claim(request, "test-lane") ?? false,
    );
    const view = render(
      <Harness browserWorkspace={workspace} broadcastRequest={first}
        claimBroadcastDelivery={claim} />,
    );
    view.rerender(
      <Harness browserWorkspace={workspace} broadcastRequest={duringRestore}
        claimBroadcastDelivery={claim} />,
    );
    expect(claim).not.toHaveBeenCalled();
    await act(async () => reject(new Error("missing history")));
    // The turn sent while restoring is dropped with the alert.
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledWith(duringRestore);
    view.unmount();
    const restored = render(
      <Harness browserWorkspace={workspace} broadcastRequest={duringRestore}
        claimBroadcastDelivery={claim} />,
    );
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    restored.rerender(
      <Harness browserWorkspace={workspace} broadcastRequest={fresh}
        claimBroadcastDelivery={claim} readinessNotice="Checking saved client" />,
    );
    expect(claim).not.toHaveBeenCalledWith(fresh);
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    restored.rerender(
      <Harness browserWorkspace={workspace} broadcastRequest={fresh}
        claimBroadcastDelivery={claim} />,
    );
    await waitFor(() =>
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1),
    );
    expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "turn 3" }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mockUseChatSession.loadChatSession).not.toHaveBeenCalled();
    restored.rerender(
      <Harness browserWorkspace={workspace} broadcastRequest={fresh}
        claimBroadcastDelivery={claim} />,
    );
    expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("clears failed recovery only when the next event is accepted", async () => {
    historyDetail.mockRejectedValue(new Error("missing history"));
    render(<Harness />);
    await screen.findByRole("alert");
    const send = () => eventAgent("model:" + String(model.id))!.send("Check", () => true);
    mockUseChatSession.sendMessage.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await act(async () => { await send(); });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    await act(async () => { await send(); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(lane.chatOptions.mock.calls.at(-1)![0].authRecoveryPaused).toBe(false);
  });

  it("shows a terminal column error when history fails", async () => {
    historyDetail.mockRejectedValue(new Error("missing history"));
    render(<Harness />);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Could not restore this comparison chat. Run the comparison again.",
      ),
    );
    expect(mockUseChatSession.loadChatSession).not.toHaveBeenCalled();
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    // A reload must not bring the failed comparison back.
    expect(window.location.search).toBe("");
    expect(sessionStorage.getItem("mcp-comparison-auth-v1:group")).toBeNull();
  });
});

it("blocks retained followup and App starts while keeping pending form responses and Stop usable", () => {
  Object.assign(mockUseChatSession, { messages: [{ id: "user", role: "user", parts: [{ type: "text", text: "Review" }] }] });
  mockUseChatSession.isStreaming = true;
  const ready = vi.fn();
  const view = render(<Harness onSendReadinessChange={ready} />);
  const original = lane.thread.mock.calls.at(-1)![0];
  const followup = original.sendFollowUpMessage;
  const gate = lane.owner.mock.calls.at(-1)![2].canInvoke;
  expect(gate()).toBe(true);
  view.rerender(<Harness onSendReadinessChange={ready} readinessNotice="Checking saved client" />);
  followup("must not send");
  expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
  expect(gate()).toBe(false);
  const paused = lane.thread.mock.calls.at(-1)![0];
  expect(paused.fullscreenChatSendBlocked).toBe(true);
  expect(paused.onToolApprovalResponse).toBe(mockUseChatSession.addToolApprovalResponse);
  expect(paused.onFullscreenChatStop).toBe(mockUseChatSession.stop);
  expect(ready).toHaveBeenLastCalledWith(expect.any(String), false, undefined);
  view.rerender(<Harness onSendReadinessChange={ready} />);
  expect(gate()).toBe(true);
  mockUseChatSession.messages = [];
  mockUseChatSession.isStreaming = false;
});

 it("waits to claim an issued broadcast while retained admission is paused", () => {
  const request = { id: 1, text: "one new turn", files: [], prependMessages: [] };
  const claim = vi.fn(() => false).mockReturnValueOnce(true);
  const view = render(<Harness readinessNotice="Checking saved client" broadcastRequest={request} claimBroadcastDelivery={claim} />);
  expect(claim).not.toHaveBeenCalled();
  expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
  view.rerender(<Harness broadcastRequest={request} claimBroadcastDelivery={claim} />);
  expect(claim).toHaveBeenCalledWith(request);
  expect(mockUseChatSession.sendMessage).toHaveBeenCalledOnce();

});
