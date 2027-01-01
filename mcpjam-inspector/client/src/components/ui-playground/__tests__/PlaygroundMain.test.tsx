import { useTrafficLogStore } from "@/stores/traffic-log-store";
import { makeAppInstance } from "@/test/factories";
import { useAppToolsRegistry, useAppToolInvocationLog } from "@mcpjam/widget-react";
import { useAppToolRun } from "@/components/playground/use-app-tool-run";
import { AppToolsSection } from "@/components/playground/AppToolsSection";
import { createDeterministicToolMessages } from "../playground-helpers";
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { useWebmcpInspectorStore } from "@/stores/webmcp-inspector-store";
import { useMrtrElicitationStore } from "@/stores/mrtr-elicitation-store";
import { useActiveChatSessionStore } from "@/stores/active-chat-session-store";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  renderHook,
  screen,
  fireEvent,
  waitFor,
  act,
  within,
} from "@testing-library/react";
import { PlaygroundMain } from "../PlaygroundMain";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { toast } from "sonner";
import { WebApiError } from "@/lib/apis/web/base";
import { track } from "@/lib/analytics";
import { DEFAULT_CHAT_COMPOSER_PLACEHOLDER } from "@/components/chat-v2/shared/chat-helpers";
import { OUT_OF_CREDITS_MODEL_REASON } from "@/components/chat-v2/shared/available-models";
import { useHostContextStore } from "@/stores/client-context-store";
import { usePlaygroundChatHistoryBridgeStore } from "@/components/playground/playground-chat-history-bridge";
import { useEventAgentBridge } from "@/components/playground/events/event-agent-bridge";
import { chatOwnerWorkspace } from "@/components/host-workspace/extension-owners";
import {
  registerComposerForm,
  useComposerFormStore,
} from "@/components/elicitation/composer-form-store";
import { getFunctionName, type FunctionReference } from "convex/server";
import { saveSelectedModelId } from "@/lib/selected-model-storage";
import { invalidateChatHistoryPrefetch } from "@/components/chat-v2/history/chat-history-prefetch";
import { useAgentToolPromptBridge } from "@/stores/agent-tool-prompt-bridge";
import {
  resetShownPluginNotices,
  showPluginNotice,
} from "@/lib/plugins/plugin-notice-display";
import { ExtensionWorkspaceProvider } from "@/components/host-workspace/ExtensionWorkspaceProvider";
import * as extensionWorkspace from "@/components/host-workspace/ExtensionWorkspaceProvider";
import { useThreadAppWorkspace } from "@/components/host-workspace/ThreadAppPanel";
import { useChatAppDisplayBehavior } from "@/contexts/chat-app-display-behavior-context";
import { useScenarioHostTheme } from "@/contexts/scenario-client-style-context";
import { saveComparePanes } from "@/lib/compare-panes";
import { useComparePaneDisplayStore } from "@/stores/compare-pane-display-store";

/** The Playground's handle, as PlaygroundCenter passes it. */
const PLAYGROUND_DEVTOOLS = createPlaygroundTools(
  "playground",
  PLAYGROUND_TOOL_VIEWS,
);

vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return {
    ...actual,
    useReducedMotion: () => false,
  };
});

const mockThread = vi.fn();
const mockChatInputProps = vi.fn();
const mockFullscreenChatOverlay = vi.fn();
const fullscreenRenderer = vi.hoisted(
  (): {
    component:
      | typeof import("@/components/chat-v2/fullscreen-chat-overlay").FullscreenChatOverlay
      | null;
  } => ({ component: null }),
);
const mockMultiModelPlaygroundCard = vi.fn();
const compareSetup = { ready: true, error: undefined as string | undefined };
const mockTraceViewer = vi.fn();
const mockReadHistory = vi.hoisted(() => vi.fn());
const mockGetChatHistoryDetail = vi.hoisted(() => vi.fn((...args: unknown[]) => mockReadHistory(...args)));
const mockGetChatHistoryState = vi.hoisted(() => vi.fn((...args: unknown[]) => mockReadHistory(...args)));
const mockChatHistoryAction = vi.hoisted(() => vi.fn());
// Convex auth is what decides whether chat history — and therefore the way back
// from a branch — is reachable at all. Mutable so the edit/branch tests can
// exercise both sides of that gate. Defaults to signed out, which is what every
// other test in this file has always run as.
const mockConvexAuthState = vi.hoisted(() => ({
  isAuthenticated: false,
  user: null as { _id: string } | null,
}));
type MockQueryName = string | FunctionReference<"query">;
const mockQueryCalls = vi.hoisted(
  () => [] as Array<{ name: MockQueryName; args: unknown }>,
);
// The real App draft hook, with a count of the holds a send has not released.
const appDraftHolds = vi.hoisted(() => ({ active: 0 }));
vi.mock(
  "@/components/host-workspace/use-app-message-draft",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/host-workspace/use-app-message-draft")
      >();
    const { useCallback } = await import("react");
    return {
      ...actual,
      useAppMessageDraft: (
        ...args: Parameters<typeof actual.useAppMessageDraft>
      ) => {
        const draft = actual.useAppMessageDraft(...args);
        const realHold = draft.hold;
        const hold = useCallback(() => {
          const release = realHold();
          let held = true;
          appDraftHolds.active += 1;
          return () => {
            if (held) appDraftHolds.active -= 1;
            held = false;
            release();
          };
        }, [realHold]);
        return { ...draft, hold };
      },
    };
  },
);
const mockReactiveHistoryState = vi.hoisted(() => ({
  session: undefined as any,
  widgetSnapshots: undefined as any,
}));

const mockEnvironmentReadiness = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/use-playground-environment", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-playground-environment")>();
  return {
    ...actual,
    usePlaygroundEnvironment: (...args: Parameters<typeof actual.usePlaygroundEnvironment>) => {
      const state = actual.usePlaygroundEnvironment(...args);
      return mockEnvironmentReadiness.enabled ? {
        ...state, isEnvironmentMode: true, environmentId: "disposable-environment",
        preview: { host: { hostId: null }, servers: [], plugins: [] },
        isPreviewLoading: false, isResolutionPending: false,
        executionTarget: { kind: "environment", environmentId: "disposable-environment" },
      } : state;
    },
  };
});

const mockHostQueryState = vi.hoisted(() => ({
  result: null as unknown,
  byId: new Map<string, unknown>(),
}));
const mockDefaultHostConfig = vi.hoisted(() => ({ result: null as unknown }));

// Mock lucide-react icons
vi.mock("lucide-react", async (importOriginal) => ({
  // Spread the real icon set so a newly-rendered icon (e.g. Columns2) never
  // breaks the whole suite; the explicit stubs below keep the data-testids the
  // assertions rely on.
  ...(await importOriginal<typeof import("lucide-react")>()),
  ArrowDown: () => <span data-testid="icon-arrow-down" />,
  ArrowUp: () => <span data-testid="icon-arrow-up" />,
  Braces: () => <span data-testid="icon-braces" />,
  Loader2: () => <span data-testid="icon-loader" />,
  Smartphone: () => <span data-testid="icon-smartphone" />,
  Tablet: () => <span data-testid="icon-tablet" />,
  Monitor: () => <span data-testid="icon-monitor" />,
  Trash2: () => <span className="lucide-trash2" data-testid="icon-trash" />,
  Sun: () => <span data-testid="icon-sun" />,
  Moon: () => <span data-testid="icon-moon" />,
  Globe: () => <span data-testid="icon-globe" />,
  Clock: () => <span data-testid="icon-clock" />,
  Shield: () => <span data-testid="icon-shield" />,
  MousePointer2: () => <span data-testid="icon-mouse" />,
  Hand: () => <span data-testid="icon-hand" />,
  Settings2: () => <span data-testid="icon-settings" />,
  // Icons used by JsonEditor component
  Eye: () => <span data-testid="icon-eye" />,
  Pencil: () => <span data-testid="icon-pencil" />,
  AlignLeft: () => <span data-testid="icon-align-left" />,
  Copy: () => <span data-testid="icon-copy" />,
  Check: () => <span data-testid="icon-check" />,
  Undo2: () => <span data-testid="icon-undo" />,
  Redo2: () => <span data-testid="icon-redo" />,
  Maximize2: () => <span data-testid="icon-maximize" />,
  Minimize2: () => <span data-testid="icon-minimize" />,
  ChevronRight: () => <span data-testid="icon-chevron-right" />,
  // Icons used by PlaygroundCenterHeaderBar
  ArrowLeft: () => <span data-testid="icon-arrow-left" />,
  Code2: () => <span data-testid="icon-code2" />,
  MessageSquare: () => <span data-testid="icon-message-square" />,
}));

// Mock UI components
vi.mock("@mcpjam/design-system/button", () => ({
  // The discard-draft AlertDialog styles its actions with these.
  buttonVariants: () => "",
  Button: ({ children, onClick, className, ...props }: any) => (
    <button onClick={onClick} className={className} {...props}>
      {children}
    </button>
  ),
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div className="tooltip-content">{children}</div>
  ),
  TooltipTrigger: ({
    children,
    asChild: _asChild,
  }: {
    children: React.ReactNode;
    asChild?: boolean;
  }) => <>{children}</>,
}));

vi.mock("@mcpjam/design-system/popover", () => ({
  Popover: ({
    children,
    open: _open,
  }: {
    children: React.ReactNode;
    open?: boolean;
  }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverTrigger: ({
    children,
    asChild: _asChild,
  }: {
    children: React.ReactNode;
    asChild?: boolean;
  }) => <>{children}</>,
}));

vi.mock("@mcpjam/design-system/input", () => ({
  Input: (props: any) => <input {...props} />,
}));

vi.mock("@mcpjam/design-system/label", () => ({
  Label: ({ children, ...props }: any) => <label {...props}>{children}</label>,
}));

// Mock mcp-apps-utils
vi.mock("@/lib/mcp-ui/mcp-apps-utils", () => ({
  UIType: {
    OPENAI_SDK: "openai-apps",
    MCP_APPS: "mcp-apps",
    OPENAI_SDK_AND_MCP_APPS: "both",
  },
}));

// Mock posthog
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({
    capture: vi.fn(),
  }),
  useFeatureFlagEnabled: (flag: string) => mockPosthogFlags.has(flag),
}));
// Every PostHog flag is off unless a test adds it here.
const mockPosthogFlags = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

// COMP-14 composer upload. Off (the real flag, which PostHog above reports
// off) for every test but the attachment ones, which turn it on.
const mockComputersFlag = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/useComputersEnabled", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/hooks/useComputersEnabled")
  >();
  return {
    ...actual,
    useComputersEnabled: () => {
      const real = actual.useComputersEnabled();
      return mockComputersFlag.enabled || real;
    },
  };
});
const mockUploadAttachments = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useComputerAttachmentUpload", () => ({
  useComputerAttachmentUpload: () => ({
    available: true,
    uploadAttachments: mockUploadAttachments,
  }),
}));

// Mock PosthogUtils
vi.mock("@/lib/PosthogUtils", () => ({
  detectEnvironment: vi.fn().mockReturnValue("test"),
  detectPlatform: vi.fn().mockReturnValue("web"),
  standardEventProps: vi.fn().mockReturnValue({}),
}));

// Mock authkit
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    signUp: vi.fn(),
    user: { id: "test-user" },
    isLoading: false,
  }),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));

// The project's installed plugins, as the hidden environment reads them.
// Nothing installed unless a test installs one.
const mockHiddenEnvironment = vi.hoisted(() => ({
  calls: [] as any[],
  state: {
    plugins: [] as any[],
    hasRunnablePlugins: false,
    venue: "hosted" as const,
    pluginServers: [] as any[],
    wanted: false,
    environmentId: null as string | null,
    pluginServerIds: [] as string[],
    failed: false,
    recover: async () => ({ ok: false as const }),
  },
}));
// Spied, not replaced: the real dedupe decides what is said.
vi.mock("@/lib/plugins/plugin-notice-display", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/plugins/plugin-notice-display")
    >();
  return { ...actual, showPluginNotice: vi.fn(actual.showPluginNotice) };
});
vi.mock("@/hooks/use-playground-hidden-environment", () => ({
  usePlaygroundHiddenEnvironment: (input: unknown) => {
    mockHiddenEnvironment.calls.push(input);
    return mockHiddenEnvironment.state;
  },
}));

// Hosted browser availability subscribes through useQueries.
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
  // useChatSession resolves the Convex client to submit elicitation answers
  // straight to the rendezvous table (the blocked replica isn't addressable).
  useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
  useConvexAuth: () => ({
    isAuthenticated: mockConvexAuthState.isAuthenticated,
    isLoading: false,
  }),
  useQuery: (name: MockQueryName, args: unknown) => {
    mockQueryCalls.push({ name, args });
    if (args === "skip") return undefined;
    if (name === "users:getCurrentUser") return mockConvexAuthState.user;
    if (
      mockConvexAuthState.user &&
      typeof name !== "string" &&
      getFunctionName(name) === "plugins:getPluginExtensionAccess"
    ) {
      return { enabled: true };
    }
    if (name === "hosts:getHost") {
      const hostId = (args as { hostId: string }).hostId;
      return mockHostQueryState.byId.get(hostId) ?? mockHostQueryState.result;
    }
    if (name === "hostConfigsV2:getProjectDefault") {
      return mockDefaultHostConfig.result;
    }
    // The reactive chat-history subscription. `useResumedThreadPersistence`
    // reconciles a failed/absent persist receipt against this, so it needs a
    // real cell rather than the blanket null the other queries get.
    if (name === "directChatHistory:getCurrentSession") {
      return mockReactiveHistoryState.session;
    }
    if (name === "directChatHistory:getCurrentSessionWidgetSnapshots") {
      return mockReactiveHistoryState.widgetSnapshots;
    }
    return null;
  },
  useMutation: () => () => Promise.resolve(),
  // COMP-14: useComputerAttachmentUpload pulls in useMintTerminalToken (a
  // Convex action). The flag mock keeps the flow inert; this keeps it mountable.
  useAction: () => () => Promise.resolve({ token: "test-token" }),
}));

// Mock useViews (useProjectServers)
vi.mock("@/hooks/useViews", () => ({
  useProjectServers: () => ({
    serversByName: new Map(),
    serversById: new Map(),
  }),
}));

vi.mock("@/lib/apis/web/chat-history-api", () => ({
  getChatHistoryDetail: mockGetChatHistoryDetail,
  getChatHistoryState: mockGetChatHistoryState,
  chatHistoryAction: (...args: unknown[]) => mockChatHistoryAction(...args),
}));

// Mock useChatSession hook
const mockUseChatSession = {
  // Elicitation surface (hosted). These suites never elicit, but the shape
  // must match the hook's contract or the dialog crashes on undefined.
  pendingElicitations: [],
  respondToElicitation: vi.fn(),
  elicitationResponding: false,
  urlElicitationRequired: [],
  dismissUrlElicitationRequired: vi.fn(),
  messages: [],
  setMessages: vi.fn(),
  // Resolves true like the real hook once the turn is dispatched.
  sendMessage: vi.fn().mockResolvedValue(true),
  stop: vi.fn(),
  status: "ready",
  error: null,
  selectedModel: {
    id: "gpt-4",
    name: "GPT-4",
    provider: "openai",
    contextWindow: 8192,
    maxOutputTokens: 4096,
    supportsTools: true,
    supportsVision: false,
    supportsStreaming: true,
  },
  setSelectedModel: vi.fn(),
  seedReasoningEffort: vi.fn(),
  hasPickedModel: false,
  reasoningEffortLevelsFor: vi.fn(() => ["low", "medium", "high"]),
  setReasoningEffortForModel: vi.fn(),
  // The steady state: the persisted lead id has matched `availableModels`.
  // Leaving this undefined would silently disable the selected-model sanitize
  // effect for every case below. See BACK2-628.
  isSelectedModelResolved: true,
  selectedModelIds: [],
  setSelectedModelIds: vi.fn(),
  multiModelEnabled: false,
  setMultiModelEnabled: vi.fn(),
  // The root session's catalog before its harness filter; the mock has no
  // filter, so it is the same list (and follows per-test overrides).
  get catalogModels() {
    return this.availableModels;
  },
  availableModels: [],
  isAuthLoading: false,
  systemPrompt: "",
  setSystemPrompt: vi.fn(),
  temperature: 0.7,
  setTemperature: vi.fn(),
  toolsMetadata: {},
  toolServerMap: {},
  tokenUsage: null,
  resetChat: vi.fn(),
  loadChatSession: vi.fn(async () => undefined),
  recoverStoppedChat: vi.fn(async (_chatSessionId: string) => false),
  rewindToMessage: vi.fn(),
  detachToLocalFork: vi.fn(async () => ({ chatSessionId: "forked-session" })),
  consumePersistReceipt: vi.fn(() => null),
  consumeTurnAborted: vi.fn(() => false),
  syncResumedVersion: vi.fn(),
  resumedVersion: null,
  restoredToolRenderOverrides: {},
  appSessionScopeId: "live-app-scope",
  chatSessionId: "chat-session-1",
  liveTraceEnvelope: null,
  requestPayloadHistory: [],
  hasTraceSnapshot: false,
  hasLiveTimelineContent: false,
  traceViewsSupported: false,
  requireToolApproval: false,
  setRequireToolApproval: vi.fn(),
  addToolApprovalResponse: vi.fn(),
  isSessionBootstrapComplete: true,
  isStreaming: false,
  disableForAuthentication: false,
  submitBlocked: false,
  hiddenEnvironmentActive: false,
} as any;
let capturedChatSessionOptions: any = null;

vi.mock("@/hooks/use-chat-session", () => ({
  useChatSession: (options: any) => {
    capturedChatSessionOptions = options;
    return mockUseChatSession;
  },
}));

const mockUseHarnessBoxPreparation = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-harness-box-preparation", () => ({
  useHarnessBoxPreparation: (...args: unknown[]) =>
    mockUseHarnessBoxPreparation(...args),
}));

// Mock use-stick-to-bottom
vi.mock("use-stick-to-bottom", () => {
  const StickToBottomComponent = ({
    children,
  }: {
    children: React.ReactNode;
  }) => <div data-testid="stick-to-bottom">{children}</div>;
  StickToBottomComponent.Content = ({
    children,
  }: {
    children: React.ReactNode;
  }) => <div data-testid="stick-to-bottom-content">{children}</div>;

  return {
    StickToBottom: StickToBottomComponent,
    useStickToBottomContext: () => ({
      isAtBottom: true,
      scrollToBottom: vi.fn(),
    }),
  };
});

// Mock Thread component
vi.mock("@/components/chat-v2/thread", () => ({
  Thread: ({
    messages,
    isLoading,
    loadingIndicatorVariant,
    onEditUserMessage,
    editDisabled,
    sendFollowUpMessage,
    onModelContextUpdate,
    onFullscreenChange,
    interactive,
    onToolApprovalResponse,
    toolRenderOverrides,
  }: {
    toolRenderOverrides?: Record<string, import("@/components/chat-v2/thread/tool-render-overrides").ToolRenderOverride>;
    interactive?: boolean;
    onToolApprovalResponse?: (response: any) => unknown;
    messages: any[];
    isLoading: boolean;
    loadingIndicatorVariant?: string;
    onEditUserMessage?: (message: any, text: string) => void;
    editDisabled?: boolean;
    // Widget-driven follow-ups bypass the composer, so tests need the handler
    // itself — a rendered button could never stand in for that path.
    sendFollowUpMessage?: (text: string) => void;
    onModelContextUpdate?: React.ComponentProps<
      typeof import("@/components/chat-v2/thread").Thread
    >["onModelContextUpdate"];
    // A widget going fullscreen is what swaps the docked composer for the
    // pinned overlay; only the widget can report it, so tests drive it here.
    onFullscreenChange?: (fullscreen: boolean) => void;
  }) =>
    (() => {
      mockThread({
        messages,
        isLoading,
        loadingIndicatorVariant,
        onEditUserMessage,
        editDisabled,
        sendFollowUpMessage,
        onModelContextUpdate,
        onFullscreenChange,
        interactive,
        onToolApprovalResponse,
        toolRenderOverrides,
        // The display rules the chat gives the Apps in this thread.
        displayBehavior: useChatAppDisplayBehavior(),
      });
      return (
        <div data-testid="thread">
          <span data-testid="message-count">{messages.length}</span>
          {isLoading && <span data-testid="thread-loading">Loading...</span>}
          {/* Stands in for the per-message edit affordance. Only rendered
              when the affordance isn't suppressed, same as the real
              Thread/MessageView action row. */}
          {onEditUserMessage && (
            <button
              type="button"
              data-testid="edit-first-message"
              disabled={editDisabled}
              onClick={() =>
                onEditUserMessage(messages[0], "Edited text should not leak")
              }
            >
              Edit first message
            </button>
          )}
        </div>
      );
    })(),
}));

// Mock ChatInput component
vi.mock("@/components/chat-v2/chat-input", () => ({
  ChatInput: (props: {
    value: string;
    onChange: (v: string) => void;
    onSubmit: (e: any) => void;
    disabled: boolean;
    submitDisabled?: boolean;
    isLoading?: boolean;
    placeholder: string;
    pulseSubmit?: boolean;
    clientSelector?: unknown;
    onChangeSkillResults?: (results: unknown[]) => void;
    skillResults?: unknown[];
    onModelSelectorOpenChange?: (open: boolean) => void;
    notice?: React.ReactNode;
  }) => {
    // Captures the FULL props object (not just the fields this stub renders)
    // so tests can reach into props the rendered markup below never surfaces
    // — e.g. `onModelSelectorOpenChange`, which drives the layout lock that
    // keeps the single-pane Thread mounted across a compare-mode flip.
    mockChatInputProps(props);
    const theme = useScenarioHostTheme();
    const {
      value,
      onChange,
      onSubmit,
      disabled,
      submitDisabled,
      isLoading,
      placeholder,
      pulseSubmit,
      clientSelector,
      onChangeSkillResults,
      skillResults,
      notice,
    } = props;
    return (
      <form
        data-testid="chat-input"
        data-theme={theme}
        data-loading={isLoading ? "true" : "false"}
        data-skill-count={skillResults?.length ?? 0}
        data-client-selector={clientSelector ? "true" : "false"}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(e);
        }}
      >
        {notice}
        <input
          data-testid="chat-input-field"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          placeholder={placeholder}
        />
        {/* Stands in for the composer's skill picker: attaching a skill is
            what populates `skillResults`, and the injection rule only exists
            on that path. */}
        <button
          type="button"
          data-testid="chat-input-attach-skill"
          onClick={() =>
            onChangeSkillResults?.([
              {
                id: "skill-1",
                skillId: "sk_1",
                name: "release-notes",
                content: "skill body",
              },
            ])
          }
        >
          Attach skill
        </button>
        <button
          type="submit"
          disabled={disabled || !!submitDisabled}
          data-testid="chat-submit-button"
          data-pulsing={pulseSubmit ? "true" : "false"}
        >
          Send
        </button>
      </form>
    );
  },
}));

// Mock ErrorBox. `onRetry` and `onResetChat` are forwarded so tests can verify
// the actions handed to the error banner and click them.
vi.mock("@/components/chat-v2/error", () => ({
  ErrorBox: ({
    message,
    onRetry,
    onResetChat,
  }: {
    message: string;
    onRetry?: () => void;
    onResetChat?: () => void;
  }) => (
    <div data-testid="error-box">
      {message}
      {onRetry && (
        <button data-testid="error-box-retry" onClick={onRetry}>
          Retry
        </button>
      )}
      {onResetChat && (
        <button data-testid="error-box-reset" onClick={onResetChat}>
          Reset chat
        </button>
      )}
    </div>
  ),
}));

vi.mock("@/components/evals/trace-viewer", () => ({
  TraceViewer: (props: {
    forcedViewMode?: "chat" | "timeline" | "raw";
    trace?: unknown;
    displayMode?: "inline" | "pip" | "fullscreen";
    onDisplayModeChange?: (mode: "inline" | "pip" | "fullscreen") => void;
    traceStartedAtMs?: number | null;
    traceEndedAtMs?: number | null;
  }) => {
    mockTraceViewer(props);
    return (
      <div
        data-testid="trace-viewer"
        data-mode={props.forcedViewMode ?? "timeline"}
        data-trace={JSON.stringify(props.trace ?? null)}
      />
    );
  },
}));

vi.mock("@/components/evals/trace-view-mode-tabs", () => {
  const tabs = ({
    mode,
    onModeChange,
  }: {
    mode: "chat" | "timeline" | "raw";
    onModeChange: (mode: "chat" | "timeline" | "raw" | "tools") => void;
  }) => (
    <div data-testid="trace-view-tabs" data-mode={mode}>
      <button onClick={() => onModeChange("chat")}>Chat</button>
      <button onClick={() => onModeChange("timeline")}>Trace</button>
      <button onClick={() => onModeChange("raw")}>Raw</button>
    </div>
  );

  return {
    TraceViewModeTabs: tabs,
    ChatTraceViewModeHeaderBar: ({
      mode,
      onModeChange,
    }: {
      mode: "chat" | "timeline" | "raw";
      onModeChange: (mode: "chat" | "timeline" | "raw" | "tools") => void;
    }) => (
      <div data-testid="chat-trace-view-mode-header-bar">
        {tabs({ mode, onModeChange })}
      </div>
    ),
  };
});

vi.mock("@/components/ui-playground/multi-model-playground-card", () => ({
  MultiModelPlaygroundCard: (props: {
    model: { name: string }; compareId: string; compareKind: string;
    onSendReadinessChange?: (id: string, ready: boolean, error?: string) => void;
  }) => {
    useEffect(() => {
      props.onSendReadinessChange?.(`${props.compareKind}:${props.compareId}`, compareSetup.ready, compareSetup.error);
    }, [props.onSendReadinessChange, props.compareKind, props.compareId, compareSetup.ready, compareSetup.error]);
    mockMultiModelPlaygroundCard(props);
    return (
      <div data-testid="multi-model-playground-card">{props.model.name}</div>
    );
  },
}));

// The org provider config the tab root resolves for its own `useChatSession`.
// Every compare column must receive this same object: a column composes its
// own model list from it, and a "Your providers" model is only in that list
// when the column sees the org providers too.
const mockHostedOrgModelConfig = {
  providers: [{ providerKey: "anthropic", enabled: true, hasSecret: true }],
};

// The live hosted catalog the compare line-up's v1 → v2 migration reads.
// `loading` by default: no migration, so suites that set `selectedModelIds`
// keep exercising the v1 line-up exactly as before.
const mockHostedCatalogState: {
  status: "loading" | "live" | "fallback";
  hostedCatalog: unknown[];
} = { status: "loading", hostedCatalog: [] };
vi.mock("@/hooks/use-hosted-model-catalog", () => ({
  useHostedModelCatalog: () => mockHostedCatalogState,
}));

vi.mock("@/hooks/use-hosted-org-model-config", () => ({
  useHostedOrgModelConfig: () => mockHostedOrgModelConfig,
}));

// Mock ConfirmChatResetDialog
vi.mock(
  "@/components/chat-v2/chat-input/dialogs/confirm-chat-reset-dialog",
  () => ({
    ConfirmChatResetDialog: ({
      open,
      onConfirm,
      onCancel,
    }: {
      open: boolean;
      onConfirm: () => void;
      onCancel: () => void;
    }) =>
      open ? (
        <div data-testid="confirm-dialog">
          <button onClick={onConfirm}>Confirm</button>
          <button onClick={onCancel}>Cancel</button>
        </div>
      ) : null,
  })
);

// Mock FullscreenChatOverlay. It renders the `notice` slot and a
// canSend-driven Send button because the overlay REPLACES the docked
// composer — a stub that dropped either would hide exactly the dead end
// these tests exist to catch. The App attribution regression uses the real overlay.
vi.mock("@/components/chat-v2/fullscreen-chat-overlay", () => ({
  FullscreenChatOverlay: (
    props: React.ComponentProps<
      typeof import("@/components/chat-v2/fullscreen-chat-overlay").FullscreenChatOverlay
    >,
  ) => {
    mockFullscreenChatOverlay(props);
    const RealOverlay = fullscreenRenderer.component;
    if (RealOverlay) return <RealOverlay {...props} />;
    return (
      <div data-testid="fullscreen-overlay">
        {props.notice}
        <input
          data-testid="fullscreen-overlay-input"
          value={props.input ?? ""}
          onChange={(e) => props.onInputChange?.(e.target.value)}
        />
        <button
          type="button"
          data-testid="fullscreen-overlay-send"
          disabled={!props.canSend}
          onClick={() => props.onSend?.()}
        >
          Send
        </button>
      </div>
    );
  },
}));

// Mock MCPJamFreeModelsPrompt
vi.mock("@/components/chat-v2/mcpjam-free-models-prompt", () => ({
  MCPJamFreeModelsPrompt: ({ onSignUp }: { onSignUp: () => void }) => (
    <div data-testid="upsell-prompt">
      <button onClick={onSignUp}>Sign Up</button>
    </div>
  ),
}));

// Mock SafeAreaEditor
vi.mock("../SafeAreaEditor", () => ({
  SafeAreaEditor: () => <div data-testid="safe-area-editor">Safe Area</div>,
}));

// Mock playground-helpers
vi.mock("../playground-helpers", () => ({
  createDeterministicToolMessages: vi.fn().mockReturnValue({ messages: [] }),
}));

// Mock preferences store
const mockPreferencesState = {
  autoConnectServersEnabled: false,
  themeMode: "light",
  themePreset: "soft-pop",
  hostStyle: "claude",
  setThemeMode: vi.fn(),
  setHostStyle: vi.fn(),
};

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: any) =>
    selector ? selector(mockPreferencesState) : mockPreferencesState,
}));

// Mock UI Playground store
const mockUIPlaygroundStore = {
  globals: { locale: "en-US", timeZone: "UTC" },
  deviceType: "mobile",
  customViewport: { width: 375, height: 667 },
  setCustomViewport: vi.fn(),
  setPlaygroundActive: vi.fn(),
  cspMode: "widget-declared",
  setCspMode: vi.fn(),
  mcpAppsCspMode: "widget-declared",
  setMcpAppsCspMode: vi.fn(),
  capabilities: { hover: true, touch: true },
  setCapabilities: vi.fn(),
};

vi.mock("@/stores/ui-playground-store", () => ({
  useUIPlaygroundStore: (selector: any) =>
    selector ? selector(mockUIPlaygroundStore) : mockUIPlaygroundStore,
  DEVICE_VIEWPORT_CONFIGS: {
    mobile: { width: 375, height: 667 },
    tablet: { width: 768, height: 1024 },
    desktop: { width: 1280, height: 800 },
  },
}));

// Mock ClientContextHeader which exports PRESET_DEVICE_CONFIGS
vi.mock("@/components/shared/ClientContextHeader", () => ({
  ClientContextHeader: ({ showThemeToggle }: { showThemeToggle?: boolean }) => (
    <div data-testid="host-context-header">
      {showThemeToggle ? (
        <button data-testid="host-context-theme-toggle">Toggle theme</button>
      ) : null}
    </div>
  ),
  PRESET_DEVICE_CONFIGS: {
    mobile: { width: 375, height: 667, label: "Phone", icon: () => null },
    tablet: { width: 768, height: 1024, label: "Tablet", icon: () => null },
    desktop: { width: 1280, height: 800, label: "Desktop", icon: () => null },
  },
}));

// Mock shared app state (mutate `connectionStatus` in tests when needed)
const mockSharedAppState = {
  servers: {
    "test-server": { connectionStatus: "connected" },
  } as Record<string, { connectionStatus: string }>,
  projects: {},
  activeProjectId: "default",
};

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => mockSharedAppState,
  useOptionalSharedAppState: () => mockSharedAppState,
}));

// Mock chat-helpers (keep real placeholders; stub formatError + a fixed
// starter so tests don't churn when the real starter copy changes)
vi.mock("@/components/chat-v2/shared/chat-helpers", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/components/chat-v2/shared/chat-helpers")
  >();
  return {
    ...actual,
    // A test that needs `errorMessage.code` attaches a `formatted` bag to
    // the Error it hands to `mockUseChatSession.error`.
    formatErrorMessage: (error: any) =>
      error
        ? {
            message: error.message || "Error",
            details: null,
            ...error.formatted,
          }
        : null,
    STARTER_PROMPTS: [{ label: "Starter chip", text: "Starter chip prompt" }],
  };
});

// Mock utils
vi.mock("@/lib/utils", () => ({
  cn: (...args: any[]) => args.filter(Boolean).join(" "),
}));

const sampleLiveTraceEnvelope = {
  traceVersion: 1 as const,
  traceStartedAtMs: 1_700_000_000_000,
  traceEndedAtMs: 1_700_000_000_120,
  messages: [
    { role: "user", content: "Draw the diagram" },
    { role: "assistant", content: "Here is the diagram." },
  ],
  spans: [
    {
      id: "turn-1-step-0",
      name: "Step 1",
      category: "step" as const,
      startMs: 0,
      endMs: 120,
      promptIndex: 0,
      stepIndex: 0,
      status: "ok" as const,
    },
  ],
};

describe("PlaygroundMain", () => {
  const defaultProps = {
    serverName: "test-server",
    pendingExecution: null,
    onExecutionInjected: vi.fn(),
    devtools: PLAYGROUND_DEVTOOLS,
  };

  beforeEach(() => {
    mockPreferencesState.autoConnectServersEnabled = false;
    useActiveChatSessionStore.setState({ restoredSession: null, restorationPending: false, browserLocation: null });
    vi.clearAllMocks();
    mockEnvironmentReadiness.enabled = false;
    localStorage.clear();
    mockConvexAuthState.isAuthenticated = false;
    mockQueryCalls.length = 0;
    mockHostQueryState.result = null;
    mockHostQueryState.byId.clear();
    useComparePaneDisplayStore.setState({ byPane: {} });
    mockDefaultHostConfig.result = null;
    mockReactiveHistoryState.session = undefined;
    mockReactiveHistoryState.widgetSnapshots = undefined;
    capturedChatSessionOptions = null;
    usePlaygroundChatHistoryBridgeStore.getState().setBridge(null);
    mockReadHistory.mockReset();
    mockChatHistoryAction.mockReset();
    mockChatHistoryAction.mockResolvedValue({ ok: true });
    mockPreferencesState.themeMode = "light";
    mockPreferencesState.themePreset = "soft-pop";
    mockPreferencesState.hostStyle = "claude";
    useHostContextStore.setState({
      activeProjectId: null,
      defaultHostContext: {},
      savedHostContext: undefined,
      draftHostContext: {},
      hostContextText: "{}",
      hostContextError: null,
      isSaving: false,
      isDirty: false,
      pendingProjectId: null,
      pendingSavedHostContext: undefined,
      isAwaitingRemoteEcho: false,
    });
    mockSharedAppState.servers["test-server"] = {
      connectionStatus: "connected",
    };
    Object.assign(mockUseChatSession, {
      messages: [],
      status: "ready",
      error: null,
      isAuthLoading: false,
      disableForAuthentication: false,
      submitBlocked: false,
      stoppedTurnSendBlock: null,
      isStreaming: false,
      chatSessionId: "chat-session-1",
      appSessionScopeId: "live-app-scope",
      resumedVersion: null,
      availableModels: [],
      selectedModelIds: [],
      multiModelEnabled: false,
      liveTraceEnvelope: null,
      requestPayloadHistory: [],
      hasTraceSnapshot: false,
      hasLiveTimelineContent: false,
      traceViewsSupported: false,
      // Fresh instance per test: a prior test's `mockResolvedValue` on the
      // shared object would otherwise leak into the next one.
      rewindToMessage: vi.fn(),
      harnessBoxPreparation: null,
    });
    mockThread.mockClear();
    mockChatInputProps.mockClear();
    mockFullscreenChatOverlay.mockClear();
    mockMultiModelPlaygroundCard.mockClear();
    compareSetup.ready = true;
    compareSetup.error = undefined;
  });

  it("routes chat stream local elicitation into the Playground queue", () => {
    mockUseChatSession.multiModelEnabled = true;
    capturedChatSessionOptions = null;
    const view = render(<PlaygroundMain {...defaultProps} enableMultiModelChat />);

    const onLocalElicitationEvent =
      capturedChatSessionOptions?.onLocalElicitationEvent;
    expect(onLocalElicitationEvent).toEqual(expect.any(Function));
    act(() =>
      onLocalElicitationEvent({
        kind: "request",
        requestId: "local:playground-main-test",
        owner: { chatSessionId: "chat-session-1", turnId: "turn-1" },
        message: "Playground chat-stream request",
        schema: { type: "object", properties: {} },
        timestamp: "2027-01-15T00:00:00.000Z",
      }),
    );
    expect(screen.getByText("Playground chat-stream request")).toBeInTheDocument();

    view.unmount();
  });

  it("changes the event agent scope when the same model uses another provider connection", () => {
    const original = mockUseChatSession.selectedModel;
    try {
      const model = { ...original, hosted: false, orgProvider: { id: "provider-a" } };
      mockUseChatSession.selectedModel = model;
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      const firstScope = useEventAgentBridge.getState().agent?.scope;
      expect(firstScope).toContain("provider-a");
      mockUseChatSession.selectedModel = { ...model, orgProvider: { id: "provider-b" } };
      rerender(<PlaygroundMain {...defaultProps} />);
      const nextScope = useEventAgentBridge.getState().agent?.scope;
      expect(nextScope).toContain("provider-b");
      expect(nextScope).not.toBe(firstScope);
    } finally {
      mockUseChatSession.selectedModel = original;
    }
  });

  describe("live App tools through the product publisher and rail", () => {
    beforeEach(() => {
      mockUseChatSession.appSessionScopeId = "live-app-scope";
      useAppToolsRegistry.getState().setEnabled(true);
      useAppToolsRegistry.setState({ aliases: new Map(), instancesByBridgeId: new Map(), activeBridgeByParent: new Map(), pendingControllers: new Map() });
      useAppToolInvocationLog.getState().clear();
    });

    it("keeps manual selection and pending calls across conflict continuation, then isolates a source reopen", async () => {
      const counter = makeAppInstance({
        bridgeId: "counter", chatSessionId: "live-app-scope", appName: "Live counter",
        tools: [{ name: "read_count", inputSchema: { type: "object" } }],
      });
      const answer = { content: [{ type: "text" as const, text: "3" }] };
      const call = vi.spyOn(counter.bridge, "callTool").mockResolvedValue(answer);
      await useAppToolsRegistry.getState().registerInstance(counter);
      await useAppToolsRegistry.getState().registerInstance(makeAppInstance({
        bridgeId: "other-tab", chatSessionId: "other-lifetime", appName: "Other counter",
      }));
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      const rail = renderHook(() => useAppToolRun());
      const section = render(<AppToolsSection searchQuery="" onSelect={rail.result.current.select} />);
      expect(screen.getByText("Live counter")).toBeInTheDocument();
      expect(screen.queryByText("Other counter")).not.toBeInTheDocument();
      fireEvent.click(screen.getByText("read_count"));
      await act(async () => rail.result.current.run());
      expect(rail.result.current.result).toEqual({ ok: true, text: "3" });
      expect(call).toHaveBeenCalledOnce();
      const key = rail.result.current.selectedKey;
      const pendingAnswer = Promise.withResolvers<typeof answer>();
      call.mockReturnValueOnce(pendingAnswer.promise);
      let pending: Promise<void> = Promise.resolve();
      act(() => { pending = rail.result.current.run(); });
      const controller = [...useAppToolsRegistry.getState().pendingControllers.get("counter")!][0];
      // Mirror the hook's confirmed conflict commit: row changes, lifetime does not.
      mockUseChatSession.chatSessionId = "fork-row";
      rerender(<PlaygroundMain {...defaultProps} />);
      expect(useActiveChatSessionStore.getState().sessionId).toBe("fork-row");
      expect(controller.signal.aborted).toBe(false);
      expect(rail.result.current.selectedKey).toBe(key);
      await act(async () => { pendingAnswer.resolve(answer); await pending; });
      expect(rail.result.current.result).toEqual({ ok: true, text: "3" });
      expect(useAppToolInvocationLog.getState().records.at(-1)?.chatSessionId).toBe("chat-session-1");
      await act(async () => rail.result.current.run());
      expect(useAppToolInvocationLog.getState().records.at(-1)).toMatchObject({
        chatSessionId: "fork-row", appSessionScopeId: "live-app-scope", initiatedBy: "user",
      });
      expect(useTrafficLogStore.getState().items[0]?.message).toMatchObject({
        chatSessionId: "fork-row", appSessionScopeId: "live-app-scope", initiatedBy: "user",
      });
      const lateAnswer = Promise.withResolvers<typeof answer>();
      call.mockReturnValueOnce(lateAnswer.promise);
      act(() => { pending = rail.result.current.run(); });
      const staleController = [...useAppToolsRegistry.getState().pendingControllers.get("counter")!][0];
      mockUseChatSession.chatSessionId = "chat-session-1";
      mockUseChatSession.appSessionScopeId = "reopened-lifetime";
      rerender(<PlaygroundMain {...defaultProps} />);
      expect(staleController.signal.aborted).toBe(true);
      expect(rail.result.current.groups).toEqual([]);
      expect(rail.result.current.selectedKey).toBeNull();
      expect(screen.queryByText("Live counter")).not.toBeInTheDocument();
      await act(async () => { lateAnswer.resolve(answer); await pending; });
      expect(rail.result.current.result).toBeNull();
      section.unmount();
    });
  });

  it("preserves the reopened source's forms when the fork's archive finishes later", async () => {
    mockUseChatSession.chatSessionId = "fork";
    mockUseChatSession.appSessionScopeId = "source";
    const identity = {
      actorId: "user-1",
      projectId: "project-1",
      hostId: "hlk3m9x2q7v5b8n1t4r6s0dc",
    };
    mockPosthogFlags.add("plugin-extensions-enabled");
    mockConvexAuthState.isAuthenticated = true;
    mockConvexAuthState.user = { _id: identity.actorId };
    mockSharedAppState.projects = {
      default: { sharedProjectId: identity.projectId },
    };
    localStorage.setItem(
      "mcp-previewed-host-id",
      JSON.stringify({ [identity.projectId]: identity.hostId }),
    );
    mockHostQueryState.result = {
      hostId: identity.hostId,
      name: "Claude",
      config: { hostStyle: "claude" },
    };
    const pendingForm = (chatId: string) => {
      const cancel = vi.fn();
      const id = crypto.randomUUID();
      const unregister = registerComposerForm({
        id,
        workspaceId: chatOwnerWorkspace(identity, chatId).workspaceId,
        serverName: "test-server",
        cancel,
      });
      return { id, cancel, unregister };
    };
    const source = pendingForm("source");
    const fork = pendingForm("fork");
    try {
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      const finishArchive =
        usePlaygroundChatHistoryBridgeStore.getState().bridge?.onSessionAction;
      expect(finishArchive).toBeDefined();
      mockUseChatSession.chatSessionId = "source";
      rerender(<PlaygroundMain {...defaultProps} />);
      expect(fork.cancel).not.toHaveBeenCalled();
      await act(async () => {
        await finishArchive!({
          action: "archive",
          session: {
            _id: "history-fork",
            chatSessionId: "fork",
            firstMessagePreview: "App",
            status: "active",
            directVisibility: "private",
            version: 1,
            messageCount: 1,
            startedAt: 1,
            lastActivityAt: 1,
            isPinned: false,
            manualUnread: false,
            isUnread: false,
          },
        });
      });
      expect(fork.cancel).toHaveBeenCalledOnce();
      expect(source.cancel).not.toHaveBeenCalled();
      expect(useComposerFormStore.getState().forms).toContainEqual(
        expect.objectContaining({ id: source.id }),
      );
    } finally {
      source.unregister();
      fork.unregister();
      mockPosthogFlags.delete("plugin-extensions-enabled");
      mockConvexAuthState.user = null;
      mockSharedAppState.projects = {};
    }
  });

  it.each([false, true])("retains only unsnapshotted injected Apps through the real reactive same-row history refresh (saved raw result: %s)", async (savedRawResult) => {
    mockConvexAuthState.isAuthenticated = true;
    invalidateChatHistoryPrefetch();
    const session = {
      _id: "refresh-row", chatSessionId: "chat-session-1", version: 4,
      firstMessagePreview: "Apps", status: "active" as const,
      directVisibility: "private" as const, messageCount: 2,
      startedAt: 1, lastActivityAt: 1, isPinned: false, manualUnread: false,
      isUnread: false, messagesBlobUrl: "https://storage.test/refresh-v4",
      resumeConfig: { selectedServers: ["test-server"] },
    };
    const message = (ids: string[]) => ({ id: "apps", role: "assistant", parts: ids.map((toolCallId) => ({
      type: "dynamic-tool", toolName: "counter", toolCallId, state: "output-available", input: {}, output: {},
    })) });
    mockUseChatSession.messages = [message(["live", "removed", "snapshotted"])];
    const originalLoad = mockUseChatSession.loadChatSession.getMockImplementation();
    mockUseChatSession.loadChatSession.mockImplementation(async (incoming) => {
      mockUseChatSession.resumedVersion = incoming.version;
      if (incoming.version === 5) {
        mockUseChatSession.messages = [message(["live", "snapshotted"])];
        mockUseChatSession.restoredToolRenderOverrides = {
          snapshotted: { cachedWidgetHtmlUrl: "https://storage.test/saved.html" },
          ...(savedRawResult ? { live: { toolOutput: { content: [{ type: "text", text: "latest raw result" }] } } } : {}),
        };
      }
      capturedChatSessionOptions.onReset("hydrate", {
        appSessionScopeId: mockUseChatSession.appSessionScopeId,
        messages: mockUseChatSession.messages,
        toolRenderOverrides: mockUseChatSession.restoredToolRenderOverrides,
        persistedSnapshotToolCallIds: incoming.version === 5 ? ["snapshotted"] : [],
      });
    });
    try {
      mockReadHistory.mockResolvedValue({ ok: true, session, widgetSnapshots: [] });
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBeNull());
      await act(async () => { await usePlaygroundChatHistoryBridgeStore.getState().bridge?.onSelectThread(session); });
      for (const toolCallId of ["live", "removed", "snapshotted"]) {
        vi.mocked(createDeterministicToolMessages).mockReturnValueOnce({ messages: [], toolCallId });
        rerender(<PlaygroundMain {...defaultProps} pendingExecution={{ toolName: "counter", toolCallId, params: {}, result: {}, renderOverride: {
          cachedWidgetHtmlUrl: "https://storage.test/injected.html", resourceUri: "ui://counter", serverId: "counter-server",
        } }} />);
      }
      rerender(<PlaygroundMain {...defaultProps} />);
      expect(mockThread.mock.lastCall?.[0].toolRenderOverrides.live).toBeDefined();
      mockUseChatSession.resumedVersion = 4;
      mockReactiveHistoryState.session = { ...session, version: 5, messagesBlobUrl: "https://storage.test/refresh-v5" };
      mockReactiveHistoryState.widgetSnapshots = [];
      rerender(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => expect(mockUseChatSession.loadChatSession).toHaveBeenCalledWith(
        expect.objectContaining({ version: 5 }), expect.anything(),
      ));
      const overrides = mockThread.mock.lastCall?.[0].toolRenderOverrides;
      expect(overrides.live?.cachedWidgetHtmlUrl).toBe("https://storage.test/injected.html");
      expect(overrides.live?.resourceUri).toBe("ui://counter");
      expect(overrides.live?.serverId).toBe("counter-server");
      if (savedRawResult) {
        expect(overrides.live?.toolOutput).toEqual({ content: [{ type: "text", text: "latest raw result" }] });
      }
      expect(overrides).not.toHaveProperty("removed");
      expect(overrides.snapshotted?.cachedWidgetHtmlUrl).toBe("https://storage.test/saved.html");
      // An explicit different-row selection with identical tool ids cannot inherit metadata.
      mockUseChatSession.appSessionScopeId = "other-lifetime";
      mockUseChatSession.restoredToolRenderOverrides = {};
      mockReactiveHistoryState.session = undefined;
      mockReactiveHistoryState.widgetSnapshots = undefined;
      mockReadHistory.mockResolvedValue({ ok: true, session: { ...session, _id: "other-row", chatSessionId: "other-row" }, widgetSnapshots: [] });
      await act(async () => { await usePlaygroundChatHistoryBridgeStore.getState().bridge?.onSelectThread({ ...session, _id: "other-row", chatSessionId: "other-row" }); });
      rerender(<PlaygroundMain {...defaultProps} />);
      expect(mockThread.mock.lastCall?.[0].toolRenderOverrides).not.toHaveProperty("live");
    } finally {
      mockUseChatSession.loadChatSession.mockImplementation(originalLoad ?? (async () => undefined));
      mockUseChatSession.restoredToolRenderOverrides = {};
      invalidateChatHistoryPrefetch();
    }
  });

  describe("display rules for the chat's Apps", () => {
    it("keeps the empty thread layout while an inline entry App follows a conflict fork", () => {
      const owner = renderHook(() => useThreadAppWorkspace(null, []));
      const state: ReturnType<extensionWorkspace.ExtensionStore["getState"]> = {
        enabled: true,
        global: null,
        chats: {
          source: {
            ...owner.result.current,
            apps: [{
              key: "entry",
              server: { serverId: "server", name: "Server" },
              declaration: { kind: "thread", toolName: "entry", title: "Entry" },
              status: "loading",
              abort: new AbortController(),
              inline: true,
            }],
          },
        },
        currentChatId: "source",
        includedPluginTools: null,
        railSlot: null,
        takeoverSlot: null,
        inlineSlot: null,
        railRevealSeq: 0,
        railDismissSeq: 0,
        modelFullscreen: null,
      };
      const read = vi
        .spyOn(extensionWorkspace, "useExtensionWorkspaceState")
        .mockImplementation((select) => select(state));
      try {
        mockUseChatSession.chatSessionId = "source";
        mockUseChatSession.appSessionScopeId = "source";
        const view = render(<PlaygroundMain {...defaultProps} />);
        expect(screen.getByTestId("thread")).toBeInTheDocument();
        expect(screen.getByTestId("message-count")).toHaveTextContent("0");
        mockUseChatSession.chatSessionId = "fork-row";
        view.rerender(<PlaygroundMain {...defaultProps} />);
        expect(screen.queryByTestId("playground-empty-state-shell")).not.toBeInTheDocument();
        expect(screen.getByTestId("thread")).toBeInTheDocument();
      } finally {
        read.mockRestore();
        owner.unmount();
      }
    });

    it("keeps pending App tool labels in the real fullscreen overlay after a conflict fork", async () => {
      const registryState = useAppToolsRegistry.getState();
      const previousDeviceType = mockUIPlaygroundStore.deviceType;
      try {
        const actual = await vi.importActual<
          typeof import("@/components/chat-v2/fullscreen-chat-overlay")
        >("@/components/chat-v2/fullscreen-chat-overlay");
        fullscreenRenderer.component = actual.FullscreenChatOverlay;
        useAppToolsRegistry.getState().setEnabled(true);
        useAppToolsRegistry.setState({
          aliases: new Map(),
          instancesByBridgeId: new Map(),
          activeBridgeByParent: new Map(),
          pendingControllers: new Map(),
        });
        await act(async () =>
          useAppToolsRegistry.getState().registerInstance(
            makeAppInstance({ chatSessionId: "source", appName: "Chess" }),
          ),
        );
        const alias = [...useAppToolsRegistry.getState().aliases.keys()][0];
        expect(alias).toBeTruthy();
        mockUseChatSession.chatSessionId = "source";
        mockUseChatSession.appSessionScopeId = "source";
        mockUseChatSession.messages = [{
          id: "pending-app-call",
          role: "assistant",
          parts: [{
            type: "dynamic-tool",
            toolCallId: "pending",
            toolName: alias,
            state: "input-available",
            input: {},
          }],
        }];
        mockUIPlaygroundStore.deviceType = "fill";
        useHostContextStore.setState({
          draftHostContext: { displayMode: "fullscreen" },
        });
        const view = render(<PlaygroundMain {...defaultProps} />);
        act(() => mockThread.mock.lastCall?.[0].onFullscreenChange(true));
        fireEvent.click(screen.getByRole("button", { name: "Expand chat" }));
        expect(screen.getByText("make_move")).toBeInTheDocument();
        mockUseChatSession.chatSessionId = "fork-row";
        view.rerender(<PlaygroundMain {...defaultProps} />);
        expect(screen.getByText("make_move")).toBeInTheDocument();
        expect(screen.getByText("from Chess")).toBeInTheDocument();
        expect(screen.queryByText(alias)).not.toBeInTheDocument();
      } finally {
        fullscreenRenderer.component = null;
        mockUIPlaygroundStore.deviceType = previousDeviceType;
        useAppToolsRegistry.setState(registryState);
      }
    });

    it("gives a Claude chat's Apps none while plugin extensions are off, though the provider is mounted", () => {
      // PlaygroundTab mounts the provider whatever the flag says; the flag is
      // off in this suite.
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Open it" }] },
      ];
      render(
        <ExtensionWorkspaceProvider>
          <PlaygroundMain {...defaultProps} />
        </ExtensionWorkspaceProvider>,
      );
      expect(mockThread).toHaveBeenCalled();
      expect(mockThread.mock.calls.at(-1)?.[0].displayBehavior).toBeUndefined();
    });
  });

  describe("installed plugins (hidden environment)", () => {
    const bitsServer = {
      serverId: "srv_bits",
      name: "bits-cad",
      pluginId: "plg_bits",
      pluginLabel: "Bits & Bolts",
    };
    const bitsRow = {
      pluginId: "plg_bits",
      pluginVersionId: "ver_bits",
      name: "bits-and-bolts",
      displayName: "Bits & Bolts",
      status: "active",
      servers: [
        {
          serverId: "srv_bits",
          name: "bits-cad",
          componentKey: "cad",
          placement: "remote",
        },
      ],
      skills: [],
    };
    const nothing = { ...mockHiddenEnvironment.state };
    const recover = vi.fn(async () => ({ ok: false as const }));

    function installBits(environmentId: string | null = "env_hidden") {
      mockHiddenEnvironment.state = {
        ...nothing,
        plugins: [bitsRow],
        hasRunnablePlugins: true,
        pluginServers: [bitsServer],
        wanted: true,
        environmentId,
        pluginServerIds: ["srv_bits"],
        recover,
      };
    }

    afterEach(() => {
      mockHiddenEnvironment.state = { ...nothing };
      mockHiddenEnvironment.calls = [];
      mockUseChatSession.hiddenEnvironmentActive = false;
      resetShownPluginNotices();
    });

    it("composes for the previewed client only while the environments UI is hidden", () => {
      render(<PlaygroundMain {...defaultProps} />);
      expect(mockHiddenEnvironment.calls.at(-1)).toMatchObject({
        eligible: true,
      });
    });

    it("hands the chat hook the composition beside the ordinary client-turn context", () => {
      installBits();
      render(<PlaygroundMain {...defaultProps} />);
      expect(capturedChatSessionOptions.requestLocation).toBe("ui_playground");
      const hosted = capturedChatSessionOptions.hostedContext;
      expect(hosted.hiddenEnvironment).toEqual({
        environmentId: "env_hidden",
        pluginServerIds: ["srv_bits"],
        venue: "hosted",
        recover,
      });
      // Not an explicit environment: the chat hook decides per turn whether
      // the web route can carry it, so the client-turn fields stay.
      expect(hosted).not.toHaveProperty("executionTarget");
      expect(hosted).not.toHaveProperty("environmentOverrides");
      // The plugin's server never enters the chat's own selection.
      expect(capturedChatSessionOptions.selectedServers).not.toContain(
        "bits-cad",
      );
      expect(hosted.selectedServerIds).not.toContain("srv_bits");
    });

    it("leaves the chat-hook context exactly as it was without a runnable plugin", () => {
      render(<PlaygroundMain {...defaultProps} />);
      const plain = capturedChatSessionOptions.hostedContext;
      expect(plain).not.toHaveProperty("hiddenEnvironment");
      expect(plain.requiresWebChatApi).toBeUndefined();
    });

    it("shows the plugin's servers as on and read-only while the chat carries them", () => {
      installBits();
      mockUseChatSession.hiddenEnvironmentActive = true;
      render(<PlaygroundMain {...defaultProps} />);
      const composer = mockChatInputProps.mock.calls.at(-1)?.[0] as any;
      expect(composer.pluginServers).toEqual([bitsServer]);
      // No environment chrome: the environments UI is hidden.
      expect(composer.environmentServers).toBeUndefined();
      expect(composer.executionTarget).toBeUndefined();
    });

    it("says once per chat, when a message is sent, which plugins were skipped and why", () => {
      vi.mocked(showPluginNotice).mockClear();
      mockHiddenEnvironment.state = {
        ...nothing,
        plugins: [{ ...bitsRow, status: "skipped", reason: "needs_auth" }],
      };
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      // Opening a chat says nothing.
      expect(showPluginNotice).not.toHaveBeenCalled();

      // Two sends: the status enters "submitted" each time.
      for (let send = 0; send < 2; send += 1) {
        mockUseChatSession.status = "submitted";
        rerender(<PlaygroundMain {...defaultProps} />);
        mockUseChatSession.status = "ready";
        rerender(<PlaygroundMain {...defaultProps} />);
      }

      const skipped = {
        kind: "skipped",
        plugins: [
          {
            pluginId: "plg_bits",
            name: "bits-and-bolts",
            displayName: "Bits & Bolts",
            reason: "needs_auth",
          },
        ],
      };
      // Asked on each send; the real dedupe says it once for the chat.
      expect(showPluginNotice).toHaveBeenCalledTimes(2);
      expect(showPluginNotice).toHaveBeenCalledWith("chat-session-1", skipped);
      expect(
        vi.mocked(showPluginNotice).mock.results.map((r) => r.value),
      ).toEqual([true, false]);
    });

    it("names a plugin it did not start because it runs on this computer", () => {
      vi.mocked(showPluginNotice).mockClear();
      mockHiddenEnvironment.state = {
        ...nothing,
        plugins: [
          {
            ...bitsRow,
            status: "skipped",
            reason: "placement",
            componentKey: "cad",
            servers: [{ ...bitsRow.servers[0], placement: "local" }],
          },
        ],
      };
      try {
        const { rerender } = render(<PlaygroundMain {...defaultProps} />);
        mockUseChatSession.status = "submitted";
        rerender(<PlaygroundMain {...defaultProps} />);
        expect(showPluginNotice).toHaveBeenCalledWith("chat-session-1", {
          kind: "skipped",
          plugins: [
            {
              pluginId: "plg_bits",
              name: "bits-and-bolts",
              displayName: "Bits & Bolts",
              reason: "placement",
              placement: "local",
            },
          ],
        });
      } finally {
        mockUseChatSession.status = "ready";
      }
    });

    it("says nothing when a restored chat is opened, however many turns it has", () => {
      vi.mocked(showPluginNotice).mockClear();
      mockHiddenEnvironment.state = {
        ...nothing,
        plugins: [{ ...bitsRow, status: "skipped", reason: "needs_auth" }],
      };
      const userTurn = (id: string) => ({
        id,
        role: "user",
        parts: [{ type: "text", text: id }],
      });
      mockUseChatSession.messages = [userTurn("u1")];
      try {
        const { rerender } = render(<PlaygroundMain {...defaultProps} />);
        // Another session opens: its id changes first, then its transcript
        // (more user turns than the last one) lands. Neither is a send.
        mockUseChatSession.chatSessionId = "chat-session-restored";
        rerender(<PlaygroundMain {...defaultProps} />);
        mockUseChatSession.messages = [
          userTurn("r1"),
          userTurn("r2"),
          userTurn("r3"),
        ];
        rerender(<PlaygroundMain {...defaultProps} />);
        expect(showPluginNotice).not.toHaveBeenCalled();

        // A send in it does.
        mockUseChatSession.status = "submitted";
        rerender(<PlaygroundMain {...defaultProps} />);
        expect(showPluginNotice).toHaveBeenCalledWith(
          "chat-session-restored",
          expect.objectContaining({ kind: "skipped" }),
        );
      } finally {
        mockUseChatSession.status = "ready";
        mockUseChatSession.chatSessionId = "chat-session-1";
        mockUseChatSession.messages = [];
      }
    });

    it("does not say that plugins are disabled in comparisons", async () => {
      vi.mocked(showPluginNotice).mockClear();
      installBits();
      const models = [
        {
          id: "anthropic/claude-sonnet-4.5",
          name: "Sonnet",
          provider: "anthropic",
        },
        { id: "openai/gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
      ];
      mockUseChatSession.availableModels = models as any;
      mockUseChatSession.multiModelEnabled = true;
      try {
        const props = { ...defaultProps, enableMultiModelChat: true };
        // Through the composer's own handlers: in compare mode there is one
        // input per column.
        const compareSend = async (text: string) => {
          await act(async () => {
            (mockChatInputProps.mock.calls.at(-1)?.[0] as any).onChange(text);
          });
          await act(async () => {
            await (mockChatInputProps.mock.calls.at(-1)?.[0] as any).onSubmit({
              preventDefault: () => {},
            });
          });
        };
        const { rerender } = render(<PlaygroundMain {...props} />);
        await compareSend("first");
        await compareSend("second");
        mockUseChatSession.chatSessionId = "chat-session-2";
        rerender(<PlaygroundMain {...props} />);
        await compareSend("third");
        expect(showPluginNotice).not.toHaveBeenCalledWith(
          expect.anything(), expect.objectContaining({ reason: "compare" }),
        );
      } finally {
        mockUseChatSession.chatSessionId = "chat-session-1";
        mockUseChatSession.availableModels = [];
        mockUseChatSession.multiModelEnabled = false;
      }
    });

    it.each([undefined, "This project has reached its setup limit."])(
      "retains the compare draft and attachments when a lane is unavailable: %s",
      async (error) => {
        compareSetup.ready = false;
        compareSetup.error = error;
        mockUseChatSession.availableModels = [
          { id: "openai/gpt-5-mini", name: "Mini", provider: "openai" },
          {
            id: "anthropic/claude-sonnet-4.5",
            name: "Sonnet",
            provider: "anthropic",
          },
        ];
        mockUseChatSession.multiModelEnabled = true;
        try {
          render(<PlaygroundMain {...defaultProps} enableMultiModelChat />);
          type Composer = {
            onChange: (text: string) => void;
            onSubmit: (e: { preventDefault: () => void }) => Promise<void>;
            value: string;
            fileAttachments: unknown[];
            onChangeFileAttachments: (files: unknown[]) => void;
          };
          const latest = () =>
            mockChatInputProps.mock.calls.at(-1)?.[0] as Composer;
          const attachment = {
            id: "file-1",
            name: "notes.txt",
            file: new File(["notes"], "notes.txt"),
            url: "blob:notes",
          };
          await act(async () => {
            latest().onChange("Keep this prompt");
            latest().onChangeFileAttachments([attachment]);
          });
          const before =
            mockMultiModelPlaygroundCard.mock.calls.at(-1)?.[0].broadcastRequest;
          await act(async () => latest().onSubmit({ preventDefault() {} }));
          await act(async () => {
            useAgentToolPromptBridge.getState().requestRun("Keep this agent prompt");
          });
          await act(async () => {});
          expect(latest().value).toBe("Keep this agent prompt");
          expect(latest().fileAttachments).toEqual([attachment]);
          expect(
            mockMultiModelPlaygroundCard.mock.calls.at(-1)?.[0].broadcastRequest,
          ).toBe(before);
        } finally {
          mockUseChatSession.availableModels = [];
          mockUseChatSession.multiModelEnabled = false;
          compareSetup.ready = true;
          compareSetup.error = undefined;
        }
      },
    );

    it("shows no plugin servers on a turn that runs without them", () => {
      installBits();
      mockUseChatSession.hiddenEnvironmentActive = false;
      render(<PlaygroundMain {...defaultProps} />);
      const composer = mockChatInputProps.mock.calls.at(-1)?.[0] as any;
      expect(composer.pluginServers).toEqual([]);
    });
  });

  it("shows local manual-tool input before a chat thread exists", () => {
    const store = useMrtrElicitationStore.getState();
    vi.spyOn(store, "connect").mockImplementation(() => {});
    store.__reset();
    render(<PlaygroundMain {...defaultProps} />);
    act(() => store.__ingest({
      type: "mrtr_input_request", opId: "manual-review", roundKey: "manual-review:1", round: 1,
      serverId: "test-server", timestamp: new Date().toISOString(),
      requests: [{ key: "review", mode: "form", message: "Manual review input", requestedSchema: {
        type: "object", properties: { approved: { type: "boolean" } },
      } }],
    }));
    expect(screen.getByText("Manual review input")).toBeInTheDocument();
    store.__reset();
  });

  describe("rendering", () => {
    it("sends the project default's browser capability when no host is selected", () => {
      mockConvexAuthState.isAuthenticated = true;
      mockDefaultHostConfig.result = { builtInToolIds: ["browser"] };
      mockSharedAppState.projects = { default: { sharedProjectId: "project-1" } };
      // Cloud reads the host's capability as-is; a local Browser answers from
      // its own setting instead.
      localStorage.setItem("mcp-browser-engine:project-1", "cloud");
      try {
        render(<PlaygroundMain {...defaultProps} />);
        expect(capturedChatSessionOptions.builtInToolIds).toEqual(["browser"]);
      } finally {
        mockSharedAppState.projects = {};
      }
    });

    it("does not inherit default capabilities while an explicit host loads or disables them", () => {
      const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
      mockConvexAuthState.isAuthenticated = true;
      mockDefaultHostConfig.result = { builtInToolIds: ["browser"] };
      localStorage.setItem(
        "mcp-previewed-host-id",
        JSON.stringify({ "project-1": hostId })
      );
      mockHostQueryState.result = undefined;
      const props = { ...defaultProps, activeProjectId: "project-1" };
      const { rerender } = render(<PlaygroundMain {...props} />);
      expect(capturedChatSessionOptions.builtInToolIds).toBeUndefined();

      mockHostQueryState.result = {
        hostId,
        name: "Explicit host",
        config: { builtInToolIds: [] },
      };
      rerender(<PlaygroundMain {...props} />);
      expect(capturedChatSessionOptions.builtInToolIds).toEqual([]);
    });

    describe("per-card compare keyed by comparisonKey", () => {
      const V2_KEY = "mcp-inspector-selected-model-selections.v2";
      const sonnet = {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        provider: "anthropic",
        hosted: true,
        supportedReasoningEfforts: ["low", "medium", "high"],
      };
      const gpt = {
        id: "openai/gpt-5-mini",
        name: "GPT-5 Mini",
        provider: "openai",
        hosted: true,
        supportedReasoningEfforts: ["low", "high"],
      };
      const hosted = (modelId: string, effort?: string) => ({
        modelId,
        source: "hosted",
        fallback: { provider: "openrouter", model: "none" },
        ...(effort ? { settings: { reasoningEffort: effort } } : {}),
      });
      const renderedCardProps = () => {
        // Props of the cards in the most recent grid render, in order.
        const calls = mockMultiModelPlaygroundCard.mock.calls.map(
          ([props]) => props,
        );
        const count = screen.getAllByTestId(
          "multi-model-playground-card",
        ).length;
        return calls.slice(-count);
      };

      beforeEach(() => {
        mockUseChatSession.availableModels = [sonnet, gpt] as any;
        mockUseChatSession.selectedModel = sonnet as any;
        mockUseChatSession.multiModelEnabled = true;
        mockHostedCatalogState.status = "loading";
        mockHostedCatalogState.hostedCatalog = [];
      });
      afterEach(() => {
        mockUseChatSession.availableModels = [];
        mockUseChatSession.selectedModel = {
          id: "gpt-4",
          name: "GPT-4",
          provider: "openai",
        } as any;
        mockHostedCatalogState.status = "loading";
      });

      it("restores two cards of one model at two efforts after a reload, each sending its own effort", () => {
        // What a previous session saved (storage v2): Sonnet at Low and High.
        localStorage.setItem(
          V2_KEY,
          JSON.stringify([
            hosted(sonnet.id, "low"),
            hosted(sonnet.id, "high"),
          ]),
        );
        render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

        const cards = renderedCardProps();
        expect(cards).toHaveLength(2);
        expect(cards.map((props) => props.compareLabel)).toEqual([
          "Claude Sonnet 4.5 · Low",
          "Claude Sonnet 4.5 · High",
        ]);
        expect(cards.map((props) => props.reasoningEffort)).toEqual([
          "low",
          "high",
        ]);
        // Two cards, two identities: keyed by comparisonKey, not model id.
        expect(new Set(cards.map((props) => props.compareId)).size).toBe(2);
        expect(cards.every((props) => props.model.id === sonnet.id)).toBe(true);
        // Each card has its own chip.
        expect(cards.map((props) => props.effort?.value)).toEqual([
          "low",
          "high",
        ]);
      });

      it("adds a card of the same model at another level from the model menu, and changes one card's effort alone", () => {
        localStorage.setItem(V2_KEY, JSON.stringify([hosted(sonnet.id)]));
        render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

        let [lead] = renderedCardProps();
        expect(lead.reasoningEffort).toBeUndefined();
        const menu = (mockChatInputProps.mock.calls.at(-1)?.[0] as any)
          .modelEfforts;
        // The menu shows Sonnet's Default as picked, High as not.
        const sonnetEfforts = menu.rowEfforts(sonnet);
        expect(sonnetEfforts.isPicked(undefined)).toBe(true);
        expect(sonnetEfforts.isPicked("high")).toBe(false);
        act(() => {
          menu.onModelEffortSelect(sonnet, "high");
        });
        let cards = renderedCardProps();
        expect(cards.map((props) => props.reasoningEffort)).toEqual([
          undefined,
          "high",
        ]);
        expect(cards.map((props) => props.compareLabel)).toEqual([
          "Claude Sonnet 4.5 · Default",
          "Claude Sonnet 4.5 · High",
        ]);

        // The lead card's chip changes only the lead card.
        [lead] = cards;
        act(() => {
          lead.effort.onChange("low");
        });
        cards = renderedCardProps();
        expect(cards.map((props) => props.reasoningEffort)).toEqual([
          "low",
          "high",
        ]);
        expect(JSON.parse(localStorage.getItem(V2_KEY) ?? "[]")).toEqual([
          hosted(sonnet.id, "low"),
          hosted(sonnet.id, "high"),
        ]);

        // The composer chip is shown in compare and edits the lead card.
        const composer = mockChatInputProps.mock.calls.at(-1)?.[0] as any;
        expect(composer.reasoningEffort).toBe("low");
        expect(composer.onReasoningEffortChange).toBeTypeOf("function");
      });

      it("settles a saved comparison column when an effort change replaces its card", () => {
        localStorage.setItem(V2_KEY, JSON.stringify([hosted(sonnet.id)]));
        render(
          <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />,
        );
        const [lead] = renderedCardProps();
        // The card is still restoring a comparison saved before sign-in.
        window.history.replaceState({}, "", "/?comparisonRecovery=saved");
        const column = { kind: "model", order: 0, hasMessages: true };
        sessionStorage.setItem(
          "mcp-comparison-auth-v1:saved",
          JSON.stringify({
            version: 1,
            id: "saved",
            projectId: "local",
            multiModelEnabled: true,
            hostIds: [],
            modelSelections: null,
            selectedServers: [],
            clickedColumn: lead.compareId,
            continuationId: "c1",
            columns: [
              { ...column, compareId: lead.compareId, chatSessionId: "a" },
            ],
          }),
        );
        try {
          act(() => {
            lead.effort.onChange("low");
          });
          expect(
            sessionStorage.getItem("mcp-comparison-auth-v1:saved"),
          ).toBeNull();
          expect(window.location.search).toBe("");
        } finally {
          sessionStorage.clear();
          window.history.replaceState({}, "", "/");
        }
      });

      it("caps the line-up at three cards", () => {
        localStorage.setItem(
          V2_KEY,
          JSON.stringify([
            hosted(sonnet.id, "low"),
            hosted(sonnet.id, "medium"),
            hosted(sonnet.id, "high"),
            hosted(gpt.id),
          ]),
        );
        render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

        const cards = renderedCardProps();
        expect(cards.map((props) => props.reasoningEffort)).toEqual([
          "low",
          "medium",
          "high",
        ]);
        // At the cap neither the model menu's efforts nor its model rows
        // can add a fourth card.
        const composer = mockChatInputProps.mock.calls.at(-1)?.[0] as any;
        act(() => {
          composer.modelEfforts.onModelEffortSelect(gpt, "high");
        });
        expect(renderedCardProps()).toHaveLength(3);
        act(() => {
          composer.onSelectedModelsChange([sonnet, gpt]);
        });
        expect(renderedCardProps()).toHaveLength(3);
        expect(JSON.parse(localStorage.getItem(V2_KEY) ?? "[]")).toHaveLength(3);
      });

      it("keeps both efforts of a model when the picker adds another model", () => {
        localStorage.setItem(
          V2_KEY,
          JSON.stringify([
            hosted(sonnet.id, "low"),
            hosted(sonnet.id, "high"),
          ]),
        );
        render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);
        const composer = mockChatInputProps.mock.calls.at(-1)?.[0] as any;
        act(() => {
          composer.onSelectedModelsChange([sonnet, gpt]);
        });
        const cards = renderedCardProps();
        expect(
          cards.map((props) => [props.model.id, props.reasoningEffort]),
        ).toEqual([
          [sonnet.id, "low"],
          [sonnet.id, "high"],
          [gpt.id, undefined],
        ]);
      });

      it("migrates a v1 line-up once the live catalog loaded, never before", () => {
        mockUseChatSession.selectedModelIds = [sonnet.id, gpt.id];
        localStorage.setItem(
          "mcp-inspector-selected-models",
          JSON.stringify([sonnet.id, gpt.id]),
        );
        const { rerender } = render(
          <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />,
        );
        // Catalog loading: v1 behaviour, nothing written.
        expect(localStorage.getItem(V2_KEY)).toBeNull();
        expect(renderedCardProps().map((props) => props.compareId)).toEqual([
          sonnet.id,
          gpt.id,
        ]);

        mockHostedCatalogState.status = "live";
        mockHostedCatalogState.hostedCatalog = [sonnet, gpt];
        rerender(
          <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />,
        );
        expect(JSON.parse(localStorage.getItem(V2_KEY) ?? "null")).toEqual([
          { ...hosted(sonnet.id), fallback: { provider: "none", model: "none" } },
          { ...hosted(gpt.id), fallback: { provider: "none", model: "none" } },
        ]);
        // Default selections key as the bare id: same cards as before.
        expect(renderedCardProps().map((props) => props.compareId)).toEqual([
          sonnet.id,
          gpt.id,
        ]);
        mockUseChatSession.selectedModelIds = [];
      });
    });

    describe("host model and effort seeding", () => {
      const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
      const hostedGpt5 = {
        id: "openai/gpt-5",
        name: "GPT-5",
        provider: "openai",
        hosted: true,
      };
      const byokGpt5 = { id: "gpt-5", name: "GPT-5", provider: "openai" };
      const selection = (effort?: string) => ({
        modelId: "openai/gpt-5",
        source: "local",
        connectionRef: { kind: "localProvider", providerKey: "openai" },
        nativeModelId: "gpt-5",
        fallback: { provider: "none", model: "none" },
        ...(effort ? { settings: { reasoningEffort: effort } } : {}),
      });
      const previewHost = (modelSelection: unknown) => {
        mockConvexAuthState.isAuthenticated = true;
        localStorage.setItem(
          "mcp-previewed-host-id",
          JSON.stringify({ "project-1": hostId })
        );
        mockHostQueryState.result = {
          hostId,
          name: "Host",
          config: {
            id: "cfg",
            modelId: "openai/gpt-5",
            modelSelection,
            systemPrompt: "",
            temperature: 0.7,
            requireToolApproval: false,
          },
        };
      };

      it("keeps a BYOK host on its own row, never the hosted row of the same id", async () => {
        mockUseChatSession.availableModels = [hostedGpt5, byokGpt5] as any;
        previewHost(selection("high"));
        render(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.setSelectedModel).toHaveBeenCalled();
        });
        const picked = mockUseChatSession.setSelectedModel.mock.calls.at(-1)![0];
        expect(picked.hosted).not.toBe(true);
        expect(mockUseChatSession.seedReasoningEffort).toHaveBeenCalledWith(
          picked,
          "high"
        );
        mockUseChatSession.availableModels = [];
      });

      // A host SWITCH in the session (a new config id on the previewed host).
      const switchHost = (configId: string, modelSelection: unknown) => {
        mockHostQueryState.result = {
          hostId,
          name: `Host ${configId}`,
          config: {
            id: configId,
            modelId: "openai/gpt-5",
            modelSelection,
            systemPrompt: "",
            temperature: 0.7,
            requireToolApproval: false,
          },
        };
      };

      it("keeps pane 1 on a reload: the host does not replace a saved compare pane", async () => {
        const V2_KEY = "mcp-inspector-selected-model-selections.v2";
        const saved = [
          {
            modelId: "openai/gpt-5",
            source: "hosted",
            settings: { reasoningEffort: "low" },
            fallback: { provider: "openrouter", model: "none" },
          },
          {
            modelId: "openai/gpt-5",
            source: "hosted",
            settings: { reasoningEffort: "high" },
            fallback: { provider: "openrouter", model: "none" },
          },
        ];
        localStorage.setItem(V2_KEY, JSON.stringify(saved));
        mockUseChatSession.availableModels = [hostedGpt5, byokGpt5] as any;
        previewHost(selection("high"));
        render(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        // The single chat still takes the host's model, as it always has…
        await waitFor(() => {
          expect(mockUseChatSession.setSelectedModel).toHaveBeenCalled();
        });
        // …but the compare panes are exactly what the user saved.
        expect(JSON.parse(localStorage.getItem(V2_KEY) ?? "[]")).toEqual(saved);
        mockUseChatSession.availableModels = [];
      });

      it("keeps the single chat's picked model on a reload, and seeds again on a host edit", async () => {
        mockUseChatSession.availableModels = [hostedGpt5, byokGpt5] as any;
        mockUseChatSession.hasPickedModel = true;
        previewHost(selection("high"));
        const { rerender } = render(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.setSystemPrompt).toHaveBeenCalled();
        });
        expect(mockUseChatSession.setSelectedModel).not.toHaveBeenCalled();
        expect(mockUseChatSession.seedReasoningEffort).not.toHaveBeenCalled();

        switchHost("cfg-edited", selection("high"));
        rerender(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.setSelectedModel).toHaveBeenCalled();
        });
        mockUseChatSession.hasPickedModel = false;
        mockUseChatSession.availableModels = [];
      });

      it("puts a BYOK host's High on the lead compare card on the user's key, and clears it on a switch to a host with none", async () => {
        const V2_KEY = "mcp-inspector-selected-model-selections.v2";
        localStorage.setItem(
          V2_KEY,
          JSON.stringify([
            {
              modelId: "openai/gpt-5",
              source: "hosted",
              fallback: { provider: "openrouter", model: "none" },
            },
          ]),
        );
        mockUseChatSession.availableModels = [hostedGpt5, byokGpt5] as any;
        previewHost(undefined);
        const { rerender } = render(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.setSelectedModel).toHaveBeenCalled();
        });

        // Switch to a BYOK host saved at High: pane 1 follows it.
        switchHost("cfg-a", selection("high"));
        rerender(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(JSON.parse(localStorage.getItem(V2_KEY) ?? "[]")).toEqual([
            {
              modelId: "openai/gpt-5",
              source: "local",
              connectionRef: { kind: "localProvider", providerKey: "openai" },
              nativeModelId: "gpt-5",
              settings: { reasoningEffort: "high" },
              fallback: { provider: "none", model: "none" },
            },
          ]);
        });

        switchHost("cfg-b", selection());
        rerender(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          const [lead] = JSON.parse(localStorage.getItem(V2_KEY) ?? "[]");
          expect(lead.source).toBe("local");
          expect(lead.settings).toBeUndefined();
        });
        mockUseChatSession.availableModels = [];
      });

      it("keeps a saved compare card whose row has not loaded yet when a host switch seeds the lead", async () => {
        const V2_KEY = "mcp-inspector-selected-model-selections.v2";
        // The second card runs on an org connection whose row arrives later
        // (the org-provider query resolves after the host).
        const orgCard = {
          modelId: "anthropic/claude-sonnet-4.5",
          source: "org",
          connectionRef: { kind: "orgProvider", id: "orgprov_late" },
          fallback: { provider: "none", model: "none" },
        };
        localStorage.setItem(
          V2_KEY,
          JSON.stringify([
            {
              modelId: "openai/gpt-5",
              source: "hosted",
              fallback: { provider: "openrouter", model: "none" },
            },
            orgCard,
          ])
        );
        mockUseChatSession.availableModels = [hostedGpt5, byokGpt5] as any;
        previewHost(undefined);
        const { rerender } = render(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.setSelectedModel).toHaveBeenCalled();
        });
        switchHost("cfg-a", selection("high"));
        rerender(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          const [lead] = JSON.parse(localStorage.getItem(V2_KEY) ?? "[]");
          expect(lead?.settings).toEqual({ reasoningEffort: "high" });
        });
        expect(JSON.parse(localStorage.getItem(V2_KEY) ?? "[]")).toContainEqual(
          orgCard
        );
        mockUseChatSession.availableModels = [];
      });

      it("clears a previous host's effort when the next host saved none", async () => {
        mockUseChatSession.availableModels = [hostedGpt5, byokGpt5] as any;
        previewHost(selection("high"));
        const { rerender } = render(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.seedReasoningEffort).toHaveBeenCalledTimes(1);
        });
        mockHostQueryState.result = {
          hostId,
          name: "Host B",
          config: {
            id: "cfg-b",
            modelId: "openai/gpt-5",
            modelSelection: selection(),
            systemPrompt: "",
            temperature: 0.7,
            requireToolApproval: false,
          },
        };
        rerender(
          <PlaygroundMain {...defaultProps} activeProjectId="project-1" />
        );
        await waitFor(() => {
          expect(mockUseChatSession.seedReasoningEffort).toHaveBeenLastCalledWith(
            expect.anything(),
            undefined
          );
        });
        mockUseChatSession.availableModels = [];
      });
    });

    it("renders the component", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("chat-input")).toBeInTheDocument();
    });

    it("renders the empty-state composer in mobile fullscreen takeover mode", () => {
      render(<PlaygroundMain {...defaultProps} displayMode="fullscreen" />);

      expect(screen.getByTestId("chat-input")).toBeInTheDocument();
      expect(
        screen.queryByTestId("fullscreen-overlay")
      ).not.toBeInTheDocument();
    });

    it("renders device controls", () => {
      render(<PlaygroundMain {...defaultProps} />);

      // Device controls are rendered by ClientContextHeader (mocked)
      expect(screen.getByTestId("host-context-header")).toBeInTheDocument();
    });

    it("renders theme toggle button", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.getByTestId("host-context-theme-toggle")
      ).toBeInTheDocument();
    });

    it("starts shared-session rail chats with project visibility", async () => {
      render(<PlaygroundMain {...defaultProps} />);

      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });
      expect(capturedChatSessionOptions.directVisibility).toBe("private");

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onNewChat({ shared: true }));
      });

      await waitFor(() => {
        expect(capturedChatSessionOptions.directVisibility).toBe("project");
      });
      expect(mockUseChatSession.resetChat).toHaveBeenCalled();
    });

    it("drops the chat-input client chip after the active session is shared", async () => {
      const privateSessionLocal = {
        _id: "history-share-gate-1",
        chatSessionId: "chat-session-share-gate-1",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      const sharedSessionLocal = {
        ...privateSessionLocal,
        directVisibility: "project" as const,
        version: 5,
      };
      mockReadHistory
        .mockResolvedValueOnce({
          ok: true,
          session: privateSessionLocal,
          widgetSnapshots: [],
        })
        .mockResolvedValueOnce({
          ok: true,
          session: sharedSessionLocal,
          widgetSnapshots: [],
        });
      // The opened thread is the current chat, so its refreshed detail binds.
      mockUseChatSession.chatSessionId = privateSessionLocal.chatSessionId;

      render(<PlaygroundMain {...defaultProps} />);

      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });

      // Private sessions get the chat-input client chip wired up.
      expect(screen.getByTestId("chat-input")).toHaveAttribute(
        "data-client-selector",
        "true"
      );

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(privateSessionLocal));
      });
      await waitFor(() => {
        expect(capturedChatSessionOptions.directVisibility).toBe("private");
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(
          bridge?.onSessionAction?.({
            action: "share",
            session: privateSessionLocal,
          })
        );
      });

      await waitFor(() => {
        expect(capturedChatSessionOptions.directVisibility).toBe("project");
      });
      // Shared sessions can't switch hosts — `clientSelector` is left undefined.
      expect(screen.getByTestId("chat-input")).toHaveAttribute(
        "data-client-selector",
        "false"
      );
    });

    it("refuses the send but KEEPS the thread when the pre-send sync fails transiently", async () => {
      // `refreshCurrentHistorySession` returns null for 403/404 — the thread is
      // gone — and callers detach on that. A network blip or 5xx must NOT be
      // flattened into the same signal, or a brief history-API outage tears
      // users off perfectly valid conversations.
      const session = {
        _id: "history-1",
        chatSessionId: "chat-session-1",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      // The detail cache is module-level and this file clears it per test
      // rather than in beforeEach; without this, the session ids below stay
      // cached and shift the next test's mockResolvedValueOnce queue.
      invalidateChatHistoryPrefetch();
      // A non-empty transcript, so a detach would take the FORK branch and be
      // visible as a `detachToLocalFork` call rather than a silent no-op.
      mockUseChatSession.messages = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      ];
      mockReadHistory.mockResolvedValueOnce({
        ok: true,
        session,
        widgetSnapshots: [],
      });

      render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(session));
      });

      // A rail-opened conversation records no host or environment, so the
      // composer discloses that and holds the first reply until the user
      // accepts the target it will actually run on. Accept it here — this test
      // is about the pre-send SYNC, not about the target disclosure.
      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge")
      );

      mockGetChatHistoryDetail.mockClear();
      mockGetChatHistoryState.mockClear();

      // Control: with the sync healthy the send goes through, so the assertions
      // below are about the failure and not about a submit path that never runs.
      mockReadHistory.mockResolvedValue({
        ok: true,
        session,
        widgetSnapshots: [],
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "first message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      expect(mockGetChatHistoryState).toHaveBeenCalledTimes(1);
      expect(mockGetChatHistoryDetail).not.toHaveBeenCalled();

      mockReadHistory.mockRejectedValue(new Error("network down"));
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "another message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });

      // Blocked, because a blind send could clobber another writer...
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      // ...but the conversation is still the user's; nothing was forked away.
      expect(mockUseChatSession.detachToLocalFork).not.toHaveBeenCalled();

      // Leave the module-level detail cache as this test found it — the ids
      // above are reused by later tests, which queue their own
      // `mockResolvedValueOnce` responses and would otherwise be served stale.
      invalidateChatHistoryPrefetch();
    });

    it("drops the send but keeps the open thread when its pre-send read lands after another thread opened", async () => {
      const session = {
        _id: "history-1",
        chatSessionId: "chat-session-1",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      invalidateChatHistoryPrefetch();
      // A non-empty transcript, so a detach would show as `detachToLocalFork`.
      mockUseChatSession.messages = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      ];
      mockReadHistory.mockResolvedValueOnce({
        ok: true,
        session,
        widgetSnapshots: [],
      });
      const view = render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });
      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(session));
      });
      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge")
      );
      let resolveLate!: (value: unknown) => void;
      mockReadHistory.mockReturnValue(
        new Promise((resolve) => {
          resolveLate = resolve;
        })
      );
      mockGetChatHistoryState.mockClear();
      try {
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "first message" },
        });
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        expect(mockGetChatHistoryState).toHaveBeenCalledTimes(1);
        // Another conversation is now the open one.
        mockUseChatSession.chatSessionId = "chat-session-2";
        view.rerender(<PlaygroundMain {...defaultProps} />);
        await act(async () => {
          resolveLate({ ok: true, session, widgetSnapshots: [] });
        });
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(mockUseChatSession.detachToLocalFork).not.toHaveBeenCalled();
      } finally {
        mockUseChatSession.chatSessionId = "chat-session-1";
        invalidateChatHistoryPrefetch();
      }
    });

    it("sends without the pre-send read only while the live session matches the thread's version and visibility", async () => {
      // The live session subscription runs only for a Convex-authenticated user.
      mockConvexAuthState.isAuthenticated = true;
      const session = {
        _id: "history-1",
        chatSessionId: "chat-session-1",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      invalidateChatHistoryPrefetch();
      mockUseChatSession.messages = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      ];
      mockReadHistory.mockResolvedValueOnce({
        ok: true,
        session,
        widgetSnapshots: [],
      });
      render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });
      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(session));
      });
      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge")
      );
      // The live subscription holds the thread at the cursor's version.
      mockUseChatSession.resumedVersion = 4;
      mockReactiveHistoryState.session = { ...session };
      mockReactiveHistoryState.widgetSnapshots = [];
      mockGetChatHistoryState.mockClear();
      mockReadHistory.mockResolvedValue({ ok: true, session, widgetSnapshots: [] });

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "first message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      expect(mockGetChatHistoryState).not.toHaveBeenCalled();

      // Shared elsewhere, version unchanged: the turn must not send the old
      // visibility unchecked, so the read runs again.
      mockReactiveHistoryState.session = {
        ...session,
        directVisibility: "project" as const,
      };
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "second message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      expect(mockGetChatHistoryState).toHaveBeenCalledTimes(1);
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(2);
      invalidateChatHistoryPrefetch();
    });

    it("keeps active playground thread visibility in sync after sharing", async () => {
      const privateSession = {
        _id: "history-1",
        chatSessionId: "chat-session-1",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: {
          selectedServers: ["test-server"],
        },
      };
      const sharedSession = {
        ...privateSession,
        directVisibility: "project" as const,
        version: 5,
      };
      mockReadHistory
        .mockResolvedValueOnce({
          ok: true,
          session: privateSession,
          widgetSnapshots: [],
        })
        .mockResolvedValueOnce({
          ok: true,
          session: sharedSession,
          widgetSnapshots: [],
        });

      render(<PlaygroundMain {...defaultProps} />);

      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(privateSession));
      });
      await waitFor(() => {
        expect(capturedChatSessionOptions.directVisibility).toBe("private");
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(
          bridge?.onSessionAction?.({
            action: "share",
            session: privateSession,
          })
        );
      });

      await waitFor(() => {
        expect(capturedChatSessionOptions.directVisibility).toBe("project");
      });
    });

    // Removed: "passes the requested loading indicator variant to Thread".
    // PlaygroundMain no longer accepts a `loadingIndicatorVariant` prop —
    // the inner Thread reads the host id from `ScenarioHostStyleProvider`
    // context. Brand-indicator behavior is covered in
    // `LoadingIndicatorContent.test.tsx` and `Thread.test.tsx`.
  });

  // PLB-456: a send waits on the pre-send history sync while the draft is
  // still in the box. A second Enter (or a Send click) in that window must not
  // start a second send.
  describe("send in progress", () => {
    const session = {
      _id: "history-1",
      chatSessionId: "chat-session-1",
      firstMessagePreview: "Hello",
      status: "active" as const,
      directVisibility: "private" as const,
      messageCount: 2,
      version: 4,
      startedAt: 1,
      lastActivityAt: 1,
      isPinned: false,
      manualUnread: false,
      isUnread: false,
      messagesBlobUrl: "https://storage.test/blob",
      resumeConfig: { selectedServers: ["test-server"] },
    };
    const detail = { ok: true, session, widgetSnapshots: [] };
    let originalSendMessage: unknown;
    let sendMessage: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      invalidateChatHistoryPrefetch();
      originalSendMessage = mockUseChatSession.sendMessage;
      // `undefined` reads as a refused send; these tests need sends that go out.
      sendMessage = vi.fn().mockResolvedValue(true);
      mockUseChatSession.sendMessage = sendMessage;
      mockUseChatSession.messages = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      ];
    });

    afterEach(() => {
      mockUseChatSession.sendMessage = originalSendMessage;
      invalidateChatHistoryPrefetch();
      // These tests hold or answer the pre-send read; hand later tests the
      // shared default again.
      mockGetChatHistoryState.mockReset();
      mockGetChatHistoryState.mockImplementation((...args: unknown[]) =>
        mockReadHistory(...args),
      );
    });

    type Items = { id: string }[];
    const composerProps = () =>
      mockChatInputProps.mock.calls.at(-1)?.[0] as {
        value: string;
        isSubmitting?: boolean;
        onChange: (text: string) => void;
        onSubmit: (e: { preventDefault: () => void }) => Promise<void>;
        fileAttachments: Items;
        mcpPromptResults: Items;
        skillResults: Items;
        onChangeFileAttachments: Dispatch<SetStateAction<unknown[]>>;
        onChangeMcpPromptResults: Dispatch<SetStateAction<unknown[]>>;
        onChangeSkillResults: Dispatch<SetStateAction<unknown[]>>;
      };

    async function openSavedThread() {
      mockGetChatHistoryDetail.mockResolvedValueOnce(detail);
      const view = render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null,
        );
      });
      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(session));
      });
      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge"),
      );
      return view;
    }

    /** Every pre-send sync from here on waits on the same pending request. */
    function holdPreSendSync() {
      let resolve!: () => void;
      const pending = new Promise((done) => {
        resolve = () => done(detail);
      });
      mockGetChatHistoryState.mockReturnValue(pending);
      return resolve;
    }

    it("sends once when a second submit lands while the pre-send sync is pending", async () => {
      await openSavedThread();
      const releaseSync = holdPreSendSync();
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "second message" },
      });

      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      expect(composerProps().isSubmitting).toBe(true);
      expect(sendMessage).not.toHaveBeenCalled();
      const rendersBeforeRelease = mockChatInputProps.mock.calls.length;

      await act(async () => releaseSync());

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      // A late second send would land after one more flush.
      await act(async () => {});
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "second message" }),
      );
      expect(composerProps()).toMatchObject({ isSubmitting: false, value: "" });
      // The lock is never released while the sent draft is still in the box,
      // so Enter can't send it again in between.
      for (const [props] of mockChatInputProps.mock.calls.slice(
        rendersBeforeRelease,
      )) {
        expect(props.isSubmitting === false && props.value !== "").toBe(false);
      }
    });

    it.each([
      ["text added after the sent text", "first plus more", "plus more"],
      ["an edited draft", "frist", "frist"],
      ["a continued last word", "firstly", "firstly"],
      ["nothing when the box was left alone", "first", ""],
    ])(
      "leaves %s in the box once the send goes out",
      async (_case, typed, left) => {
        await openSavedThread();
        const releaseSync = holdPreSendSync();
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "first" },
        });
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: typed },
        });

        await act(async () => releaseSync());

        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
        expect(sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "first" }),
        );
        await waitFor(() => expect(composerProps().isSubmitting).toBe(false));
        expect(composerProps().value).toBe(left);
      },
    );

    const typeAndSubmit = async (text: string) => {
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: text },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
    };

    it("keeps files, prompts and skills added while the send prepares", async () => {
      const revoke = vi
        .spyOn(URL, "revokeObjectURL")
        .mockImplementation(() => {});
      const add = (id: string) =>
        act(() => {
          composerProps().onChangeFileAttachments((c) => [
            ...c,
            {
              id,
              file: new File(["x"], `${id}.png`, { type: "image/png" }),
              previewUrl: `blob:${id}`,
            },
          ]);
          composerProps().onChangeMcpPromptResults((c) => [
            ...c,
            {
              id,
              name: id,
              namespacedName: `s/${id}`,
              serverId: "s",
              result: {},
            },
          ]);
          composerProps().onChangeSkillResults((c) => [
            ...c,
            { id, skillId: id, name: id, content: "body" },
          ]);
        });
      const ids = (
        key: "fileAttachments" | "mcpPromptResults" | "skillResults",
      ) => composerProps()[key].map((item) => item.id);
      try {
        await openSavedThread();
        const releaseSync = holdPreSendSync();
        add("sent");
        await typeAndSubmit("first");
        add("added");

        await act(async () => releaseSync());

        await waitFor(() => expect(composerProps().isSubmitting).toBe(false));
        expect(sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            files: [expect.objectContaining({ filename: "sent.png" })],
          }),
        );
        expect(ids("fileAttachments")).toEqual(["added"]);
        expect(ids("mcpPromptResults")).toEqual(["added"]);
        expect(ids("skillResults")).toEqual(["added"]);
        expect(revoke).toHaveBeenCalledWith("blob:sent");
        expect(revoke).not.toHaveBeenCalledWith("blob:added");

        // The kept image is released once it is sent.
        await typeAndSubmit("second");
        await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:added"));
      } finally {
        revoke.mockRestore();
      }
    });

    it("keeps text typed in the fullscreen composer while its send prepares", async () => {
      const deviceType = mockUIPlaygroundStore.deviceType;
      mockUIPlaygroundStore.deviceType = "fill";
      useHostContextStore.setState({
        draftHostContext: { displayMode: "fullscreen" },
      });
      try {
        const { rerender } = await openSavedThread();
        await act(async () => {
          rerender(<PlaygroundMain {...defaultProps} />);
        });
        await act(async () => {
          mockThread.mock.calls.at(-1)?.[0].onFullscreenChange(true);
        });
        const overlay = () =>
          mockFullscreenChatOverlay.mock.calls.at(-1)?.[0] as {
            onSend: () => void;
            input?: string;
            isSubmitting?: boolean;
          };
        const type = (value: string) =>
          fireEvent.change(screen.getByTestId("fullscreen-overlay-input"), {
            target: { value },
          });
        const releaseSync = holdPreSendSync();
        type("first");
        await act(async () => overlay().onSend());
        type("first plus more");

        await act(async () => releaseSync());

        await waitFor(() => expect(overlay().isSubmitting).toBe(false));
        expect(sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "first" }),
        );
        expect(overlay().input).toBe("plus more");
      } finally {
        mockUIPlaygroundStore.deviceType = deviceType;
      }
    });

    it("keeps text typed while a compare send converts its attachment", async () => {
      mockUseChatSession.messages = [];
      mockUseChatSession.availableModels = [
        { id: "openai/gpt-5-mini", name: "Mini", provider: "openai" },
        {
          id: "anthropic/claude-sonnet-4.5",
          name: "Sonnet",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.multiModelEnabled = true;
      const read = FileReader.prototype.readAsDataURL;
      const held: Array<() => void> = [];
      const hold = vi
        .spyOn(FileReader.prototype, "readAsDataURL")
        .mockImplementation(function (this: FileReader, blob: Blob) {
          held.push(() => read.call(this, blob));
        });
      try {
        render(<PlaygroundMain {...defaultProps} enableMultiModelChat />);
        await act(async () => {
          composerProps().onChangeFileAttachments([
            { id: "f1", file: new File(["x"], "a.png", { type: "image/png" }) },
          ]);
          composerProps().onChange("first");
        });
        let submitted!: Promise<void>;
        await act(async () => {
          submitted = composerProps().onSubmit({ preventDefault() {} });
        });
        await waitFor(() => expect(held).toHaveLength(1));
        await act(async () => composerProps().onChange("first plus more"));

        await act(async () => {
          held.forEach((release) => release());
          await submitted;
        });

        await waitFor(() =>
          expect(
            mockMultiModelPlaygroundCard.mock.calls.at(-1)?.[0].broadcastRequest
              ?.text,
          ).toBe("first"),
        );
        expect(composerProps().value).toBe("plus more");
      } finally {
        hold.mockRestore();
        mockUseChatSession.availableModels = [];
        mockUseChatSession.multiModelEnabled = false;
      }
    });

    it("keeps text typed while a starter prompt's send prepares", async () => {
      mockUseChatSession.messages = [];
      let dispatch!: (sent: boolean) => void;
      sendMessage.mockImplementation(
        () => new Promise<boolean>((done) => (dispatch = done)),
      );
      render(<PlaygroundMain {...defaultProps} />);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
      });
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "typed meanwhile" },
      });

      await act(async () => dispatch(true));

      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Starter chip prompt" }),
      );
      expect(composerProps().value).toBe("typed meanwhile");
    });

    const thread = () =>
      mockThread.mock.calls.at(-1)?.[0] as {
        onModelContextUpdate: (
          toolCallId: string,
          context: { structuredContent: Record<string, unknown> },
        ) => void;
      };
    const addContext = (toolCallId: string) =>
      act(() =>
        thread().onModelContextUpdate(toolCallId, {
          structuredContent: { toolCallId },
        }),
      );
    const sentContexts = () =>
      sendMessage.mock.calls.map(([options]) =>
        options.widgetModelContext.map(
          (entry: { toolCallId: string }) => entry.toolCallId,
        ),
      );

    it("keeps App context added while the send prepares", async () => {
      await openSavedThread();
      addContext("call_sent");
      const releaseSync = holdPreSendSync();
      await typeAndSubmit("first");
      addContext("call_added");

      await act(async () => releaseSync());
      await waitFor(() => expect(composerProps().isSubmitting).toBe(false));
      await typeAndSubmit("second");

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
      expect(sentContexts()).toEqual([["call_sent"], ["call_added"]]);
    });

    it("keeps App context added while an 'Ask agent to run' send prepares", async () => {
      await openSavedThread();
      mockGetChatHistoryState.mockResolvedValue(detail);
      let dispatch!: (sent: boolean) => void;
      sendMessage.mockImplementationOnce(
        () => new Promise<boolean>((done) => (dispatch = done)),
      );
      addContext("call_sent");
      try {
        await act(async () => {
          useAgentToolPromptBridge.getState().requestRun("Run read_file");
        });
        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
        addContext("call_added");
        await act(async () => dispatch(true));
        await typeAndSubmit("next");

        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
        expect(sentContexts()).toEqual([["call_sent"], ["call_added"]]);
      } finally {
        useAgentToolPromptBridge.setState({ pending: null });
      }
    });

    it("keeps the draft and frees Send when the pre-send sync fails", async () => {
      await openSavedThread();
      mockGetChatHistoryState.mockRejectedValue(new Error("network down"));
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "another message" },
      });

      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });

      expect(sendMessage).not.toHaveBeenCalled();
      expect(composerProps()).toMatchObject({
        value: "another message",
      });
      expect(composerProps().isSubmitting).toBeFalsy();

      mockGetChatHistoryState.mockResolvedValue(detail);
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("sends once when the fullscreen composer submits twice during the pre-send sync", async () => {
      const deviceType = mockUIPlaygroundStore.deviceType;
      mockUIPlaygroundStore.deviceType = "fill";
      useHostContextStore.setState({
        draftHostContext: { displayMode: "fullscreen" },
      });
      try {
        const { rerender } = await openSavedThread();
        // A widget going fullscreen swaps the docked composer for the overlay.
        await act(async () => {
          rerender(<PlaygroundMain {...defaultProps} />);
        });
        await act(async () => {
          mockThread.mock.calls.at(-1)?.[0].onFullscreenChange(true);
        });
        expect(screen.getByTestId("fullscreen-overlay")).toBeInTheDocument();
        const overlay = () =>
          mockFullscreenChatOverlay.mock.calls.at(-1)?.[0] as {
            onSend: () => void;
            isSubmitting?: boolean;
          };

        const releaseSync = holdPreSendSync();
        fireEvent.change(screen.getByTestId("fullscreen-overlay-input"), {
          target: { value: "from fullscreen" },
        });
        await act(async () => {
          overlay().onSend();
          overlay().onSend();
        });
        expect(overlay().isSubmitting).toBe(true);

        await act(async () => releaseSync());
        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
        // A late second send would land after one more flush.
        await act(async () => {});
        expect(sendMessage).toHaveBeenCalledTimes(1);
        expect(overlay().isSubmitting).toBe(false);
      } finally {
        mockUIPlaygroundStore.deviceType = deviceType;
      }
    });

    it("ignores a starter chip clicked while a composer submit is being prepared", async () => {
      mockUseChatSession.messages = [];
      render(<PlaygroundMain {...defaultProps} />);
      await act(async () => {
        composerProps().onChangeFileAttachments([
          {
            id: "f1",
            file: new File(["x"], "note.txt", { type: "text/plain" }),
          },
        ]);
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "draft with a file" },
      });

      // The submit holds the lock from its first await; the chip lands in it.
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
        fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
      });

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      await act(async () => {});
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "draft with a file" }),
      );
    });

    it("sends a starter prompt once when it is clicked twice while the server connects", async () => {
      mockUseChatSession.messages = [];
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "disconnected",
      };
      const readies: Array<() => void> = [];
      const ready = () => readies.forEach((r) => r());
      const ensureServersReady = vi.fn(
        () =>
          new Promise((done) => {
            readies.push(() =>
              done({
                readyServerNames: ["test-server"],
                missingServerNames: [],
                failedServerNames: [],
                reauthServerNames: [],
              }),
            );
          }),
      );
      render(
        <PlaygroundMain
          {...defaultProps}
          ensureServersReady={ensureServersReady}
        />,
      );

      const chip = screen.getByRole("button", { name: "Starter chip" });
      // Separate events, as two real clicks are: the first one's re-render
      // lands in between.
      await act(async () => {
        fireEvent.click(chip);
      });
      await act(async () => {
        fireEvent.click(chip);
      });
      await act(async () => ready());

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      // A late second send would land after one more flush.
      await act(async () => {});
      expect(sendMessage).toHaveBeenCalledTimes(1);
      // The second click never started a send of its own.
      expect(ensureServersReady).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Starter chip prompt" }),
      );
    });

    it("sends a starter prompt once when it is clicked again before the send is dispatched", async () => {
      mockUseChatSession.messages = [];
      // The hosted preflight inside sendMessage: the send is not dispatched
      // yet, so the chips are still on screen.
      let dispatch!: (sent: boolean) => void;
      sendMessage.mockImplementation(
        () => new Promise<boolean>((done) => (dispatch = done)),
      );
      render(<PlaygroundMain {...defaultProps} />);

      const chip = screen.getByRole("button", { name: "Starter chip" });
      await act(async () => {
        fireEvent.click(chip);
      });
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      await act(async () => {
        fireEvent.click(chip);
      });
      await act(async () => dispatch(true));
      await act(async () => {});
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("puts a refused starter prompt back in the composer", async () => {
      mockUseChatSession.messages = [];
      sendMessage.mockResolvedValue(false);
      render(<PlaygroundMain {...defaultProps} />);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
      });

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "Starter chip prompt",
      );
    });

    describe("Cancel sending", () => {
      const cancelProps = () =>
        mockChatInputProps.mock.calls.at(-1)?.[0] as {
          isSubmitting?: boolean;
          onCancelSubmit?: () => void;
        };
      const failWith = (error: Error) => {
        let reject!: () => void;
        mockGetChatHistoryState.mockReturnValue(
          new Promise((_, fail) => {
            reject = () => fail(error);
          }),
        );
        return reject;
      };

      it("cancels from the fullscreen App chat and sends nothing", async () => {
        const deviceType = mockUIPlaygroundStore.deviceType;
        mockUIPlaygroundStore.deviceType = "fill";
        useHostContextStore.setState({
          draftHostContext: { displayMode: "fullscreen" },
        });
        try {
          const { rerender } = await openSavedThread();
          await act(async () => {
            rerender(<PlaygroundMain {...defaultProps} />);
          });
          await act(async () => {
            mockThread.mock.calls.at(-1)?.[0].onFullscreenChange(true);
          });
          const overlay = () =>
            mockFullscreenChatOverlay.mock.calls.at(-1)?.[0] as {
              onSend: () => void;
              onCancelSubmit?: () => void;
              isSubmitting?: boolean;
            };
          const releaseSync = holdPreSendSync();
          fireEvent.change(screen.getByTestId("fullscreen-overlay-input"), {
            target: { value: "from fullscreen" },
          });
          await act(async () => overlay().onSend());
          expect(overlay().isSubmitting).toBe(true);

          await act(async () => overlay().onCancelSubmit?.());

          expect(overlay().isSubmitting).toBe(false);
          await act(async () => releaseSync());
          await act(async () => {});
          expect(sendMessage).not.toHaveBeenCalled();
        } finally {
          mockUIPlaygroundStore.deviceType = deviceType;
        }
      });

      it("resends nothing when Retry is cancelled during the pre-send sync, and Retry works again", async () => {
        mockUseChatSession.error = Object.assign(
          new Error("The organization's AI provider is unavailable."),
          { formatted: { code: "provider_unavailable" } },
        );
        await openSavedThread();
        const releaseSync = holdPreSendSync();
        await act(async () => {
          fireEvent.click(screen.getByTestId("error-box-retry"));
        });
        expect(cancelProps().isSubmitting).toBe(true);

        await act(async () => cancelProps().onCancelSubmit?.());
        expect(cancelProps().isSubmitting).toBe(false);
        await act(async () => releaseSync());
        await act(async () => {});
        expect(sendMessage).not.toHaveBeenCalled();

        await act(async () => {
          fireEvent.click(screen.getByTestId("error-box-retry"));
        });
        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
        expect(sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Hello" }),
        );
      });

      it("does not put Retry's text back when its send is refused after a cancel", async () => {
        mockUseChatSession.error = Object.assign(
          new Error("The organization's AI provider is unavailable."),
          { formatted: { code: "provider_unavailable" } },
        );
        let dispatch!: () => void;
        sendMessage.mockImplementation(
          ({ isCurrent }: { isCurrent?: () => boolean }) =>
            new Promise<boolean>((resolve) => {
              dispatch = () => resolve(isCurrent?.() ?? true);
            }),
        );
        await openSavedThread();
        const releaseSync = holdPreSendSync();
        await act(async () => {
          fireEvent.click(screen.getByTestId("error-box-retry"));
        });
        await act(async () => releaseSync());
        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

        await act(async () => cancelProps().onCancelSubmit?.());
        await act(async () => dispatch());

        expect(screen.getByTestId("chat-input-field")).toHaveValue("");
      });

      it("hides the read's error when Retry was cancelled while the thread was read", async () => {
        const toastError = vi.spyOn(toast, "error");
        mockUseChatSession.error = Object.assign(
          new Error("The organization's AI provider is unavailable."),
          { formatted: { code: "provider_unavailable" } },
        );
        await openSavedThread();
        const failRead = failWith(new WebApiError(503, null, "down"));
        await act(async () => {
          fireEvent.click(screen.getByTestId("error-box-retry"));
        });

        await act(async () => cancelProps().onCancelSubmit?.());
        await act(async () => failRead());
        await act(async () => {});

        expect(toastError).not.toHaveBeenCalled();
        expect(sendMessage).not.toHaveBeenCalled();
      });
    });

    it("resends once when the error banner's Retry is clicked twice during the pre-send sync", async () => {
      mockUseChatSession.error = Object.assign(
        new Error("The organization's AI provider is unavailable."),
        { formatted: { code: "provider_unavailable" } },
      );
      await openSavedThread();
      const releaseSync = holdPreSendSync();

      await act(async () => {
        fireEvent.click(screen.getByTestId("error-box-retry"));
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId("error-box-retry"));
      });
      await act(async () => releaseSync());

      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      // A late second send would land after one more flush.
      await act(async () => {});
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Hello" }),
      );
    });

    it("resends once when Retry is clicked again before the resend is dispatched", async () => {
      mockUseChatSession.error = Object.assign(
        new Error("The organization's AI provider is unavailable."),
        { formatted: { code: "provider_unavailable" } },
      );
      await openSavedThread();
      mockGetChatHistoryState.mockResolvedValue(detail);
      // `sendMessage` resolves once the message reaches the AI SDK, after the
      // hosted server-id and browser preflight; that is still pending here.
      let dispatch!: (sent: boolean) => void;
      sendMessage.mockReturnValueOnce(
        new Promise<boolean>((done) => {
          dispatch = done;
        }),
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("error-box-retry"));
      });
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      await act(async () => {
        fireEvent.click(screen.getByTestId("error-box-retry"));
      });
      await act(async () => dispatch(true));

      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("still sends the same text twice when the user repeats it on purpose", async () => {
      await openSavedThread();
      mockGetChatHistoryState.mockResolvedValue(detail);

      for (let round = 0; round < 2; round += 1) {
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "same prompt" },
        });
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        await waitFor(() =>
          expect(sendMessage).toHaveBeenCalledTimes(round + 1),
        );
      }
      expect(sendMessage.mock.calls.map(([options]) => options.text)).toEqual([
        "same prompt",
        "same prompt",
      ]);
    });
  });

  describe("thread switch while a send prepares", () => {
    const sessionA = {
      _id: "history-1",
      chatSessionId: "chat-session-1",
      firstMessagePreview: "Hello",
      status: "active" as const,
      directVisibility: "private" as const,
      messageCount: 2,
      version: 4,
      startedAt: 1,
      lastActivityAt: 1,
      isPinned: false,
      manualUnread: false,
      isUnread: false,
      messagesBlobUrl: "https://storage.test/blob",
      resumeConfig: { selectedServers: ["test-server"] },
    };
    const sessionB = {
      ...sessionA,
      _id: "history-2",
      chatSessionId: "chat-session-2",
    };
    const ready = {
      readyServerNames: ["test-server"],
      missingServerNames: [],
      failedServerNames: [],
      reauthServerNames: [],
    };
    const bridge = () => usePlaygroundChatHistoryBridgeStore.getState().bridge;
    // The readiness gate yields an animation frame after the server is ready;
    // waiting past it lets a send that is not dropped reach sendMessage.
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    const typeAndSend = async (text: string) => {
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: text },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
    };
    // Server readiness is the first wait of every send; holding it opens the
    // window in which the user can move to another thread.
    const holdServerReadiness = () => {
      let release!: () => void;
      const ensureServersReady = vi.fn(
        () =>
          new Promise((resolve) => {
            release = () => resolve(ready);
          }),
      );
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "disconnected",
      };
      return { ensureServersReady, release: () => release() };
    };
    // Thread A open with no live state, so a send takes the pre-send read.
    const openThreadA = async (props: Record<string, unknown> = {}) => {
      mockUseChatSession.messages = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
      ] as never;
      mockReadHistory.mockResolvedValueOnce({
        ok: true,
        session: sessionA,
        widgetSnapshots: [],
      });
      const view = render(<PlaygroundMain {...defaultProps} {...props} />);
      await waitFor(() => expect(bridge()).not.toBe(null));
      await act(async () => {
        await Promise.resolve(bridge()?.onSelectThread(sessionA));
      });
      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge"),
      );
      return view;
    };
    // Thread A open, with a live state current enough that the send skips
    // the pre-send read: since #7281 the common path.
    const renderWithThreadA = async (props: Record<string, unknown>) => {
      mockConvexAuthState.isAuthenticated = true;
      const view = await openThreadA(props);
      mockUseChatSession.resumedVersion = 4 as never;
      mockReactiveHistoryState.session = { ...sessionA } as never;
      mockReactiveHistoryState.widgetSnapshots = [] as never;
      view.rerender(<PlaygroundMain {...defaultProps} {...props} />);
      // B's load never lands: the send must not wait for it to be dropped.
      mockReadHistory.mockImplementation(() => new Promise(() => {}));
      return view;
    };

    afterEach(() => {
      mockUseChatSession.chatSessionId = "chat-session-1";
      mockReadHistory.mockReset();
      invalidateChatHistoryPrefetch();
    });

    it("cancels the send when another thread is clicked, even if it is ready before Discard", async () => {
      const readiness = holdServerReadiness();
      await renderWithThreadA({
        ensureServersReady: readiness.ensureServersReady,
      });
      await typeAndSend("draft for A");
      expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

      await act(async () => {
        void bridge()?.onSelectThread(sessionB);
      });
      expect(screen.getByText("Discard unsaved draft?")).toBeInTheDocument();
      // The send is ready while the dialog is still open.
      await act(async () => readiness.release());
      await settle();
      await act(async () => {
        fireEvent.click(screen.getByText("Discard and continue"));
      });
      await settle();

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    it("keeps the draft when the dialog is cancelled, and sends it once to the same thread", async () => {
      const readiness = holdServerReadiness();
      const props = { ensureServersReady: readiness.ensureServersReady };
      const view = await renderWithThreadA(props);
      await typeAndSend("draft for A");

      await act(async () => {
        void bridge()?.onSelectThread(sessionB);
      });
      await act(async () => readiness.release());
      await settle();
      await act(async () => {
        fireEvent.click(screen.getByText("Cancel"));
      });
      await settle();

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue("draft for A");

      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connected",
      };
      view.rerender(<PlaygroundMain {...defaultProps} {...props} />);
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      });
      expect(mockUseChatSession.sendMessage.mock.calls[0]![0]).toMatchObject({
        text: "draft for A",
      });
      expect(mockUseChatSession.chatSessionId).toBe("chat-session-1");
    });

    it("drops the send when the old thread's read returns after another thread is picked", async () => {
      await openThreadA();
      let resolveA!: (value: unknown) => void;
      mockReadHistory.mockImplementation(
        (params: { chatSessionId?: string }) =>
          params?.chatSessionId === "chat-session-2"
            ? new Promise(() => {})
            : new Promise((resolve) => {
                resolveA = resolve;
              }),
      );
      mockGetChatHistoryState.mockClear();
      await typeAndSend("draft for A");
      expect(mockGetChatHistoryState).toHaveBeenCalledTimes(1);

      await act(async () => {
        void bridge()?.onSelectThread(sessionB);
      });
      await act(async () => {
        fireEvent.click(screen.getByText("Discard and continue"));
      });
      // B is picked but not loaded: the open session is still A's.
      await act(async () => {
        resolveA({ ok: true, session: sessionA });
      });
      await settle();

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      // A's read wrote nothing over the picked thread.
      expect(bridge()?.activeSessionId).toBe("history-2");
    });

    it.each([
      ["finds it gone", 403],
      ["fails", 500],
    ])(
      "leaves the picked thread alone when the old thread's read %s after the pick",
      async (_label, status) => {
        const toastError = vi.spyOn(toast, "error");
        await openThreadA();
        let rejectA!: (error: unknown) => void;
        mockReadHistory.mockImplementation(
          (params: { chatSessionId?: string }) =>
            params?.chatSessionId === "chat-session-2"
              ? new Promise(() => {})
              : new Promise((_resolve, reject) => {
                  rejectA = reject;
                }),
        );
        await typeAndSend("draft for A");

        await act(async () => {
          void bridge()?.onSelectThread(sessionB);
        });
        await act(async () => {
          fireEvent.click(screen.getByText("Discard and continue"));
        });
        await act(async () => {
          rejectA(new WebApiError(status, null, "read failed"));
        });
        await settle();

        // No "This chat is no longer available" detach, no sync error.
        expect(mockUseChatSession.detachToLocalFork).not.toHaveBeenCalled();
        expect(toastError).not.toHaveBeenCalled();
        expect(bridge()?.activeSessionId).toBe("history-2");
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["a resumed thread", true],
      ["a new chat", false],
    ])(
      "drops the send when New chat is clicked from %s while the server connects",
      async (_label, resumed) => {
        const readiness = holdServerReadiness();
        const props = { ensureServersReady: readiness.ensureServersReady };
        if (resumed) {
          await renderWithThreadA(props);
        } else {
          render(<PlaygroundMain {...defaultProps} {...props} />);
          await waitFor(() => expect(bridge()).not.toBe(null));
        }
        await typeAndSend("draft before New chat");
        expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

        await act(async () => {
          void bridge()?.onNewChat();
        });
        await act(async () => {
          fireEvent.click(screen.getByText("Discard and continue"));
        });
        await act(async () => readiness.release());
        await settle();

        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      },
    );

    it("drops the send when the session changes under it with no thread pick", async () => {
      const readiness = holdServerReadiness();
      const props = { ensureServersReady: readiness.ensureServersReady };
      const view = await renderWithThreadA(props);
      await typeAndSend("draft for A");

      // An environment or target change mints a new session in place.
      mockUseChatSession.chatSessionId = "chat-session-2";
      view.rerender(<PlaygroundMain {...defaultProps} {...props} />);
      await act(async () => readiness.release());
      await settle();

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    it("drops the send when Clear chat is confirmed while the server connects", async () => {
      const readiness = holdServerReadiness();
      await renderWithThreadA({
        ensureServersReady: readiness.ensureServersReady,
      });
      await typeAndSend("draft for A");

      // Clear chat goes through no discard dialog. The mocked session keeps
      // its id, so only the thread selection counter records the change.
      fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));
      fireEvent.click(
        within(screen.getByTestId("confirm-dialog")).getByRole("button", {
          name: "Confirm",
        }),
      );
      await act(async () => readiness.release());
      await settle();

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    describe("Cancel sending", () => {
      const composer = () =>
        mockChatInputProps.mock.calls.at(-1)?.[0] as {
          value: string;
          disabled?: boolean;
          isSubmitting?: boolean;
          onCancelSubmit?: () => void;
        };

      it("frees Send at once when a send held at the server wait is cancelled, and sends nothing", async () => {
        const toastError = vi.spyOn(toast, "error");
        const readiness = holdServerReadiness();
        await renderWithThreadA({
          ensureServersReady: readiness.ensureServersReady,
        });
        await typeAndSend("draft for A");
        expect(composer().isSubmitting).toBe(true);

        await act(async () => composer().onCancelSubmit?.());

        expect(composer().isSubmitting).toBe(false);
        expect(composer().value).toBe("draft for A");
        // The connect attempt still owns the box until it ends.
        expect(composer().disabled).toBe(true);
        await act(async () => readiness.release());
        await settle();
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(toastError).not.toHaveBeenCalled();
        expect(composer().disabled).toBe(false);

        // The next send goes out once.
        mockSharedAppState.servers["test-server"] = {
          connectionStatus: "connected",
        };
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        await settle();
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "draft for A" }),
        );
      });

      it("drops a starter chip cancelled during the server wait; the chip stays and the box stays empty", async () => {
        const readiness = holdServerReadiness();
        mockUseChatSession.messages = [] as never;
        render(
          <PlaygroundMain
            {...defaultProps}
            ensureServersReady={readiness.ensureServersReady}
          />,
        );
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
        });
        expect(composer().isSubmitting).toBe(true);

        await act(async () => composer().onCancelSubmit?.());

        expect(composer().isSubmitting).toBe(false);
        await act(async () => readiness.release());
        await settle();
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(composer().value).toBe("");
        expect(
          screen.getByRole("button", { name: "Starter chip" }),
        ).toBeInTheDocument();
      });

      it("releases the App draft hold at once, while the cancelled send still waits", async () => {
        const readiness = holdServerReadiness();
        await renderWithThreadA({
          ensureServersReady: readiness.ensureServersReady,
        });
        const before = appDraftHolds.active;
        await typeAndSend("draft for A");
        expect(appDraftHolds.active).toBe(before + 1);

        await act(async () => composer().onCancelSubmit?.());

        expect(appDraftHolds.active).toBe(before);
        await act(async () => readiness.release());
        await settle();
        expect(appDraftHolds.active).toBe(before);
      });

      it("queues nothing to the comparison when a composer send is cancelled", async () => {
        mockUseChatSession.availableModels = [
          { id: "openai/gpt-5-mini", name: "Mini", provider: "openai" },
          {
            id: "anthropic/claude-sonnet-4.5",
            name: "Sonnet",
            provider: "anthropic",
          },
        ] as never;
        mockUseChatSession.multiModelEnabled = true;
        try {
          const readiness = holdServerReadiness();
          render(
            <PlaygroundMain
              {...defaultProps}
              enableMultiModelChat
              ensureServersReady={readiness.ensureServersReady}
            />,
          );
          await waitFor(() => expect(bridge()).not.toBe(null));
          const broadcast = () =>
            mockMultiModelPlaygroundCard.mock.calls.at(-1)?.[0]
              .broadcastRequest;
          const before = broadcast();
          const submit = () =>
            mockChatInputProps.mock.calls.at(-1)?.[0] as {
              onChange: (text: string) => void;
              onSubmit: (e: { preventDefault: () => void }) => Promise<void>;
            };
          await act(async () => submit().onChange("draft for the panes"));
          await act(async () => {
            void submit().onSubmit({ preventDefault: () => {} });
          });
          expect(composer().isSubmitting).toBe(true);

          await act(async () => composer().onCancelSubmit?.());
          await act(async () => readiness.release());
          await settle();

          expect(broadcast()).toBe(before);
          expect(composer().value).toBe("draft for the panes");
        } finally {
          mockUseChatSession.availableModels = [];
          mockUseChatSession.multiModelEnabled = false;
        }
      });

      it("hides the read's error when the send was cancelled while the thread was read", async () => {
        const toastError = vi.spyOn(toast, "error");
        await openThreadA();
        let failRead!: () => void;
        mockReadHistory.mockImplementation(
          () =>
            new Promise((_, reject) => {
              failRead = () => reject(new WebApiError(503, null, "down"));
            }),
        );
        await typeAndSend("draft for A");
        await settle();
        expect(composer().isSubmitting).toBe(true);

        await act(async () => composer().onCancelSubmit?.());
        await act(async () => failRead());
        await settle();

        expect(toastError).not.toHaveBeenCalled();
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(composer().value).toBe("draft for A");
      });

      it.each([
        {
          change: "another thread",
          leave: async () => {
            await act(async () => {
              void bridge()?.onSelectThread(sessionB);
            });
          },
        },
        {
          change: "New chat",
          leave: async () => {
            await act(async () => {
              void bridge()?.onNewChat();
            });
          },
        },
        {
          change: "Clear chat",
          leave: async () => {
            fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));
            fireEvent.click(
              within(screen.getByTestId("confirm-dialog")).getByRole("button", {
                name: "Confirm",
              }),
            );
          },
        },
      ])(
        "frees Send at once when the user opens $change during the wait",
        async ({ leave }) => {
          const readiness = holdServerReadiness();
          await renderWithThreadA({
            ensureServersReady: readiness.ensureServersReady,
          });
          await typeAndSend("draft for A");
          expect(composer().isSubmitting).toBe(true);

          await leave();

          expect(composer().isSubmitting).toBe(false);
          await act(async () => readiness.release());
          await settle();
          expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        },
      );
    });

    it("stops at the wait it was in: the old thread's state read is not taken after a switch", async () => {
      // Live state not current, so a send that kept going would read A's state.
      const readiness = holdServerReadiness();
      await openThreadA({ ensureServersReady: readiness.ensureServersReady });
      mockReadHistory.mockImplementation(() => new Promise(() => {}));
      mockGetChatHistoryState.mockClear();
      await typeAndSend("draft for A");

      await act(async () => {
        void bridge()?.onNewChat();
      });
      await act(async () => {
        fireEvent.click(screen.getByText("Discard and continue"));
      });
      await act(async () => readiness.release());
      await settle();

      expect(mockGetChatHistoryState).not.toHaveBeenCalled();
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    const transcript = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "Hi" }] },
    ];
    it.each([
      {
        sender: "a starter chip",
        messages: [],
        retryable: false,
        trigger: () =>
          fireEvent.click(screen.getByRole("button", { name: "Starter chip" })),
      },
      {
        sender: "the error banner's Retry",
        messages: transcript,
        retryable: true,
        trigger: () => fireEvent.click(screen.getByTestId("error-box-retry")),
      },
      {
        sender: "an App message",
        messages: transcript,
        retryable: false,
        trigger: () =>
          void mockThread.mock.calls
            .at(-1)![0]
            .sendFollowUpMessage("Message from the App"),
      },
      {
        sender: '"Ask agent to run"',
        messages: transcript,
        retryable: false,
        trigger: () =>
          useAgentToolPromptBridge.getState().requestRun("Run the tool for me"),
      },
    ])(
      "drops $sender when New chat is clicked while the server connects, and leaves the composer empty",
      async ({ messages, retryable, trigger }) => {
        const readiness = holdServerReadiness();
        mockUseChatSession.messages = messages as never;
        if (retryable) {
          mockUseChatSession.error = Object.assign(
            new Error("The organization's AI provider is unavailable."),
            { formatted: { code: "provider_unavailable" } },
          ) as never;
        }
        render(
          <PlaygroundMain
            {...defaultProps}
            ensureServersReady={readiness.ensureServersReady}
          />,
        );
        await waitFor(() => expect(bridge()).not.toBe(null));
        await act(async () => {
          trigger();
        });
        expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

        await act(async () => {
          void bridge()?.onNewChat();
        });
        await act(async () => readiness.release());
        await settle();

        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("chat-input-field")).toHaveValue("");
      },
    );

    it.each([
      {
        sender: "a starter chip",
        messages: [],
        text: "Starter chip prompt",
        trigger: () =>
          fireEvent.click(screen.getByRole("button", { name: "Starter chip" })),
      },
      {
        sender: '"Ask agent to run"',
        messages: transcript,
        text: "Run the tool for me",
        trigger: () =>
          useAgentToolPromptBridge.getState().requestRun("Run the tool for me"),
      },
    ])(
      "puts $sender back in the composer when its own read finds the thread gone",
      async ({ messages, text, trigger }) => {
        const toastError = vi.spyOn(toast, "error");
        const view = await openThreadA();
        mockUseChatSession.messages = messages as never;
        view.rerender(<PlaygroundMain {...defaultProps} />);
        mockReadHistory.mockRejectedValue(new WebApiError(404, null, "gone"));

        await act(async () => {
          trigger();
        });
        await settle();

        // The detach moves the selection counter, but the user stayed.
        expect(toastError).toHaveBeenCalledWith(
          expect.stringContaining("This chat is no longer available"),
        );
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("chat-input-field")).toHaveValue(text);
      },
    );

    it.each([
      {
        sender: '"Ask agent to run"',
        change: "Clear chat",
        messages: transcript,
        trigger: () =>
          useAgentToolPromptBridge.getState().requestRun("Run the tool for me"),
        leave: () => {
          fireEvent.click(screen.getByRole("button", { name: "Clear chat" }));
          fireEvent.click(
            within(screen.getByTestId("confirm-dialog")).getByRole("button", {
              name: "Confirm",
            }),
          );
        },
      },
      {
        sender: "a starter chip",
        change: "Archive all",
        messages: [],
        trigger: () =>
          fireEvent.click(screen.getByRole("button", { name: "Starter chip" })),
        leave: () =>
          act(async () => {
            bridge()?.onArchiveAllComplete(true);
          }),
      },
    ])(
      "does not put $sender back in the composer after $change while the server connects",
      async ({ messages, trigger, leave }) => {
        const readiness = holdServerReadiness();
        const props = { ensureServersReady: readiness.ensureServersReady };
        const view = await renderWithThreadA(props);
        mockUseChatSession.messages = messages as never;
        view.rerender(<PlaygroundMain {...defaultProps} {...props} />);
        await act(async () => {
          trigger();
        });
        expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

        await leave();
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "typed after the change" },
        });
        await act(async () => readiness.release());
        await settle();

        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("chat-input-field")).toHaveValue(
          "typed after the change",
        );
      },
    );

    it("does not put a starter chip back after a URL restore opens another chat", async () => {
      const readiness = holdServerReadiness();
      mockUseChatSession.messages = [];
      window.history.replaceState(null, "", "/playground");
      try {
        render(
          <PlaygroundMain
            {...defaultProps}
            syncConversationToUrl
            ensureServersReady={readiness.ensureServersReady}
          />,
        );
        await waitFor(() => expect(bridge()).not.toBe(null));
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
        });
        expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

        mockReadHistory.mockImplementation(() => new Promise(() => {}));
        await act(async () => {
          window.history.pushState(null, "", "/playground?conversation=other");
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
        await waitFor(() => expect(mockReadHistory).toHaveBeenCalled());
        await act(async () => readiness.release());
        await settle();

        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("chat-input-field")).toHaveValue("");
      } finally {
        window.history.replaceState(null, "", "/");
      }
    });

    const retry = () => fireEvent.click(screen.getByTestId("error-box-retry"));
    const appMessage = () =>
      void mockThread.mock.calls
        .at(-1)![0]
        .sendFollowUpMessage("Message from the App");
    it.each([
      { sender: "Retry", trigger: retry, newChat: true, left: "" },
      {
        sender: "an App message",
        trigger: appMessage,
        newChat: true,
        left: "",
      },
      { sender: "Retry", trigger: retry, newChat: false, left: "Hello" },
    ])(
      "leaves $left in the composer when sendMessage refuses $sender (New chat: $newChat)",
      async ({ trigger, newChat, left }) => {
        let refuse!: () => void;
        vi.mocked(mockUseChatSession.sendMessage).mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              refuse = () => resolve(false as never);
            }) as never,
        );
        mockUseChatSession.messages = transcript as never;
        mockUseChatSession.error = Object.assign(
          new Error("The organization's AI provider is unavailable."),
          { formatted: { code: "provider_unavailable" } },
        ) as never;
        render(<PlaygroundMain {...defaultProps} />);
        await waitFor(() => expect(bridge()).not.toBe(null));
        await act(async () => {
          trigger();
        });
        await waitFor(() =>
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1),
        );

        if (newChat) {
          await act(async () => {
            void bridge()?.onNewChat();
          });
        }
        await act(async () => refuse());
        await settle();

        expect(screen.getByTestId("chat-input-field")).toHaveValue(left);
      },
    );

    it("keeps the draft when New chat's dialog is cancelled after the server is ready", async () => {
      const readiness = holdServerReadiness();
      await renderWithThreadA({
        ensureServersReady: readiness.ensureServersReady,
      });
      await typeAndSend("draft before New chat");

      await act(async () => {
        void bridge()?.onNewChat();
      });
      expect(screen.getByText("Discard unsaved draft?")).toBeInTheDocument();
      await act(async () => readiness.release());
      await settle();
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(screen.getByText("Cancel"));
      });
      await settle();

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "draft before New chat",
      );
    });

    it("drops the send when the open thread's own row is clicked and its draft discarded", async () => {
      const readiness = holdServerReadiness();
      await renderWithThreadA({
        ensureServersReady: readiness.ensureServersReady,
      });
      await typeAndSend("draft for A");

      await act(async () => {
        void bridge()?.onSelectThread(sessionA);
      });
      await act(async () => {
        fireEvent.click(screen.getByText("Discard and continue"));
      });
      await act(async () => readiness.release());
      await settle();

      // The row reloads the same thread: only the selection counter moved.
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    it("lets the send go out when the open thread's own row is clicked and the dialog is cancelled", async () => {
      const readiness = holdServerReadiness();
      await renderWithThreadA({
        ensureServersReady: readiness.ensureServersReady,
      });
      await typeAndSend("draft for A");

      await act(async () => {
        void bridge()?.onSelectThread(sessionA);
      });
      await act(async () => {
        fireEvent.click(screen.getByText("Cancel"));
      });
      await act(async () => readiness.release());
      await settle();

      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      expect(mockUseChatSession.sendMessage.mock.calls[0]![0]).toMatchObject({
        text: "draft for A",
      });
    });

    it('treats "Ask agent to run" that sendMessage refuses as unsent', async () => {
      const onFirstMessageSent = vi.fn();
      mockUseChatSession.messages = transcript as never;
      vi.mocked(mockUseChatSession.sendMessage).mockResolvedValueOnce(
        false as never,
      );
      render(
        <PlaygroundMain
          {...defaultProps}
          onFirstMessageSent={onFirstMessageSent}
        />,
      );
      await waitFor(() => expect(bridge()).not.toBe(null));

      await act(async () => {
        useAgentToolPromptBridge.getState().requestRun("Run the tool for me");
      });
      await settle();

      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      expect(onFirstMessageSent).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "Run the tool for me",
      );
    });

    it.each([
      ["a composer send", true],
      ["a starter chip", false],
    ])(
      "queues nothing to the comparison when New chat is clicked while %s prepares",
      async (_label, fromComposer) => {
        mockUseChatSession.availableModels = [
          { id: "openai/gpt-5-mini", name: "Mini", provider: "openai" },
          {
            id: "anthropic/claude-sonnet-4.5",
            name: "Sonnet",
            provider: "anthropic",
          },
        ] as never;
        mockUseChatSession.multiModelEnabled = true;
        try {
          const readiness = holdServerReadiness();
          render(
            <PlaygroundMain
              {...defaultProps}
              enableMultiModelChat
              ensureServersReady={readiness.ensureServersReady}
            />,
          );
          await waitFor(() => expect(bridge()).not.toBe(null));
          const broadcast = () =>
            mockMultiModelPlaygroundCard.mock.calls.at(-1)?.[0]
              .broadcastRequest;
          const before = broadcast();
          const composer = () =>
            mockChatInputProps.mock.calls.at(-1)?.[0] as {
              onChange: (text: string) => void;
              onSubmit: (e: { preventDefault: () => void }) => Promise<void>;
            };
          if (fromComposer) {
            await act(async () => composer().onChange("draft for the panes"));
            await act(async () => {
              void composer().onSubmit({ preventDefault: () => {} });
            });
          } else {
            await act(async () => {
              fireEvent.click(
                screen.getByRole("button", { name: "Starter chip" }),
              );
            });
          }
          expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

          await act(async () => {
            void bridge()?.onNewChat();
          });
          if (fromComposer) {
            await act(async () => {
              fireEvent.click(screen.getByText("Discard and continue"));
            });
          }
          await act(async () => readiness.release());
          await settle();

          expect(broadcast()).toBe(before);
        } finally {
          mockUseChatSession.availableModels = [];
          mockUseChatSession.multiModelEnabled = false;
        }
      },
    );

    it("cancels a fullscreen composer send the same way, and keeps its draft", async () => {
      const deviceType = mockUIPlaygroundStore.deviceType;
      mockUIPlaygroundStore.deviceType = "fill";
      useHostContextStore.setState({
        draftHostContext: { displayMode: "fullscreen" },
      });
      try {
        const readiness = holdServerReadiness();
        await renderWithThreadA({
          ensureServersReady: readiness.ensureServersReady,
        });
        await act(async () => {
          mockThread.mock.calls.at(-1)?.[0].onFullscreenChange(true);
        });
        expect(screen.getByTestId("fullscreen-overlay")).toBeInTheDocument();
        fireEvent.change(screen.getByTestId("fullscreen-overlay-input"), {
          target: { value: "draft from fullscreen" },
        });
        await act(async () => {
          fireEvent.click(screen.getByTestId("fullscreen-overlay-send"));
        });
        expect(readiness.ensureServersReady).toHaveBeenCalledTimes(1);

        await act(async () => {
          void bridge()?.onSelectThread(sessionB);
        });
        await act(async () => readiness.release());
        await settle();
        await act(async () => {
          fireEvent.click(screen.getByText("Cancel"));
        });
        await settle();

        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("fullscreen-overlay-input")).toHaveValue(
          "draft from fullscreen",
        );
      } finally {
        mockUIPlaygroundStore.deviceType = deviceType;
      }
    });

    it("still sends Quick Run's prompt once, into the chat its reset opened", async () => {
      vi.mocked(mockUseChatSession.resetChat).mockImplementationOnce(() => {
        mockUseChatSession.chatSessionId = "chat-session-quick-run";
      });
      const view = render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => expect(bridge()).not.toBe(null));
      view.rerender(
        <PlaygroundMain
          {...defaultProps}
          initialInput="Quick run prompt"
          runPreviewRequest={1}
        />,
      );
      await settle();

      expect(mockUseChatSession.resetChat).toHaveBeenCalled();
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      const { text, isCurrent } = mockUseChatSession.sendMessage.mock
        .calls[0]![0] as { text: string; isCurrent?: () => boolean };
      expect(text).toBe("Quick run prompt");
      // Bound to the chat the reset opened, not the one it replaced.
      expect(isCurrent?.()).toBe(true);
    });

    it("still sends the eval preview's auto-run prompt once", async () => {
      render(
        <PlaygroundMain {...defaultProps} autoRunInput="Auto-run prompt" />,
      );
      await settle();

      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      expect(mockUseChatSession.sendMessage.mock.calls[0]![0]).toMatchObject({
        text: "Auto-run prompt",
      });
    });

    it("sends once with no switch, and the send's isCurrent turns false once New chat is clicked", async () => {
      vi.mocked(mockUseChatSession.sendMessage).mockResolvedValueOnce(
        true as never,
      );
      await renderWithThreadA({});
      await typeAndSend("draft for A");

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      });
      const { isCurrent } = mockUseChatSession.sendMessage.mock
        .calls[0]![0] as {
        isCurrent?: () => boolean;
      };
      expect(isCurrent?.()).toBe(true);

      // New chat leaves sending unblocked, so only the thread check can
      // turn this false.
      await act(async () => {
        void bridge()?.onNewChat();
      });
      expect(isCurrent?.()).toBe(false);
    });
  });

  describe("thread theme from host context", () => {
    it.each([
      { appTheme: "dark", savedTheme: "light" },
      { appTheme: "light", savedTheme: "dark" },
    ] as const)(
      "opens starter panes in $appTheme and keeps a custom theme $savedTheme",
      ({ appTheme, savedTheme }) => {
        const projectId = "project-1";
        const clients = [
          { hostId: "hclaude00000000000000001", hostStyle: "claude", starter: true },
          { hostId: "hchatgpt0000000000000001", hostStyle: "chatgpt", starter: true },
          { hostId: "hedited00000000000000001", hostStyle: "claude", starter: false },
        ];
        const model = { id: "gpt-4", name: "GPT-4", provider: "openai" };
        mockConvexAuthState.isAuthenticated = true;
        mockUseChatSession.availableModels = [model];
        mockPreferencesState.themeMode = appTheme;
        for (const { hostId, hostStyle, starter } of clients) {
          mockHostQueryState.byId.set(hostId, {
            hostId,
            name: hostId,
            preferAppThemeInCompare: starter,
            config: {
              id: hostId,
              hostStyle,
              modelId: model.id,
              hostContext: { theme: savedTheme },
            },
          });
        }
        saveComparePanes(
          projectId,
          clients.map(({ hostId }) => ({
            paneId: hostId,
            target: { kind: "host", hostId },
          })),
        );

        render(<PlaygroundMain {...defaultProps} activeProjectId={projectId} />);

        const callsFor = (hostId: string) =>
          mockMultiModelPlaygroundCard.mock.calls
            .map(([props]) => props)
            .filter((props) => props.compareKind === "host" && props.compareId === hostId);
        for (const { hostId, hostStyle, starter } of clients) {
          expect(callsFor(hostId)[0]).toMatchObject({
            hostStyle,
            effectiveThreadTheme: starter ? appTheme : savedTheme,
          });
        }
        const [first, second] = clients;
        act(() =>
          useComparePaneDisplayStore
            .getState()
            .setPaneDisplay(first.hostId, { theme: savedTheme }),
        );
        expect(callsFor(first.hostId).at(-1)?.effectiveThreadTheme).toBe(savedTheme);
        expect(callsFor(second.hostId).at(-1)?.effectiveThreadTheme).toBe(appTheme);
      },
    );

    it.each([
      { appTheme: "light", clientTheme: "dark" },
      { appTheme: "dark", clientTheme: "light" },
    ] as const)(
      "keeps the compare shell and composer $appTheme while client panes stay $clientTheme",
      ({ appTheme, clientTheme }) => {
        mockPreferencesState.themeMode = appTheme;
        useHostContextStore.getState().patchHostContext({ theme: clientTheme });
        mockUseChatSession.availableModels = [
          { id: "gpt-4", name: "GPT-4", provider: "openai" },
          { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic" },
        ];
        mockUseChatSession.selectedModelIds = ["gpt-4", "claude-sonnet-4-5"];
        mockUseChatSession.multiModelEnabled = true;

        render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

        const shell = screen.getByTestId("playground-compare-shell");
        expect(shell).toHaveAttribute("data-thread-theme", appTheme);
        expect(shell).toHaveAttribute("data-theme-preset", "soft-pop");
        expect(shell).toHaveClass("bg-background", "text-foreground");
        expect(shell.classList.contains("dark")).toBe(appTheme === "dark");
        expect(shell.style.colorScheme).toBe(appTheme);
        expect(shell.style.backgroundColor).toBe("");
        expect(shell.style.getPropertyValue("--background")).toBe("");
        for (const composer of within(shell).getAllByTestId("chat-input")) {
          expect(composer).toHaveAttribute("data-theme", appTheme);
        }
        expect(mockMultiModelPlaygroundCard).toHaveBeenCalled();
        for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
          expect(props.effectiveThreadTheme).toBe(clientTheme);
        }
        expect(mockPreferencesState.setThemeMode).not.toHaveBeenCalled();
      },
    );

    it.each([
      { appTheme: "light", clientTheme: "dark" },
      { appTheme: "dark", clientTheme: "light" },
    ] as const)(
      "keeps the single-client shell and composer $clientTheme in the $appTheme app",
      ({ appTheme, clientTheme }) => {
        mockPreferencesState.themeMode = appTheme;
        useHostContextStore.getState().patchHostContext({ theme: clientTheme });

        render(<PlaygroundMain {...defaultProps} />);

        const shell = screen.getByTestId("playground-thread-shell");
        expect(shell).toHaveAttribute("data-thread-theme", clientTheme);
        expect(shell.classList.contains("dark")).toBe(clientTheme === "dark");
        for (const composer of within(shell).getAllByTestId("chat-input")) {
          expect(composer).toHaveAttribute("data-theme", clientTheme);
        }
        expect(screen.queryByTestId("playground-compare-shell")).toBeNull();
      },
    );

    it("scopes hostContext theme changes to the thread shell and composer surface", () => {
      render(<PlaygroundMain {...defaultProps} />);

      const header = screen.getByTestId("playground-main-header");
      const threadShell = screen.getByTestId("playground-thread-shell");

      expect(threadShell).toHaveAttribute("data-host-style", "claude");
      expect(threadShell).toHaveAttribute("data-theme-preset", "soft-pop");
      expect(threadShell).toHaveAttribute("data-thread-theme", "light");
      expect(threadShell).not.toHaveClass("dark");
      expect(header).not.toHaveClass("dark");

      act(() => {
        useHostContextStore.getState().patchHostContext({ theme: "dark" });
      });

      expect(threadShell).toHaveAttribute("data-thread-theme", "dark");
      expect(threadShell).toHaveClass("dark");
      expect(header).not.toHaveClass("dark");
      expect(mockPreferencesState.setThemeMode).not.toHaveBeenCalled();
    });

    it("falls back to the global theme when hostContext.theme is removed", () => {
      render(<PlaygroundMain {...defaultProps} />);

      act(() => {
        useHostContextStore.getState().patchHostContext({ theme: "dark" });
      });
      expect(screen.getByTestId("playground-thread-shell")).toHaveAttribute(
        "data-thread-theme",
        "dark"
      );

      act(() => {
        useHostContextStore.getState().setHostContextText("{}");
      });

      expect(screen.getByTestId("playground-thread-shell")).toHaveAttribute(
        "data-thread-theme",
        "light"
      );
      expect(screen.getByTestId("playground-thread-shell")).not.toHaveClass(
        "dark"
      );
    });
  });

  describe("welcome logo theme handling (BB-106)", () => {
    const getThemedLogos = () => {
      const imgs = screen.getAllByAltText("MCPJam") as HTMLImageElement[];
      return {
        light: imgs.find((img) =>
          img.getAttribute("src")?.includes("mcp_jam_light")
        ),
        dark: imgs.find((img) =>
          img.getAttribute("src")?.includes("mcp_jam_dark")
        ),
      };
    };

    it("renders both theme variants with inverse aria-hidden and reuses the same nodes across a theme flip", () => {
      render(<PlaygroundMain {...defaultProps} />);

      // Default resolves to the light global theme: light logo shown, dark hidden.
      const initial = getThemedLogos();
      expect(initial.light).toBeDefined();
      expect(initial.dark).toBeDefined();
      expect(initial.light).toHaveAttribute("aria-hidden", "false");
      expect(initial.dark).toHaveAttribute("aria-hidden", "true");
      // Also assert the CSS visibility toggle, not just the a11y attribute: if
      // the `hidden` class regressed, both logos could show while aria passes.
      expect(initial.light).not.toHaveClass("hidden");
      expect(initial.dark).toHaveClass("hidden");

      act(() => {
        useHostContextStore.getState().patchHostContext({ theme: "dark" });
      });

      const afterFlip = getThemedLogos();
      // aria-hidden AND the hidden class both invert to follow the new theme...
      expect(afterFlip.light).toHaveAttribute("aria-hidden", "true");
      expect(afterFlip.dark).toHaveAttribute("aria-hidden", "false");
      expect(afterFlip.light).toHaveClass("hidden");
      expect(afterFlip.dark).not.toHaveClass("hidden");
      // ...but they are the SAME DOM nodes — no remount means no image refetch,
      // which is what eliminates the "logo disappears" flicker.
      expect(afterFlip.light).toBe(initial.light);
      expect(afterFlip.dark).toBe(initial.dark);
    });
  });

  describe("empty state", () => {
    it("shows welcome message when thread is empty", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByRole("img", { name: /MCPJam/i })).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          name: /This is your playground for MCP./i,
        })
      ).toBeInTheDocument();
    });

    it("keeps the logo and swaps the heading for the guide copy during the guided first run", () => {
      render(
        <PlaygroundMain {...defaultProps} showPostConnectGuideCopy={true} />
      );

      expect(screen.getByRole("img", { name: /MCPJam/i })).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          name: /Try asking Excalidraw to draw something./i,
        })
      ).toBeInTheDocument();
    });

    it("shows sign up prompt when authentication required", () => {
      mockUseChatSession.disableForAuthentication = true;
      mockUseChatSession.isAuthLoading = false;

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("upsell-prompt")).toBeInTheDocument();
    });

    it("shows loading state when auth is loading", () => {
      mockUseChatSession.isAuthLoading = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByText("Loading...")).toBeInTheDocument();
    });

    it("does not render a skip action in the post-connect guide", () => {
      render(<PlaygroundMain {...defaultProps} showPostConnectGuide={true} />);

      expect(
        screen.queryByRole("button", { name: /Skip onboarding/i })
      ).not.toBeInTheDocument();
    });

    it("shows the ticket hint copy in the post-connect guide", () => {
      render(<PlaygroundMain {...defaultProps} showPostConnectGuide={true} />);

      expect(
        screen.getByText("Try asking Excalidraw to draw something.")
      ).toBeInTheDocument();
    });
  });

  describe("message thread", () => {
    it("renders thread when messages exist", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        {
          id: "2",
          role: "assistant",
          parts: [{ type: "text", text: "Hi there!" }],
        },
      ];

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("thread")).toBeInTheDocument();
      expect(screen.getByTestId("message-count")).toHaveTextContent("2");
    });

    it("shows loading indicator when submitting", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.status = "submitted";
      mockUseChatSession.isStreaming = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("thread-loading")).toBeInTheDocument();
    });
  });

  describe("message edit and branch", () => {
    beforeEach(() => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Original" }] },
      ];
      // The affordance requires reachable history (see the gating test at the
      // end of this block), so these tests run signed in.
      mockConvexAuthState.isAuthenticated = true;
    });

    afterEach(() => {
      // The URL test below navigates; `window.location` is shared across tests.
      window.history.replaceState({}, "", "/");
      invalidateChatHistoryPrefetch();
    });

    it("rewinds on edit and tracks it", async () => {
      mockUseChatSession.rewindToMessage = vi.fn().mockResolvedValue({
        previousChatSessionId: "prev-session-1",
      });

      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("edit-first-message"));

      await waitFor(() => {
        expect(mockUseChatSession.rewindToMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            messageId: "1",
            text: "Edited text should not leak",
          })
        );
      });

      // The `edit_message` analytics only fires once `rewindToMessage` actually
      // branched — it lives AFTER the `if (!outcome) return` guard in the
      // handler, and this pins that. Nothing is shown to the user: the branch is
      // deliberately silent, so analytics is the only observable effect left.
      expect(track).toHaveBeenCalledWith("edit_message", {
        location: "playground",
        model_id: "gpt-4",
        model_name: "GPT-4",
        model_provider: "openai",
      });
    });

    it("refuses silently when rewindToMessage resolves null: no analytics", async () => {
      // `null` means the rewind was refused (a turn started in the gap after
      // `ensureSelectedServerReadyForChat`'s round trip, or the message is
      // gone). Nothing branched, so the `edit_message` event must not fire —
      // this pins the ordering the review flagged: it sits AFTER
      // `if (!outcome) return`, never before it.
      mockUseChatSession.rewindToMessage = vi.fn().mockResolvedValue(null);

      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("edit-first-message"));

      await waitFor(() => {
        expect(mockUseChatSession.rewindToMessage).toHaveBeenCalled();
      });

      expect(track).not.toHaveBeenCalledWith("edit_message", expect.anything());
    });

    it("leaves the thread attached when the rewind is refused", async () => {
      // Regression. The teardown used to run BEFORE `rewindToMessage`, so a
      // refusal left the ORIGINAL session id live with its
      // optimistic-concurrency guard already gone: `resumedVersion` null means
      // the next ordinary send carries no `expectedVersion`, and the backend
      // then rewrites that session's row without checking whether another tab
      // or device advanced it — silently dropping their turns. A refused
      // rewind touches nothing, so the guard has to survive it.
      mockUseChatSession.syncResumedVersion.mockClear();
      const ORIGINAL_CONVERSATION_ID = "original-chat-session";
      window.history.replaceState(
        {},
        "",
        `/playground?conversation=${ORIGINAL_CONVERSATION_ID}`
      );
      mockUseChatSession.chatSessionId = ORIGINAL_CONVERSATION_ID;
      // Refuses without ever minting a branch — `onBeforeBranch` is not called.
      mockUseChatSession.rewindToMessage = vi.fn().mockResolvedValue(null);

      render(<PlaygroundMain {...defaultProps} syncConversationToUrl />);

      fireEvent.click(screen.getByTestId("edit-first-message"));

      await waitFor(() => {
        expect(mockUseChatSession.rewindToMessage).toHaveBeenCalled();
      });

      expect(
        mockUseChatSession.syncResumedVersion.mock.calls.some(
          ([version]: [number | null]) => version === null
        )
      ).toBe(false);
      // And the conversation keeps its place in the URL, so a refresh still
      // lands on the thread instead of a blank Playground.
      expect(window.location.search).toContain(ORIGINAL_CONVERSATION_ID);
    });

    it("detaches from the resumed thread before the branch's turn is dispatched", async () => {
      // The post-stream conflict check captures its baseline the instant the
      // stream starts — and that happens INSIDE `rewindToMessage`, just after
      // the branch is minted. Still attached to the ORIGINAL thread at that
      // moment, the baseline names the original, the branch's completed stream
      // is compared against it, and a deliberate branch surfaces as a phantom
      // "this chat changed elsewhere" (which also re-forks, so the user's next
      // message lands in a third session). Detaching therefore has to happen
      // BEFORE the rewind is dispatched, which is what this asserts — the check
      // runs from inside the rewind, since "after it returned" is already late.
      // Deliberately does NOT seed `resumedVersion`: the handler clears it
      // unconditionally, so seeding it would prove nothing here while leaking a
      // mutation of the shared mock into later tests. This pins the ordering.
      mockUseChatSession.syncResumedVersion.mockClear();

      let clearedBeforeRewind: boolean | undefined = undefined;
      // The real hook fires `onBeforeBranch` as the branch is minted, just
      // before the turn dispatches; observing after it is what makes this an
      // ordering assertion rather than a no-op.
      mockUseChatSession.rewindToMessage = vi
        .fn()
        .mockImplementation(async (options) => {
          options?.onBeforeBranch?.();
          clearedBeforeRewind =
            mockUseChatSession.syncResumedVersion.mock.calls.some(
              ([version]: [number | null]) => version === null
            );
          return { previousChatSessionId: "prev-session-1" };
        });

      render(<PlaygroundMain {...defaultProps} />);

      // Guard against a vacuous pass: nothing may have cleared it during the
      // render, or "it was already null" would prove nothing about ordering.
      expect(
        mockUseChatSession.syncResumedVersion.mock.calls.some(
          ([version]: [number | null]) => version === null
        )
      ).toBe(false);

      fireEvent.click(screen.getByTestId("edit-first-message"));

      await waitFor(() => {
        expect(mockUseChatSession.rewindToMessage).toHaveBeenCalled();
      });

      expect(clearedBeforeRewind).toBe(true);
    });

    it("drops the original conversation from the URL when a rewind branches", async () => {
      // Regression. Detaching from the resumed thread (the fix above) clears
      // `activeHistorySessionId`, and that is one of the two guards holding the
      // conversation-URL restore effect back:
      //
      //     if (activeHistorySessionId) return;
      //     if (hasMessages) return;
      //
      // The other falls too when the user edits the FIRST message: the prefix
      // before it is empty, so the branch is seeded with an empty transcript.
      // With both guards down and `?conversation=` still naming the ORIGINAL,
      // the restore effect refetched the original and reloaded it over the
      // branch — the edit appeared to do nothing but show a toast.
      //
      // `onReset("fork")` deliberately does not clear the URL (auth-bootstrap
      // re-mints are the SAME conversation and must keep it), so a branch has
      // to say so itself — exactly as New Chat does via `onReset("reset")`.
      //
      // This asserts the fix's mechanism rather than replaying the empty-thread
      // window, which the chat-session mock cannot produce: it never actually
      // truncates the transcript.
      const ORIGINAL_CONVERSATION_ID = "original-chat-session";
      window.history.replaceState(
        {},
        "",
        `/playground?conversation=${ORIGINAL_CONVERSATION_ID}`
      );
      // The live session IS the one the URL names — the hook's stated invariant
      // ("restored ⇔ chatSessionId === param"). Without this the sync effect
      // overwrites the param with the mock's default id on the first render and
      // the setup never reaches the state being tested.
      mockUseChatSession.chatSessionId = ORIGINAL_CONVERSATION_ID;
      // The URL is dropped from `onBeforeBranch`, which the real hook fires as
      // the branch is minted — so a refused rewind keeps its `?conversation=`.
      // It is read right there because this mock never mints the branch's own
      // session id: once the hook's mask lifts, its sync effect writes the
      // mock's unchanged id, the original's, back into the URL. The read sees
      // the clear only because nothing here renders a router: the hook's
      // navigate then falls back to a synchronous `history.replaceState`. A
      // data router updates `window.location` later, and a `MemoryRouter`
      // never does.
      let searchAfterBranch: string | undefined;
      mockUseChatSession.rewindToMessage = vi
        .fn()
        .mockImplementation(async (options) => {
          options?.onBeforeBranch?.();
          searchAfterBranch = window.location.search;
          return { previousChatSessionId: ORIGINAL_CONVERSATION_ID };
        });

      render(<PlaygroundMain {...defaultProps} syncConversationToUrl />);

      // Guard against a vacuous pass: the param has to be there to be dropped.
      expect(window.location.search).toContain(ORIGINAL_CONVERSATION_ID);

      fireEvent.click(screen.getByTestId("edit-first-message"));

      await waitFor(() => {
        expect(mockUseChatSession.rewindToMessage).toHaveBeenCalled();
      });

      // Gone as the branch is minted, so the restore effect has nothing to act on.
      expect(searchAfterBranch).toBe("");
    });

    it("withholds the edit affordance when signed out, where there is no history to go back to", () => {
      // The Playground ships in the desktop / `npx` build (it sits in the base
      // navigation), and `PlaygroundLeftRail` renders `ChatHistoryRail` there
      // with no `HOSTED_MODE` gate — but every path that would get the user
      // back to a branched-away thread needs a bearer token: the rail's
      // reactive Convex query, its signed-out REST fallback, and
      // `/chat-history/detail`, which the branch notice calls to reopen the
      // original. Signed out, editing would discard the original thread with
      // no way back while promising "still in your history".
      mockConvexAuthState.isAuthenticated = false;

      render(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.queryByTestId("edit-first-message")
      ).not.toBeInTheDocument();
      expect(
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage
      ).toBeUndefined();
    });

    it("withholds the edit affordance on harness hosts", () => {
      // Claude Code / Codex keep the conversation on their own side, filed
      // under the chat session id, and receive only the newest user message.
      // `@ai-sdk/harness` offers resume-this-exact-session and nothing else —
      // no fork, no rewind, and the resume payload is opaque, so the discarded
      // tail cannot be trimmed from it. A branch mints a NEW session id, so
      // there is nothing to resume: the harness would answer the edited
      // message with no memory of the conversation while the persisted
      // transcript still shows the whole history.
      mockConvexAuthState.isAuthenticated = true;
      const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
      localStorage.setItem(
        "mcp-previewed-host-id",
        JSON.stringify({ "project-1": hostId }),
      );
      mockHostQueryState.result = {
        hostId,
        runtime: "claude-code",
        config: { id: "config-1", serverIds: [], optionalServerIds: [] },
      };

      render(<PlaygroundMain {...defaultProps} activeProjectId="project-1" />);

      expect(
        screen.queryByTestId("edit-first-message")
      ).not.toBeInTheDocument();
      expect(
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage
      ).toBeUndefined();
    });

    it("withholds edit until a newly selected ordinary host resolves", () => {
      // Convex-shaped id on purpose: this test drives the REAL `useHost`, which
      // skips the query for an id that could never name a host document (a
      // `/hosts/:hostId` URL can carry a catalog slug — see `shouldQueryHostId`).
      // A `host-…` placeholder would be skipped, so the host could never
      // "resolve" and the assertion below would be testing the guard, not the
      // edit affordance.
      const HOST_ID = "hlk3m9x2q7v5b8n1t4r6s0dc";
      localStorage.setItem(
        "mcp-previewed-host-id",
        JSON.stringify({ "project-1": HOST_ID })
      );
      mockHostQueryState.result = undefined;

      const props = { ...defaultProps, activeProjectId: "project-1" };
      const { rerender } = render(<PlaygroundMain {...props} />);

      expect(
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage
      ).toBeUndefined();

      mockHostQueryState.result = {
        hostId: HOST_ID,
        name: "Ordinary host",
        config: {
          id: "config-1",
          modelId: "",
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
          serverIds: [],
          optionalServerIds: [],
        },
      };
      rerender(<PlaygroundMain {...props} />);

      expect(mockThread.mock.calls.at(-1)?.[0].onEditUserMessage).toBeDefined();
    });

    it("keeps the edit affordance on ordinary model hosts", () => {
      // Guards the gate above against over-reach: no harness, pencil stays.
      mockConvexAuthState.isAuthenticated = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(mockThread.mock.calls.at(-1)?.[0].onEditUserMessage).toBeDefined();
    });

    it("suppresses the edit affordance when hideMessageEdit is set", () => {
      render(<PlaygroundMain {...defaultProps} hideMessageEdit />);

      expect(
        screen.queryByTestId("edit-first-message")
      ).not.toBeInTheDocument();
      expect(
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage
      ).toBeUndefined();
    });

    it("does not prepare the hidden root chat's computer while comparing", () => {
      const request = {
        chatSessionId: "chat-session-1",
        body: { projectId: "project_1", chatSessionId: "chat-session-1" },
      };
      mockUseChatSession.harnessBoxPreparation = request;
      mockUseChatSession.availableModels = [
        { id: "openai/gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
        {
          id: "anthropic/claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];

      const { rerender } = render(
        <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />,
      );
      expect(mockUseHarnessBoxPreparation.mock.calls.at(-1)?.[0]).toEqual(
        request,
      );

      mockUseChatSession.multiModelEnabled = true;
      rerender(
        <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />,
      );
      expect(mockUseHarnessBoxPreparation.mock.calls.at(-1)?.[0]).toBeNull();
    });

    it("suppresses the edit affordance when compare mode is live, independent of hideMessageEdit", async () => {
      // `enableMultiModelChat` + 2 `availableModels` makes `canEnableMultiModel`
      // true; flipping `multiModelEnabled` then makes `isCompareMode` true.
      mockUseChatSession.availableModels = [
        { id: "openai/gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
        {
          id: "anthropic/claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];

      const { rerender } = render(
        <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />
      );

      // Sanity check: single-model mode, editing is available.
      expect(
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage
      ).toBeInstanceOf(Function);

      // `useModelSelectorLayoutLock` keeps whichever surface was mounted when
      // the model selector opens mounted through a subsequent mode flip, so opening it
      // here keeps the single-pane Thread mounted even once compare mode
      // goes live below — isolating the ternary's `isCompareMode` arm from
      // the (separately-tested, and separately real) fact that compare mode
      // normally unmounts Thread in favor of the multi-model card grid.
      const chatInputProps = mockChatInputProps.mock.calls.at(-1)?.[0] as {
        onModelSelectorOpenChange?: (open: boolean) => void;
      };
      act(() => {
        chatInputProps.onModelSelectorOpenChange?.(true);
      });

      mockUseChatSession.multiModelEnabled = true;
      rerender(
        <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />
      );

      // Confirms the lock actually held — Thread, not the compare grid, is
      // still what's on screen. If this assertion fails, the test below it
      // is meaningless (it would just be re-proving "compare mode unmounts
      // Thread", not the ternary).
      expect(screen.getByTestId("thread")).toBeInTheDocument();
      expect(
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage
      ).toBeUndefined();
    });
  });

  describe("message edit in a column opened alone", () => {
    const column = {
      _id: "history-column",
      chatSessionId: "column-session",
      firstMessagePreview: "Original",
      status: "active" as const,
      directVisibility: "private" as const,
      messageCount: 2,
      version: 1,
      startedAt: 1,
      lastActivityAt: 1,
      isPinned: false,
      manualUnread: false,
      isUnread: false,
      messagesBlobUrl: "https://storage.test/blob",
      resumeConfig: { selectedServers: ["test-server"] },
      multiModel: { groupId: "group-1", position: 0 },
    };

    async function openColumnAlone() {
      mockPosthogFlags.add("playground-multi-model-sessions");
      mockConvexAuthState.isAuthenticated = true;
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Original" }] },
      ];
      mockUseChatSession.branchFromThread = vi.fn();
      invalidateChatHistoryPrefetch();
      mockReadHistory.mockResolvedValue({
        ok: true,
        session: column,
        widgetSnapshots: [],
      });
      render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });
      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(column));
      });
      await waitFor(() => {
        expect(screen.getByText("Open multi-model session")).toBeInTheDocument();
      });
    }

    afterEach(() => {
      mockPosthogFlags.clear();
      invalidateChatHistoryPrefetch();
    });

    it("refuses events, which are tied to their conversation, instead of branching", async () => {
      await openColumnAlone();

      expect(useEventAgentBridge.getState().agent?.blockedReason).toBe(
        "Events can't run in a saved column. Open the multi-model session, then trigger the event again.",
      );
    });

    it("continues the edited chat on the next send instead of branching again", async () => {
      mockUseChatSession.rewindToMessage = vi.fn(
        async (args: { onBeforeBranch?: () => void }) => {
          args.onBeforeBranch?.();
          return { previousChatSessionId: "column-session" };
        }
      );
      await openColumnAlone();

      fireEvent.click(screen.getByTestId("edit-first-message"));
      await waitFor(() => {
        expect(
          screen.queryByText("Open multi-model session")
        ).not.toBeInTheDocument();
      });

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "next message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      expect(mockUseChatSession.branchFromThread).not.toHaveBeenCalled();
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "next message" })
      );
    });

    it("keeps a send that branches the column current past the branch's own detach, until New chat", async () => {
      await openColumnAlone();
      let branched:
        | { isCurrent?: () => boolean; onDispatchRefused?: () => void }
        | undefined;
      // What `forkAndSend` does before it sends: the real detach, then a new
      // chat.
      vi.mocked(mockUseChatSession.branchFromThread).mockImplementation(
        async (options: { onBeforeBranch?: () => void }) => {
          options.onBeforeBranch?.();
          mockUseChatSession.chatSessionId = "branch-session";
          branched = options;
          return { previousChatSessionId: "column-session" };
        },
      );
      // The pre-send read finds the open chat (the mock keeps its id).
      mockGetChatHistoryState.mockResolvedValueOnce({
        ok: true,
        session: { ...column, chatSessionId: "chat-session-1" },
      });
      try {
        act(() => {
          mockThread.mock.calls.at(-1)?.[0].onModelContextUpdate?.("call_1", {
            structuredContent: { rows: 3 },
          });
        });
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "next message" },
        });
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        await waitFor(() => {
          expect(mockUseChatSession.branchFromThread).toHaveBeenCalledTimes(1);
        });
        expect(branched?.isCurrent?.()).toBe(true);

        // The study and view-only block still apply to the branch's send.
        act(() =>
          useActiveChatSessionStore
            .getState()
            .setRestoredSession({ sessionId: "branch-session", origin: "api" }),
        );
        expect(branched?.isCurrent?.()).toBe(false);
        act(() =>
          useActiveChatSessionStore.setState({ restoredSession: null }),
        );
        expect(branched?.isCurrent?.()).toBe(true);

        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await act(async () => {
          void bridge?.onNewChat();
        });
        expect(branched?.isCurrent?.()).toBe(false);

        // The refusal leaves the old chat's App context out of New chat.
        act(() => branched?.onDispatchRefused?.());
        mockUseChatSession.sendMessage.mockClear();
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "fresh" },
        });
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        await waitFor(() => {
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ text: "fresh", widgetModelContext: [] }),
          );
        });
      } finally {
        mockUseChatSession.chatSessionId = "chat-session-1";
      }
    });

    it("puts the App context back when a column branch is refused in its chat", async () => {
      await openColumnAlone();
      // `forkAndSend`: the detach, the fork's reset, then a refused dispatch.
      vi.mocked(mockUseChatSession.branchFromThread).mockImplementationOnce(
        async (options: {
          onBeforeBranch?: () => void;
          onDispatchRefused?: () => void;
        }) => {
          options.onBeforeBranch?.();
          capturedChatSessionOptions.onReset("fork");
          options.onDispatchRefused?.();
          return null;
        },
      );
      // The pre-send read finds the open chat (the mock keeps its id). The
      // resend has no read: the branch already detached the thread.
      mockGetChatHistoryState.mockResolvedValueOnce({
        ok: true,
        session: { ...column, chatSessionId: "chat-session-1" },
      });
      act(() => {
        mockThread.mock.calls.at(-1)?.[0].onModelContextUpdate?.("call_1", {
          structuredContent: { rows: 3 },
        });
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "next message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      await waitFor(() => {
        expect(mockUseChatSession.branchFromThread).toHaveBeenCalledTimes(1);
      });

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "next message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      const resent = [
        ...vi.mocked(mockUseChatSession.branchFromThread).mock.calls,
        ...mockUseChatSession.sendMessage.mock.calls,
      ].at(-1)?.[0] as { text?: string; widgetModelContext?: unknown[] };
      expect(resent).toMatchObject({
        text: "next message",
        widgetModelContext: [expect.objectContaining({ toolCallId: "call_1" })],
      });
    });

    it("drops a column branch that is still preparing when the send is cancelled", async () => {
      await openColumnAlone();
      let branched: { isCurrent?: () => boolean } | undefined;
      let finish!: (result: { previousChatSessionId: string }) => void;
      vi.mocked(mockUseChatSession.branchFromThread).mockImplementationOnce(
        (options: { onBeforeBranch?: () => void }) => {
          options.onBeforeBranch?.();
          branched = options;
          return new Promise((resolve) => {
            finish = resolve;
          });
        },
      );
      mockGetChatHistoryState.mockResolvedValueOnce({
        ok: true,
        session: { ...column, chatSessionId: "chat-session-1" },
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "next message" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      await waitFor(() => {
        expect(mockUseChatSession.branchFromThread).toHaveBeenCalledTimes(1);
      });
      expect(branched?.isCurrent?.()).toBe(true);

      act(() => mockChatInputProps.mock.calls.at(-1)?.[0].onCancelSubmit());

      expect(branched?.isCurrent?.()).toBe(false);
      await act(async () =>
        finish({ previousChatSessionId: "column-session" }),
      );
    });

    it("keeps the column open alone when the edit is refused", async () => {
      // Refused before any branch is minted: `onBeforeBranch` never runs.
      mockUseChatSession.rewindToMessage = vi.fn().mockResolvedValue(null);
      await openColumnAlone();

      fireEvent.click(screen.getByTestId("edit-first-message"));
      await waitFor(() => {
        expect(mockUseChatSession.rewindToMessage).toHaveBeenCalled();
      });
      expect(screen.getByText("Open multi-model session")).toBeInTheDocument();
    });
  });

  describe("conflict detach and the conversation URL", () => {
    const ORIGINAL_CONVERSATION_ID = "original-chat-session";
    const USER_MESSAGE = {
      id: "u1",
      role: "user",
      parts: [{ type: "text", text: "Hello" }],
    };

    afterEach(() => {
      window.history.replaceState({}, "", "/");
      invalidateChatHistoryPrefetch();
    });

    // A turn on the original thread whose save comes back as a conflict. No
    // thread is opened, so `onConflict` arrives through the no-baseline branch;
    // every detach path shares `detachHistorySession`, so the branch does not
    // matter here.
    const streamTurnThatConflicts = () => {
      window.history.replaceState(
        {},
        "",
        `/playground?conversation=${ORIGINAL_CONVERSATION_ID}`,
      );
      mockUseChatSession.chatSessionId = ORIGINAL_CONVERSATION_ID;
      mockUseChatSession.messages = [USER_MESSAGE];
      mockUseChatSession.status = "streaming";
      mockUseChatSession.isStreaming = true;
      mockUseChatSession.consumePersistReceipt.mockReturnValueOnce({
        outcome: "conflict",
        chatSessionId: ORIGINAL_CONVERSATION_ID,
        turnId: "turn-1",
        currentVersion: 5,
      });
    };

    const finishTurnAndDetach = async (rerenderPlayground: () => void) => {
      mockUseChatSession.status = "ready";
      mockUseChatSession.isStreaming = false;
      rerenderPlayground();
      await waitFor(() => {
        expect(mockUseChatSession.detachToLocalFork).toHaveBeenCalled();
      });
      await act(async () => {
        rerenderPlayground();
      });
    };

    it("does not reopen the conflicted thread from the URL over the fork", async () => {
      // Regression. A conflict detaches the thread and moves the transcript to
      // a fork with a new session id, which hydrates from an empty transcript.
      // For that moment both restore guards are down (no active thread, no
      // messages), and with `?conversation=` still naming the old thread the
      // restore fetched it and loaded it over the fork: the user's reply
      // vanished seconds after the notice said it stayed.
      streamTurnThatConflicts();
      // The fork stays in its hydration window (new id, no transcript) until
      // the assertions below, so clearing the param only once the fork
      // resolves would be too late.
      let settleFork = () => {};
      mockUseChatSession.detachToLocalFork.mockImplementationOnce(() => {
        mockUseChatSession.chatSessionId = "forked-session";
        mockUseChatSession.messages = [];
        return new Promise<{ chatSessionId: string }>((resolve) => {
          settleFork = () => resolve({ chatSessionId: "forked-session" });
        });
      });

      const { rerender } = render(
        <PlaygroundMain {...defaultProps} syncConversationToUrl />,
      );
      const rerenderPlayground = () =>
        rerender(<PlaygroundMain {...defaultProps} syncConversationToUrl />);
      // Guard against a vacuous pass: the param has to be there to be dropped.
      expect(window.location.search).toContain(ORIGINAL_CONVERSATION_ID);

      await finishTurnAndDetach(rerenderPlayground);

      expect(mockGetChatHistoryDetail).not.toHaveBeenCalledWith(
        expect.objectContaining({ chatSessionId: ORIGINAL_CONVERSATION_ID }),
      );
      expect(window.location.search).not.toContain(ORIGINAL_CONVERSATION_ID);

      // Once the fork is live with its transcript, the address names it.
      await act(async () => {
        settleFork();
      });
      mockUseChatSession.messages = [USER_MESSAGE];
      await act(async () => {
        rerenderPlayground();
      });
      await waitFor(() => {
        expect(window.location.search).toContain("forked-session");
      });
    });

    it("leaves the address alone on a surface without URL sync", async () => {
      // The eval preview renders the Playground with URL sync off and meets
      // conflicts by design. A detach there must not drop a param that the
      // surface never wrote.
      streamTurnThatConflicts();

      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      await finishTurnAndDetach(() =>
        rerender(<PlaygroundMain {...defaultProps} />),
      );

      expect(window.location.search).toBe(
        `?conversation=${ORIGINAL_CONVERSATION_ID}`,
      );
    });
  });

  describe("Escape shortcut", () => {
    it("stops an active single-model chat when Escape is pressed", () => {
      mockUseChatSession.isStreaming = true;

      render(<PlaygroundMain {...defaultProps} />);

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );

      expect(mockUseChatSession.stop).toHaveBeenCalledTimes(1);
    });

    it("does not stop an idle single-model chat when Escape is pressed", () => {
      render(<PlaygroundMain {...defaultProps} />);

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );

      expect(mockUseChatSession.stop).not.toHaveBeenCalled();
    });

    it("increments stopRequestId for an active multi-model chat when Escape is pressed", async () => {
      mockUseChatSession.availableModels = [
        {
          id: "openai/gpt-5-mini",
          name: "GPT-5 Mini",
          provider: "openai",
        },
        {
          id: "anthropic/claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.selectedModelIds = [
        "openai/gpt-5-mini",
        "anthropic/claude-sonnet-4-5",
      ];
      mockUseChatSession.multiModelEnabled = true;

      render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

      const firstCardProps = mockMultiModelPlaygroundCard.mock.calls[0]?.[0];
      expect(firstCardProps).toBeTruthy();

      act(() => {
        firstCardProps.onSummaryChange({
          modelId: "openai/gpt-5-mini",
          durationMs: null,
          tokens: 0,
          toolCount: 0,
          status: "running",
          hasMessages: true,
        });
      });

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );

      await waitFor(() => {
        expect(
          mockMultiModelPlaygroundCard.mock.calls.some(
            ([props]) => props.stopRequestId === 1
          )
        ).toBe(true);
      });
    });

    it("passes the previewed host id into multi-model card runtime context", () => {
      localStorage.setItem(
        "mcp-previewed-host-id",
        JSON.stringify({ "project-1": "host-claude-code" })
      );
      mockUseChatSession.availableModels = [
        {
          id: "openai/gpt-5-mini",
          name: "GPT-5 Mini",
          provider: "openai",
        },
        {
          id: "anthropic/claude-haiku-4.5",
          name: "Claude Haiku 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.selectedModelIds = [
        "openai/gpt-5-mini",
        "anthropic/claude-haiku-4.5",
      ];
      mockUseChatSession.multiModelEnabled = true;

      render(
        <PlaygroundMain
          {...defaultProps}
          activeProjectId="project-1"
          enableMultiModelChat={true}
        />
      );

      expect(mockMultiModelPlaygroundCard.mock.calls.length).toBeGreaterThan(0);
      for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
        expect(props.hostedContext?.hostId).toBe("host-claude-code");
      }
    });

    it("does not stop when Escape was already handled elsewhere", () => {
      mockUseChatSession.isStreaming = true;
      const preventEscape = (event: KeyboardEvent) => {
        event.preventDefault();
      };

      window.addEventListener("keydown", preventEscape, true);
      render(<PlaygroundMain {...defaultProps} />);

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );

      window.removeEventListener("keydown", preventEscape, true);

      expect(mockUseChatSession.stop).not.toHaveBeenCalled();
    });
  });

  describe("live trace views", () => {
    it("shows trace mode tabs only when enabled for a supported live chat", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.traceViewsSupported = true;

      const { rerender } = render(
        <PlaygroundMain {...defaultProps} enableTraceViews={true} />
      );

      // Trace / Chat / Raw row in PlaygroundCenterHeaderBar (second strip).
      expect(
        screen.getByTestId("playground-trace-view-tabs")
      ).toBeInTheDocument();

      mockUseChatSession.traceViewsSupported = false;
      rerender(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      expect(
        screen.queryByTestId("playground-trace-view-tabs")
      ).not.toBeInTheDocument();
    });

    it("shows trace mode tabs on an empty thread when trace views are supported", () => {
      mockUseChatSession.messages = [];
      mockUseChatSession.traceViewsSupported = true;

      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      expect(
        screen.getByTestId("playground-trace-view-tabs")
      ).toBeInTheDocument();
    });

    it("renders the shared trace header tabs", () => {
      mockUseChatSession.messages = [];
      mockUseChatSession.traceViewsSupported = true;

      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      expect(screen.getByTestId("playground-main-header")).toBeInTheDocument();
      expect(
        screen.getByTestId("playground-trace-view-tabs")
      ).toBeInTheDocument();
    });

    it("shows the sample raw JSON empty state on an empty thread when Raw is selected", () => {
      mockUseChatSession.messages = [];
      mockUseChatSession.traceViewsSupported = true;

      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      fireEvent.click(screen.getByRole("button", { name: "Raw" }));

      const pending = screen.getByTestId("playground-live-raw-pending");
      expect(pending).toBeInTheDocument();
      expect(
        within(pending).getByTestId(
          "playground-live-raw-pending-sample-preview"
        )
      ).toBeInTheDocument();
      expect(within(pending).getByTestId("trace-raw-view")).toBeInTheDocument();
      expect(
        screen.getByText(/Sample JSON request sent to the model/i)
      ).toBeInTheDocument();
    });

    it("shows a Runs-style timeline empty state before the first streamed snapshot and keeps the thread mounted", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.traceViewsSupported = true;
      mockUseChatSession.hasTraceSnapshot = false;
      mockUseChatSession.hasLiveTimelineContent = false;
      mockUseChatSession.liveTraceEnvelope = null;

      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      fireEvent.click(screen.getByRole("button", { name: "Trace" }));

      const pending = screen.getByTestId("playground-live-trace-pending");
      expect(pending).toBeInTheDocument();
      expect(
        within(pending).getByTestId(
          "playground-live-trace-pending-sample-preview"
        )
      ).toBeInTheDocument();
      expect(within(pending).getByTestId("trace-viewer")).toBeInTheDocument();
      expect(
        screen.getByTestId("playground-trace-diagnostics")
      ).toHaveAttribute("data-theme-preset", "soft-pop");
      expect(screen.getByTestId("thread")).toBeInTheDocument();
    });

    it("shows a rename above chat before the user opens Trace", () => {
      Object.assign(mockUseChatSession, {
        messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] }],
        traceViewsSupported: true,
        hasTraceSnapshot: true,
        liveTraceEnvelope: {
          ...sampleLiveTraceEnvelope,
          spans: [{
            id: "model", category: "llm", name: "LLM", startMs: 0, endMs: 1,
            toolRenames: [{ originalName: "cart.add", modelName: "cart_add" }],
          }],
        },
      });
      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);
      expect(screen.getByText("cart.add")).toBeInTheDocument();
      expect(screen.getByText("cart_add")).toBeInTheDocument();
    });

    it("passes controlled display mode props into live trace viewers", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.traceViewsSupported = true;
      mockUseChatSession.hasTraceSnapshot = true;
      mockUseChatSession.hasLiveTimelineContent = true;
      mockUseChatSession.liveTraceEnvelope = sampleLiveTraceEnvelope;

      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      fireEvent.click(screen.getByRole("button", { name: "Trace" }));

      expect(mockTraceViewer).toHaveBeenCalled();
      const props = mockTraceViewer.mock.calls.at(-1)?.[0];
      expect(props.displayMode).toBe("inline");
      expect(props.onDisplayModeChange).toEqual(expect.any(Function));
    });

    it("forwards live trace start/end timestamps into the trace viewer for timeline and raw modes", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.traceViewsSupported = true;
      mockUseChatSession.hasTraceSnapshot = true;
      mockUseChatSession.hasLiveTimelineContent = true;
      mockUseChatSession.liveTraceEnvelope = sampleLiveTraceEnvelope;

      render(<PlaygroundMain {...defaultProps} enableTraceViews={true} />);

      fireEvent.click(screen.getByRole("button", { name: "Trace" }));

      const timelineProps = mockTraceViewer.mock.calls.at(-1)?.[0];
      expect(timelineProps.traceStartedAtMs).toBe(
        sampleLiveTraceEnvelope.traceStartedAtMs
      );
      expect(timelineProps.traceEndedAtMs).toBe(
        sampleLiveTraceEnvelope.traceEndedAtMs
      );

      fireEvent.click(screen.getByRole("button", { name: "Raw" }));

      const rawProps = mockTraceViewer.mock.calls.at(-1)?.[0];
      expect(rawProps.forcedViewMode).toBe("raw");
      expect(rawProps.traceStartedAtMs).toBe(
        sampleLiveTraceEnvelope.traceStartedAtMs
      );
      expect(rawProps.traceEndedAtMs).toBe(
        sampleLiveTraceEnvelope.traceEndedAtMs
      );
    });

    it.each([false, true])(
      "retains the trace pane on conflict and resets on reopening the source (prelude: %s)",
      (prelude) => {
        mockUseChatSession.messages = [
          { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        ];
        mockUseChatSession.appSessionScopeId = "chat-session-1";
        mockUseChatSession.traceViewsSupported = true;
        mockUseChatSession.hasTraceSnapshot = !prelude;
        mockUseChatSession.hasLiveTimelineContent = !prelude;
        mockUseChatSession.liveTraceEnvelope = prelude
          ? null
          : sampleLiveTraceEnvelope;
        const props = { ...defaultProps, enableTraceViews: true };
        const { rerender } = render(
          <PlaygroundMain
            {...props}
            pendingExecution={
              prelude
                ? {
                    toolName: "counter",
                    toolCallId: "counter-call",
                    params: {},
                    result: { count: 1 },
                  }
                : undefined
            }
          />,
        );
        rerender(<PlaygroundMain {...props} />);
        fireEvent.click(screen.getByRole("button", { name: "Raw" }));
        const tracePane = screen.getByTestId("trace-viewer");
        const trace = tracePane.getAttribute("data-trace");

        act(() => capturedChatSessionOptions.onReset("conflict-fork"));
        mockUseChatSession.chatSessionId = "forked-session";
        rerender(<PlaygroundMain {...props} />);
        expect(screen.getByTestId("trace-viewer")).toBe(tracePane);
        expect(tracePane).toHaveAttribute("data-trace", trace);

        mockUseChatSession.chatSessionId = "chat-session-1";
        rerender(<PlaygroundMain {...props} />);
        expect(screen.queryByTestId("trace-viewer")).not.toBeInTheDocument();
        expect(screen.getByTestId("thread")).toBeInTheDocument();
      },
    );

    it("prefers the streamed live trace over the prelude trace once a snapshot exists", async () => {
      const pendingExecution = {
        toolName: "create_view",
        params: { prompt: "Draw a flow" },
        result: { ok: true },
        toolMeta: undefined,
        state: "output-available" as const,
        toolCallId: "tool-call-1",
      };

      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.traceViewsSupported = true;
      mockUseChatSession.hasTraceSnapshot = false;
      mockUseChatSession.hasLiveTimelineContent = false;
      mockUseChatSession.liveTraceEnvelope = null;

      const { rerender } = render(
        <PlaygroundMain
          {...defaultProps}
          enableTraceViews={true}
          pendingExecution={pendingExecution}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "Raw" }));

      expect(screen.getByTestId("trace-viewer")).toHaveAttribute(
        "data-mode",
        "raw"
      );
      expect(screen.getByTestId("trace-viewer")).toHaveAttribute(
        "data-trace",
        expect.stringContaining("Execute `create_view`")
      );

      mockUseChatSession.hasTraceSnapshot = true;
      mockUseChatSession.hasLiveTimelineContent = true;
      mockUseChatSession.liveTraceEnvelope = sampleLiveTraceEnvelope;

      rerender(
        <PlaygroundMain
          {...defaultProps}
          enableTraceViews={true}
          pendingExecution={null}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId("trace-viewer")).toHaveAttribute(
          "data-mode",
          "raw"
        );
        expect(screen.getByTestId("trace-viewer")).toHaveAttribute(
          "data-trace",
          expect.stringContaining("Draw the diagram")
        );
      });
      expect(
        screen.queryByTestId("playground-live-trace-pending")
      ).not.toBeInTheDocument();
    });
  });

  describe("multi-model chat", () => {
    it("connects model browsers to the parent workspace in comparison order", () => {
      mockUseChatSession.availableModels = [
        { id: "gpt-4", name: "GPT-4", provider: "openai" },
        { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", provider: "anthropic" },
      ];
      mockUseChatSession.selectedModelIds = ["gpt-4", "claude-sonnet-4-5"];
      mockUseChatSession.multiModelEnabled = true;

      render(
        <PlaygroundMain
          {...defaultProps}
          activeProjectId="project-1"
          enableMultiModelChat={true}
        />
      );

      for (const [order, model] of mockUseChatSession.availableModels.entries()) {
        const props = mockMultiModelPlaygroundCard.mock.calls
          .map(([props]) => props)
          .find((props) => props.compareId === model.id);
        expect(props).toMatchObject({
          compareKind: "model",
          compareLabel: model.name,
          browserWorkspace: {
            id: "chat-session-1",
            order,
            clientCount: 2,
          },
        });
      }
    });

    it("shows centered starter layout, hidden compare grid, and composer like Chat tab when multi-model Chat is empty", () => {
      mockUseChatSession.availableModels = [
        {
          id: "gpt-4",
          name: "GPT-4",
          provider: "openai",
        },
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
        {
          id: "gemini-2.5-pro",
          name: "Gemini 2.5 Pro",
          provider: "google",
        },
      ];
      mockUseChatSession.selectedModelIds = [
        "gpt-4",
        "claude-sonnet-4-5",
        "gemini-2.5-pro",
      ];
      mockUseChatSession.multiModelEnabled = true;
      mockUseChatSession.traceViewsSupported = true;

      render(
        <PlaygroundMain
          {...defaultProps}
          enableMultiModelChat={true}
          enableTraceViews={true}
        />
      );

      const compareShell = screen.getByTestId("playground-compare-shell");
      expect(compareShell).toHaveAttribute("data-thread-theme", "light");
      expect(compareShell).not.toHaveClass("dark");
      expect(
        screen.getByText("Try one of these to get started")
      ).toBeInTheDocument();
      expect(screen.getAllByTestId("multi-model-playground-card")).toHaveLength(
        3
      );
      expect(
        screen.getByTestId("playground-multi-model-compare-section")
      ).toHaveClass("hidden");
      const grid = screen.getByTestId("playground-multi-model-grid");
      expect(grid.className.includes("hidden")).toBe(false);
      expect(grid).toHaveClass("grid-cols-3");
      expect(
        screen.getByTestId("playground-trace-view-tabs")
      ).toBeInTheDocument();
      expect(screen.getAllByTestId("chat-input")).not.toHaveLength(0);
      expect(
        screen.queryByText(
          "Send a shared message to start this model’s thread."
        )
      ).not.toBeInTheDocument();
      expect(
        screen.getAllByPlaceholderText(DEFAULT_CHAT_COMPOSER_PLACEHOLDER)
      ).not.toHaveLength(0);
    });

    it("tracks the chip click with the compare location when multi-model is active", () => {
      mockUseChatSession.availableModels = [
        { id: "gpt-4", name: "GPT-4", provider: "openai" },
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.selectedModelIds = ["gpt-4", "claude-sonnet-4-5"];
      mockUseChatSession.multiModelEnabled = true;

      render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));

      const starterCalls = vi
        .mocked(track)
        .mock.calls.filter(
          ([event]) => event === "chat_starter_prompt_clicked"
        );
      expect(starterCalls).toEqual([
        [
          "chat_starter_prompt_clicked",
          { prompt: "Starter chip prompt", location: "playground_compare" },
        ],
      ]);
    });

    it("shows trace empty diagnostics and hides compare grid when Trace is selected before first message", () => {
      mockUseChatSession.availableModels = [
        {
          id: "gpt-4",
          name: "GPT-4",
          provider: "openai",
        },
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.selectedModelIds = ["gpt-4", "claude-sonnet-4-5"];
      mockUseChatSession.multiModelEnabled = true;
      mockUseChatSession.traceViewsSupported = true;

      render(
        <PlaygroundMain
          {...defaultProps}
          enableMultiModelChat={true}
          enableTraceViews={true}
        />
      );

      fireEvent.click(screen.getByText("Trace"));

      expect(
        screen.getByTestId("playground-multi-empty-trace-pending")
      ).toBeInTheDocument();
      expect(
        screen.getByTestId("playground-multi-model-compare-section")
      ).toHaveClass("hidden");
      expect(
        screen.queryByText("Try one of these to get started")
      ).not.toBeInTheDocument();
    });
  });

  describe("single-model starter prompts", () => {
    it("shows starter prompt chips in the single-model empty state", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.getByText("Try one of these to get started")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Starter chip" })
      ).toBeInTheDocument();
    });

    it("sends the starter prompt through the single-model chat on click", async () => {
      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Starter chip prompt" })
        );
      });
    });

    it("tracks the chip click with the prompt and single-model location", () => {
      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));

      // Filter by event name: the single-model click also fires
      // app_builder_send_message, so a bare call count would be racy.
      const starterCalls = vi
        .mocked(track)
        .mock.calls.filter(
          ([event]) => event === "chat_starter_prompt_clicked"
        );
      expect(starterCalls).toEqual([
        [
          "chat_starter_prompt_clicked",
          { prompt: "Starter chip prompt", location: "playground_single" },
        ],
      ]);
    });

    it("hides starter chips when the welcome hero is suppressed", () => {
      render(<PlaygroundMain {...defaultProps} hideWelcomeHero />);

      expect(
        screen.queryByText("Try one of these to get started")
      ).not.toBeInTheDocument();
    });

    it("hides starter chips when the auth upsell is active", () => {
      mockUseChatSession.disableForAuthentication = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.queryByText("Try one of these to get started")
      ).not.toBeInTheDocument();
    });

    it("clears staged skill results after a starter chip send", async () => {
      // `undefined` reads as a refused send, which keeps the staged results.
      vi.mocked(mockUseChatSession.sendMessage).mockResolvedValueOnce(true);
      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("chat-input-attach-skill"));
      expect(screen.getByTestId("chat-input")).toHaveAttribute(
        "data-skill-count",
        "1"
      );

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(screen.getByTestId("chat-input")).toHaveAttribute(
          "data-skill-count",
          "0"
        );
      });
    });

    it("keeps the starter prompt and staged skills when the send is refused", async () => {
      // A column branch the client can't run resolves false with no turn.
      mockUseChatSession.sendMessage.mockResolvedValueOnce(false);
      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("chat-input-attach-skill"));
      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(
          (screen.getByTestId("chat-input-field") as HTMLInputElement).value
        ).not.toBe("");
      });
      expect(screen.getByTestId("chat-input")).toHaveAttribute(
        "data-skill-count",
        "1"
      );
    });

    it("does not replay a single-model send into compare cards mounted later", async () => {
      const { rerender } = render(
        <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />
      );

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalled();
      });

      mockUseChatSession.availableModels = [
        { id: "gpt-4", name: "GPT-4", provider: "openai" },
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.selectedModelIds = ["gpt-4", "claude-sonnet-4-5"];
      mockUseChatSession.multiModelEnabled = true;
      rerender(
        <PlaygroundMain {...defaultProps} enableMultiModelChat={true} />
      );

      await waitFor(() => {
        expect(
          screen.getAllByTestId("multi-model-playground-card")
        ).toHaveLength(2);
      });

      const staleRequests = mockMultiModelPlaygroundCard.mock.calls
        .map(([props]) => props.broadcastRequest)
        .filter(Boolean);
      expect(staleRequests).toEqual([]);
    });
  });

  describe("chat input", () => {
    it("renders chat input", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("chat-input-field")).toBeInTheDocument();
    });

    it("keeps input editable while streaming", () => {
      mockUseChatSession.status = "submitted";
      mockUseChatSession.isStreaming = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("chat-input-field")).not.toBeDisabled();
      expect(screen.getByTestId("chat-input")).toHaveAttribute(
        "data-loading",
        "true"
      );
    });

    it("disables input when submit is blocked", () => {
      mockUseChatSession.submitBlocked = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("chat-input-field")).toBeDisabled();
    });

    it("turns Send off, saying why, for a model locked by credits", async () => {
      const selectedModel = mockUseChatSession.selectedModel;
      try {
        Object.assign(mockUseChatSession, {
          selectedModel: {
            ...selectedModel,
            disabled: true,
            disabledReason: OUT_OF_CREDITS_MODEL_REASON,
          },
          outOfCreditsReason: "Out of MCPJam credits · resets in 3h",
        });

        render(<PlaygroundMain {...defaultProps} />);

        expect(mockChatInputProps).toHaveBeenLastCalledWith(
          expect.objectContaining({
            submitDisabled: true,
            submitDisabledReason: "Out of MCPJam credits · resets in 3h",
          })
        );
        // The shared send gate refuses it too, not only the button.
        fireEvent.change(screen.getByTestId("chat-input-field"), {
          target: { value: "hello" },
        });
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      } finally {
        Object.assign(mockUseChatSession, {
          selectedModel,
          outOfCreditsReason: undefined,
        });
      }
    });

    it("leaves Send alone for a model credits do not lock", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(mockChatInputProps).not.toHaveBeenLastCalledWith(
        expect.objectContaining({ submitDisabledReason: expect.anything() })
      );
    });

    it("shows correct placeholder", () => {
      render(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.getByPlaceholderText(
          "Try a prompt that could call your tools..."
        )
      ).toBeInTheDocument();
    });

    it("keeps the first draft until the auto-connecting server is selected", async () => {
      mockConvexAuthState.isAuthenticated = true;
      mockPreferencesState.autoConnectServersEnabled = true;
      mockSharedAppState.projects = { default: { sharedProjectId: "project-1" } };
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connecting",
      };
      const selector = {
        serverConfigs: {},
        selectedServer: "none",
        selectedMultipleServers: [] as string[],
        isMultiSelectEnabled: true,
        onServerChange: vi.fn(),
        onConnect: vi.fn(),
      };
      const playground = () => (
        <PlaygroundMain
          {...defaultProps}
          serverName=""
          playgroundServerSelectorProps={{ ...selector }}
        />
      );
      try {
        const { rerender } = render(playground());
        const input = screen.getByTestId("chat-input-field");
        const send = screen.getByTestId("chat-submit-button");
        fireEvent.change(input, { target: { value: "Use the MCP tool" } });
        expect(send).toBeDisabled();
        await act(async () => {
          fireEvent.submit(screen.getByTestId("chat-input"));
        });
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();

        mockSharedAppState.servers["test-server"] = {
          connectionStatus: "connected",
        };
        selector.selectedMultipleServers = ["test-server"];
        rerender(playground());
        expect(input).toHaveValue("Use the MCP tool");
        expect(send).toBeEnabled();
        expect(capturedChatSessionOptions.selectedServers).toEqual([
          "test-server",
        ]);
        fireEvent.click(send);
        await waitFor(() =>
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ text: "Use the MCP tool" }),
          ),
        );
      } finally {
        mockSharedAppState.projects = {};
      }
    });

    it.each(["deselected", "failed"] as const)(
      "can send the first draft when an auto-connect server is %s",
      async (outcome) => {
        mockConvexAuthState.isAuthenticated = true;
        mockPreferencesState.autoConnectServersEnabled = true;
        mockSharedAppState.projects = {
          default: { sharedProjectId: "project-1" },
        };
        const ensureServersReady = vi.fn();
        const selector = {
          serverConfigs: {},
          selectedServer: "test-server",
          selectedMultipleServers: ["test-server"],
          isMultiSelectEnabled: true,
          onServerChange: vi.fn(),
          onConnect: vi.fn(),
        };
        const playground = () => (
          <PlaygroundMain
            {...defaultProps}
            serverName=""
            ensureServersReady={ensureServersReady}
            playgroundServerSelectorProps={{ ...selector }}
          />
        );
        try {
          mockSharedAppState.servers["test-server"] = {
            connectionStatus: outcome === "deselected" ? "connected" : "connecting",
          };
          const { rerender } = render(playground());
          const input = screen.getByTestId("chat-input-field");
          const send = screen.getByTestId("chat-submit-button");
          fireEvent.change(input, { target: { value: "Say hello" } });
          if (outcome === "deselected") {
            expect(send).toBeEnabled();
            selector.selectedMultipleServers = [];
            rerender(playground());
          } else {
            expect(send).toBeDisabled();
            mockSharedAppState.servers["test-server"] = {
              connectionStatus: "failed",
            };
            rerender(playground());
          }

          expect(send).toBeEnabled();
          expect(input).toHaveValue("Say hello");
          expect(capturedChatSessionOptions.selectedServers).toEqual([]);
          await act(async () => {
            fireEvent.click(send);
          });
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ text: "Say hello" }),
          );
          expect(ensureServersReady).not.toHaveBeenCalled();
        } finally {
          mockSharedAppState.projects = {};
        }
      },
    );

    it("auto-connects the selected server before sending a message", async () => {
      const ensureServersReady = vi.fn().mockResolvedValue({
        readyServerNames: ["test-server"],
        missingServerNames: [],
        failedServerNames: [],
        reauthServerNames: [],
      });
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "disconnected",
      };

      render(
        <PlaygroundMain
          {...defaultProps}
          ensureServersReady={ensureServersReady}
        />
      );

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "Hello from playground" },
      });
      fireEvent.click(screen.getByTestId("chat-submit-button"));

      await waitFor(() => {
        expect(ensureServersReady).toHaveBeenCalledWith(["test-server"]);
      });
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Hello from playground" })
        );
      });
    });

    it("sends without connecting an app-wide server that is not in the Playground selection", async () => {
      const ensureServersReady = vi.fn().mockResolvedValue({
        readyServerNames: [],
        missingServerNames: [],
        failedServerNames: ["test-server"],
        reauthServerNames: [],
      });
      mockSharedAppState.servers["test-server"] = { connectionStatus: "failed" };
      mockSharedAppState.servers["picked-server"] = { connectionStatus: "connected" };

      render(
        <PlaygroundMain
          {...defaultProps}
          ensureServersReady={ensureServersReady}
          playgroundServerSelectorProps={{
            serverConfigs: {},
            selectedServer: "test-server",
            selectedMultipleServers: ["picked-server"],
            isMultiSelectEnabled: true,
            onServerChange: vi.fn(),
            onConnect: vi.fn(),
          }}
        />
      );

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "Hello from playground" },
      });
      fireEvent.click(screen.getByTestId("chat-submit-button"));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Hello from playground" })
        );
      });
      expect(ensureServersReady).not.toHaveBeenCalled();
    });

    it("does not reconnect an unrelated standalone server for an environment-owned widget message", async () => {
      mockEnvironmentReadiness.enabled = true;
      mockUseChatSession.messages = [{ id: "existing", role: "assistant", parts: [{ type: "text", text: "Disposable thread" }] }];
      mockSharedAppState.servers["test-server"] = { connectionStatus: "disconnected" };
      const ensureServersReady = vi.fn().mockResolvedValue({
        readyServerNames: [], missingServerNames: ["test-server"],
        failedServerNames: [], reauthServerNames: [],
      });
      render(<PlaygroundMain {...defaultProps} ensureServersReady={ensureServersReady} />);
      const props = mockThread.mock.calls.at(-1)![0];
      await act(async () => { props.sendFollowUpMessage("Environment-owned App follow-up"); });
      await waitFor(() => expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Environment-owned App follow-up" }),
      ));
      expect(ensureServersReady).not.toHaveBeenCalled();
    });

    it("injects an explicitly attached skill into the turn (INS-4)", async () => {
      // An attached skill is turn CONTENT. Playground built no skill messages,
      // so the skill silently evaporated on send — and a skill-only send did
      // not count as content at all.
      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("chat-input-attach-skill"));
      fireEvent.click(screen.getByTestId("chat-submit-button"));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalled();
      });
      // The session writes these after it admits the send, so the request
      // carries them as history and a refused send never leaves them behind.
      const sent = mockUseChatSession.sendMessage.mock.calls.at(-1)![0] as {
        prependMessages?: unknown[];
      };
      expect(JSON.stringify(sent.prependMessages)).toContain("release-notes");
    });

    it("shows the guided prompt in the input when post-connect onboarding is active", () => {
      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={true}
          initialInput="Draw me an MCP architecture diagram"
        />
      );

      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "Draw me an MCP architecture diagram"
      );
    });

    it("types initialInput with a typewriter when initialInputTypewriter is true", () => {
      vi.useFakeTimers();
      const full = "Draw me an MCP architecture diagram";

      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={false}
          initialInput={full}
          initialInputTypewriter={true}
        />
      );

      const field = screen.getByTestId("chat-input-field");
      expect(field).toHaveValue("");

      act(() => {
        vi.advanceTimersByTime(20);
      });
      expect(field).toHaveValue("D");

      act(() => {
        vi.advanceTimersByTime(20 * full.length);
      });
      expect(field).toHaveValue(full);

      vi.useRealTimers();
    });

    it("pulses submit during first-run typewriter NUX when pulseSubmit is true", () => {
      const full = "Hello world";
      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={false}
          initialInput={full}
          initialInputTypewriter={true}
          pulseSubmit={true}
        />
      );

      expect(screen.getByTestId("chat-submit-button")).toHaveAttribute(
        "data-pulsing",
        "true"
      );

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "User edit" },
      });

      expect(screen.getByTestId("chat-submit-button")).toHaveAttribute(
        "data-pulsing",
        "false"
      );
    });

    it("disables submit when blockSubmitUntilServerConnected and server is not connected", () => {
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connecting",
      };

      render(
        <PlaygroundMain
          {...defaultProps}
          initialInput="Draw me an MCP architecture diagram"
          initialInputTypewriter={false}
          blockSubmitUntilServerConnected={true}
        />
      );

      expect(screen.getByTestId("chat-submit-button")).toBeDisabled();
    });

    it("enables submit after server connects when blockSubmitUntilServerConnected is true", () => {
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connecting",
      };

      const { rerender } = render(
        <PlaygroundMain
          {...defaultProps}
          initialInput="Hello"
          initialInputTypewriter={false}
          blockSubmitUntilServerConnected={true}
        />
      );

      expect(screen.getByTestId("chat-submit-button")).toBeDisabled();

      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connected",
      };
      rerender(
        <PlaygroundMain
          {...defaultProps}
          initialInput="Hello"
          initialInputTypewriter={false}
          blockSubmitUntilServerConnected={true}
        />
      );

      expect(screen.getByTestId("chat-submit-button")).not.toBeDisabled();
    });

    it("shows App Builder send NUX hint outside ChatInput while typewriter NUX is active", () => {
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connecting",
      };

      render(
        <PlaygroundMain
          {...defaultProps}
          initialInput="Draw me an MCP architecture diagram"
          initialInputTypewriter={true}
          blockSubmitUntilServerConnected={true}
        />
      );

      const hint = screen.getByTestId("playground-send-nux-hint");
      const chatInput = screen.getByTestId("chat-input");
      expect(hint).toHaveTextContent(
        "Try this prompt and compare across clients"
      );
      expect(hint).not.toHaveTextContent("Excalidraw");
      expect(hint.closest('[data-testid="chat-input"]')).toBeNull();
      expect(
        chatInput.compareDocumentPosition(hint) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(hint.querySelector("svg")).toBeTruthy();
    });

    it("keeps Playground send NUX hint visible after server connects", () => {
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "connected",
      };

      render(
        <PlaygroundMain
          {...defaultProps}
          initialInput="Draw me an MCP architecture diagram"
          initialInputTypewriter={true}
          blockSubmitUntilServerConnected={true}
        />
      );

      expect(screen.getByTestId("playground-send-nux-hint")).toHaveTextContent(
        "Try this prompt and compare across clients"
      );
    });

    it("names Excalidraw in the send NUX hint only for the Excalidraw demo server", () => {
      render(
        <PlaygroundMain
          {...defaultProps}
          serverName="Excalidraw (App)"
          initialInput="What can this server do?"
          initialInputTypewriter={true}
          blockSubmitUntilServerConnected={true}
        />
      );

      expect(screen.getByTestId("playground-send-nux-hint")).toHaveTextContent(
        "Try this prompt with Excalidraw and compare across clients"
      );
    });

    it("restores the footer composer after the first guided message even without an onboarding callback", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
        {
          id: "2",
          role: "assistant",
          parts: [{ type: "text", text: "Hi there!" }],
        },
      ];

      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={true}
          initialInput="Draw me an MCP architecture diagram"
        />
      );

      expect(screen.getByTestId("thread")).toBeInTheDocument();
      expect(screen.getByTestId("chat-input-field")).toBeInTheDocument();
    });

    it("preserves the guided prompt if chat reset fires before the first message", () => {
      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={true}
          initialInput="Draw me an MCP architecture diagram"
        />
      );

      act(() => {
        capturedChatSessionOptions.onReset();
      });

      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "Draw me an MCP architecture diagram"
      );
    });

    it("stops the onboarding pulse after the user edits the prefilled prompt", () => {
      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={true}
          initialInput="Draw me an MCP architecture diagram"
          pulseSubmit={true}
        />
      );

      expect(screen.getByTestId("chat-submit-button")).toHaveAttribute(
        "data-pulsing",
        "true"
      );

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "Draw me a sequence diagram instead" },
      });

      expect(screen.getByTestId("chat-submit-button")).toHaveAttribute(
        "data-pulsing",
        "false"
      );
    });

    it("stops preserving the guided prompt once the user edits it", () => {
      render(
        <PlaygroundMain
          {...defaultProps}
          showPostConnectGuide={true}
          initialInput="Draw me an MCP architecture diagram"
        />
      );

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "Draw me a sequence diagram instead" },
      });

      act(() => {
        capturedChatSessionOptions.onReset();
      });

      expect(screen.getByTestId("chat-input-field")).toHaveValue("");
    });

    it("shows sign in placeholder when auth required", () => {
      mockUseChatSession.disableForAuthentication = true;

      render(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.getByPlaceholderText("Sign in to use chat")
      ).toBeInTheDocument();
    });

    it("shows free-chat sign-in placeholder in multi-model mode when auth required", () => {
      mockUseChatSession.disableForAuthentication = true;
      mockUseChatSession.availableModels = [
        { id: "gpt-4", name: "GPT-4", provider: "openai" },
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.selectedModelIds = ["gpt-4", "claude-sonnet-4-5"];
      mockUseChatSession.multiModelEnabled = true;

      render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

      expect(
        screen.getAllByPlaceholderText("Sign in to use free chat").length
      ).toBeGreaterThan(0);
    });
  });

  describe("invoking indicator", () => {
    it("shows invoking indicator when executing", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];

      render(
        <PlaygroundMain
          {...defaultProps}
          isExecuting={true}
          executingToolName="read_file"
        />
      );

      expect(screen.getByText("Invoking")).toBeInTheDocument();
      expect(screen.getByText("read_file")).toBeInTheDocument();
    });

    it("shows custom invoking message when provided", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];

      render(
        <PlaygroundMain
          {...defaultProps}
          isExecuting={true}
          executingToolName="read_file"
          invokingMessage="Reading your file..."
        />
      );

      expect(screen.getByText("Reading your file...")).toBeInTheDocument();
    });
  });

  describe("error handling", () => {
    it("shows error box when error exists", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.error = new Error("Something went wrong");

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("error-box")).toBeInTheDocument();
      expect(screen.getByTestId("error-box")).toHaveTextContent(
        "Something went wrong"
      );
    });

    it("does not offer Retry when the model only reasoned after a tool failed", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Check my badge" }] },
        { id: "2", role: "assistant", parts: [{ type: "reasoning", text: "..." }] },
      ];
      mockUseChatSession.error = Object.assign(new Error("The tool call failed"), {
        formatted: { code: "tool_failed_no_answer", isRetryable: false },
      });
      render(<PlaygroundMain {...defaultProps} />);
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("error-box")).toHaveTextContent("The tool call failed");
      expect(screen.queryByTestId("error-box-retry")).toBeNull();
    });

    it("offers Retry for a pending turn its changed client can't continue and resends the last user message", async () => {
      mockUseChatSession.messages = [
        {
          id: "1",
          role: "user",
          parts: [{ type: "text", text: "Increment the counter" }],
        },
      ];
      mockUseChatSession.error = Object.assign(
        new Error("The client or its settings changed, so this turn can't continue."),
        { formatted: { code: "continuation_changed", isRetryable: true } }
      );

      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("error-box-retry"));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      });
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Increment the counter" })
      );
    });

    it("offers Retry for a temporary organization policy refusal and resends the last user message", async () => {
      // The organization's AI-key policy couldn't be read, or its provider
      // was briefly down. Both lift on their own, so the playground must hand
      // the banner a Retry action.
      mockUseChatSession.messages = [
        {
          id: "1",
          role: "user",
          parts: [{ type: "text", text: "List my open tickets" }],
        },
      ];
      mockUseChatSession.error = Object.assign(
        new Error("The organization's AI policy couldn't be checked."),
        { formatted: { code: "ai_key_policy_unavailable" } }
      );

      render(<PlaygroundMain {...defaultProps} />);

      fireEvent.click(screen.getByTestId("error-box-retry"));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      });
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ text: "List my open tickets" })
      );
    });

    it("runs a policy Retry through the send gates and tracks it once", async () => {
      // Retry is a send like any other: a disconnected server is connected
      // first, and nothing is sent when it can't be.
      mockUseChatSession.messages = [
        {
          id: "1",
          role: "user",
          parts: [{ type: "text", text: "List my open tickets" }],
        },
      ];
      mockUseChatSession.error = Object.assign(
        new Error("The organization's AI provider is unavailable."),
        { formatted: { code: "provider_unavailable" } }
      );
      mockSharedAppState.servers["test-server"] = {
        connectionStatus: "disconnected",
      };
      const notReady = {
        readyServerNames: [],
        missingServerNames: [],
        failedServerNames: ["test-server"],
        reauthServerNames: [],
      };
      const ensureServersReady = vi
        .fn()
        .mockResolvedValueOnce(notReady)
        .mockResolvedValue({
          ...notReady,
          readyServerNames: ["test-server"],
          failedServerNames: [],
        });
      vi.mocked(track).mockClear();

      render(
        <PlaygroundMain
          {...defaultProps}
          ensureServersReady={ensureServersReady}
        />
      );

      fireEvent.click(screen.getByTestId("error-box-retry"));
      await waitFor(() => {
        expect(ensureServersReady).toHaveBeenCalledTimes(1);
      });
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId("error-box-retry"));
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "List my open tickets" })
        );
      });
      expect(ensureServersReady).toHaveBeenCalledTimes(2);
      expect(
        vi
          .mocked(track)
          .mock.calls.filter(([event]) => event === "app_builder_send_message")
      ).toHaveLength(2);
    });

    it("offers Retry when the organization's provider is briefly unavailable", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.error = Object.assign(
        new Error("The organization's AI provider is unavailable."),
        { formatted: { code: "provider_unavailable" } }
      );

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("error-box-retry")).toBeInTheDocument();
    });

    it("offers no Retry for a policy refusal that needs a configuration change", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      mockUseChatSession.error = Object.assign(
        new Error("Choose a model from an organization provider."),
        { formatted: { code: "org_keys_required" } }
      );

      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getByTestId("error-box")).toBeInTheDocument();
      expect(screen.queryByTestId("error-box-retry")).not.toBeInTheDocument();
    });
  });

  describe("clear chat", () => {
    // Set by the URL test below, which swaps in a `resetChat` that fires the
    // reset chain. Undone in `afterEach` so it cannot leak into another test.
    let restoreResetChat: (() => void) | null = null;

    it("shows clear button when thread has messages", () => {
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];

      render(<PlaygroundMain {...defaultProps} />);

      // Find the "Clear chat" restart-session button
      const clearButton = screen.queryByRole("button", { name: "Clear chat" });
      expect(clearButton).not.toBeNull();
    });

    it("does not show clear button when thread is empty", () => {
      mockUseChatSession.messages = [];

      render(<PlaygroundMain {...defaultProps} />);

      // Should not have the "Clear chat" button
      const clearButton = screen.queryByRole("button", { name: "Clear chat" });
      expect(clearButton).toBeNull();
    });

    /**
     * Clearing mints a fresh `chatSessionId`, so the next turn persists to a
     * NEW history row. Staying attached to the thread the user had open leaves
     * the post-stream reconciliation checking a baseline this session can never
     * advance, and it detaches with a false "This chat changed elsewhere"
     * toast (BUGS-22).
     */
    it("detaches the open saved thread when the chat is cleared", async () => {
      const savedSession = {
        _id: "history-clear-1",
        chatSessionId: "chat-session-clear-1",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      mockReadHistory.mockResolvedValue({
        ok: true,
        session: savedSession,
        widgetSnapshots: [],
      });
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      // The resume cursor a send-time conflict baseline would be built from.
      mockUseChatSession.resumedVersion = savedSession.version;

      render(<PlaygroundMain {...defaultProps} />);

      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(savedSession));
      });
      await waitFor(() => {
        expect(
          usePlaygroundChatHistoryBridgeStore.getState().bridge?.activeSessionId
        ).toBe(savedSession._id);
      });

      const clearButton = screen.getByRole("button", { name: "Clear chat" });
      fireEvent.click(clearButton);
      fireEvent.click(
        within(screen.getByTestId("confirm-dialog")).getByRole("button", {
          name: "Confirm",
        })
      );

      await waitFor(() => {
        expect(
          usePlaygroundChatHistoryBridgeStore.getState().bridge?.activeSessionId
        ).toBe(null);
      });
      expect(mockUseChatSession.resetChat).toHaveBeenCalled();
      // The next turn must ship no `expectedVersion`, or the fresh row's first
      // ingest 409s against a version that belongs to the abandoned thread.
      expect(mockUseChatSession.syncResumedVersion).toHaveBeenCalledWith(null);
    });

    /**
     * Guards the interaction between the detach above and the conversation URL.
     *
     * The restore effect in `use-playground-conversation-url.ts` is held back by
     * two conditions:
     *
     *     if (activeHistorySessionId) return;
     *     if (hasMessages) return;
     *
     * Clearing drops BOTH at once — it detaches the thread and empties the
     * transcript. If `?conversation=` still named the cleared thread at that
     * moment, the restore effect would refetch it and put it straight back, so
     * clearing would appear to do nothing.
     *
     * It is safe today only because `resetChat()` fires `onReset("reset")`,
     * which calls `clearConversationUrlRef`, and the param mask is synchronous
     * so no render sees the gap. That is an ordering dependency between two
     * functions with nothing linking them, which is exactly the shape of bug
     * this pins: reorder the calls in `handleResetAllChats`, or change the reset
     * reason, and clearing a chat starts reloading it.
     */
    it("drops the cleared conversation from the URL so the restore effect cannot bring it back", async () => {
      const savedSession = {
        _id: "history-clear-url",
        chatSessionId: "chat-session-clear-url",
        firstMessagePreview: "Hello",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        version: 4,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/blob",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      mockReadHistory.mockResolvedValue({
        ok: true,
        session: savedSession,
        widgetSnapshots: [],
      });
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "Hello" }] },
      ];
      // The live session IS the one the URL names — the hook's own invariant,
      // "restored <=> chatSessionId === param". Without it the sync effect
      // overwrites the param on the first render and the setup never reaches
      // the state under test.
      mockUseChatSession.chatSessionId = savedSession.chatSessionId;
      window.history.replaceState(
        {},
        "",
        `/playground?conversation=${savedSession.chatSessionId}`
      );

      // This file mocks the chat hook with a bare `vi.fn()` for `resetChat`, so
      // none of what the real one does happens. Three of those matter here, and
      // leaving any out makes the URL behave for reasons unrelated to the code
      // under test: it empties the transcript, mints a fresh `chatSessionId`,
      // and fires `onReset("reset")` (`use-chat-session.ts:3379`) — the only
      // thing that reaches `clearConversationUrlRef`.
      //
      // Only the hook's own behaviour is faked. `onReset` is the component's
      // real implementation, so "a reset drops the conversation param" and "the
      // sync effect does not put the old id back" are both genuinely tested.
      const bareResetChat = mockUseChatSession.resetChat;
      restoreResetChat = () => {
        mockUseChatSession.resetChat = bareResetChat;
      };
      mockUseChatSession.resetChat = vi.fn(() => {
        mockUseChatSession.messages = [];
        mockUseChatSession.chatSessionId = "chat-session-minted-after-clear";
        capturedChatSessionOptions?.onReset?.("reset");
      });

      render(<PlaygroundMain {...defaultProps} syncConversationToUrl />);

      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null
        );
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(savedSession));
      });
      await waitFor(() => {
        expect(
          usePlaygroundChatHistoryBridgeStore.getState().bridge?.activeSessionId
        ).toBe(savedSession._id);
      });

      // Guard against a vacuous pass: the param has to be there to be dropped.
      expect(window.location.search).toContain(savedSession.chatSessionId);

      const clearButton = screen.getByRole("button", { name: "Clear chat" });
      fireEvent.click(clearButton);
      fireEvent.click(
        within(screen.getByTestId("confirm-dialog")).getByRole("button", {
          name: "Confirm",
        })
      );

      await waitFor(() => {
        expect(window.location.search).not.toContain(
          savedSession.chatSessionId
        );
      });
    });

    afterEach(() => {
      // `window.location` is shared across tests, and the URL test above
      // navigates.
      window.history.replaceState({}, "", "/");
      invalidateChatHistoryPrefetch();
      restoreResetChat?.();
      restoreResetChat = null;
    });
  });

  describe("device type", () => {
    it("renders with default mobile device type", () => {
      render(<PlaygroundMain {...defaultProps} />);

      // Device controls are rendered by ClientContextHeader (mocked)
      expect(screen.getByTestId("host-context-header")).toBeInTheDocument();
    });

    it("renders with device frame using mobile dimensions", () => {
      render(<PlaygroundMain {...defaultProps} />);

      // The device frame container should have mobile dimensions from PRESET_DEVICE_CONFIGS
      const deviceFrame = document.querySelector('[style*="width: 375px"]');
      expect(deviceFrame).toBeInTheDocument();
    });
  });

  describe("locale", () => {
    it("shows display context header for locale controls", () => {
      render(<PlaygroundMain {...defaultProps} locale="en-US" />);

      // Locale controls are rendered by ClientContextHeader (mocked)
      expect(screen.getByTestId("host-context-header")).toBeInTheDocument();
    });
  });

  describe("pending execution", () => {
    it.each([false, true])("keeps the App pane through a conflict until comparison is explicitly requested (comparison configured: %s)", async (compare) => {
      invalidateChatHistoryPrefetch();
      const session = {
        _id: "conflict-history", chatSessionId: "chat-session-1", version: 4,
        firstMessagePreview: "App", status: "active" as const,
        directVisibility: "private" as const, messageCount: 2,
        startedAt: 1, lastActivityAt: 1, isPinned: false, manualUnread: false,
        isUnread: false, messagesBlobUrl: "https://storage.test/conflict",
        resumeConfig: { selectedServers: ["test-server"] },
      };
      const override = { serverId: "injected-server", resourceUri: "ui://counter" };
      mockUseChatSession.messages = [
        { id: "app", role: "assistant", parts: [{ type: "text", text: "App" }] },
      ];
      mockUseChatSession.availableModels = [
        { id: "openai/gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
        {
          id: "anthropic/claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          provider: "anthropic",
        },
      ];
      mockUseChatSession.multiModelEnabled = compare;
      const props = { ...defaultProps, enableMultiModelChat: true };
      mockReadHistory.mockResolvedValue({ ok: true, session, widgetSnapshots: [] });
      const { rerender } = render(<PlaygroundMain {...props} />);
      await waitFor(() => expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBeNull());
      await act(async () => {
        await usePlaygroundChatHistoryBridgeStore.getState().bridge?.onSelectThread(session);
      });
      const appPane = screen.getByTestId("thread");
      vi.mocked(createDeterministicToolMessages).mockReturnValueOnce({ messages: [], toolCallId: "counter-call" });
      rerender(<PlaygroundMain {...props}
        pendingExecution={{ toolName: "counter", toolCallId: "counter-call", params: {}, result: {}, renderOverride: override }}
      />);
      rerender(<PlaygroundMain {...props} />);
      mockUseChatSession.resumedVersion = 4;
      mockUseChatSession.status = "streaming";
      rerender(<PlaygroundMain {...props} />);
      mockUseChatSession.consumePersistReceipt.mockReturnValueOnce({
        outcome: "conflict", chatSessionId: session.chatSessionId,
        currentVersion: 5, turnId: "losing-turn",
      });
      mockUseChatSession.status = "ready";
      rerender(<PlaygroundMain {...props} />);
      await waitFor(() => expect(mockUseChatSession.detachToLocalFork).toHaveBeenCalledWith(
        mockUseChatSession.messages,
        { preserveAppSession: true, toolRenderOverrides: { "counter-call": override } },
      ));
      expect(mockUseChatSession.detachToLocalFork).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("thread")).toBe(appPane);
      expect(appPane.isConnected).toBe(true);
      expect(mockChatInputProps.mock.calls.at(-1)![0].multiModelEnabled).toBe(false);

      mockUseChatSession.setMultiModelEnabled.mockImplementationOnce((enabled: boolean) => {
        mockUseChatSession.multiModelEnabled = enabled;
      });
      act(() => mockChatInputProps.mock.calls.at(-1)![0].onMultiModelEnabledChange(true));
      rerender(<PlaygroundMain {...props} />);
      expect(mockUseChatSession.setMultiModelEnabled).toHaveBeenCalledWith(true);
      expect(mockChatInputProps.mock.calls.at(-1)![0].multiModelEnabled).toBe(true);
      expect(mockMultiModelPlaygroundCard).toHaveBeenCalled();
      invalidateChatHistoryPrefetch();
    });

    it.each(["conflict-fork", "reset", "fork", "hydrate"])(
      "keeps injected App render overrides only across %s when appropriate",
      async (reason) => {
        vi.mocked(createDeterministicToolMessages).mockReturnValueOnce({ messages: [], toolCallId: "counter-call" });
        const override = { serverId: "injected-server", resourceUri: "ui://counter" };
        mockUseChatSession.messages = [
          { id: "app", role: "assistant", parts: [{ type: "text", text: "App" }] },
        ];
        const onExecutionInjected = vi.fn();
        const { rerender } = render(
          <PlaygroundMain
            {...defaultProps}
            pendingExecution={{ toolName: "counter", toolCallId: "counter-call", params: {}, result: {}, renderOverride: override }}
            onExecutionInjected={onExecutionInjected}
          />
        );
        await waitFor(() => expect(onExecutionInjected).toHaveBeenCalled());
        // Remove the pending injection so a reset cannot re-inject it.
        rerender(<PlaygroundMain {...defaultProps} />);
        expect(mockThread.mock.lastCall?.[0].toolRenderOverrides).toMatchObject({ "counter-call": override });
        act(() => capturedChatSessionOptions.onReset(reason));
        const overrides = mockThread.mock.lastCall?.[0].toolRenderOverrides;
        if (reason === "conflict-fork") {
          expect(overrides).toMatchObject({ "counter-call": override });
        } else {
          expect(overrides).not.toHaveProperty("counter-call");
        }
      }
    );

    it.each([
      ["conflict-fork", false, true],
      ["hydrate", true, true],
      ["hydrate", true, false],
      ["hydrate", false, false],
      ["reset", false, false],
      ["fork", false, false],
    ] as const)(
      "scopes pending widget context after %s (same-row refresh: %s, surviving call: %s)",
      async (reason, sameRow, survives) => {
        mockUseChatSession.messages = [
          {
            id: "counter",
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolName: "counter",
                toolCallId: "counter-call",
                state: "output-available",
                input: {},
                output: {},
              },
            ],
          },
        ];
        render(<PlaygroundMain {...defaultProps} />);
        const context = { structuredContent: { count: 7 } };
        act(() =>
          mockThread.mock.lastCall![0].onModelContextUpdate(
            "counter-call",
            context,
          ),
        );
        act(() =>
          mockThread.mock.lastCall![0].onModelContextUpdate("removed", context),
        );
        act(() =>
          capturedChatSessionOptions.onReset(
            reason,
            sameRow
              ? {
                  appSessionScopeId: mockUseChatSession.appSessionScopeId,
                  messages: survives ? mockUseChatSession.messages : [],
                  toolRenderOverrides: {},
                }
              : undefined,
          ),
        );
        await act(async () => {
          mockThread.mock.lastCall![0].sendFollowUpMessage("Read the counter");
        });
        await waitFor(() =>
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({
              text: "Read the counter",
              widgetModelContext:
                reason === "conflict-fork"
                  ? [
                      { toolCallId: "counter-call", context },
                      { toolCallId: "removed", context },
                    ]
                  : sameRow && survives
                    ? [{ toolCallId: "counter-call", context }]
                    : [],
            }),
          ),
        );
      },
    );

    it("injects messages when pendingExecution is set", async () => {
      const onExecutionInjected = vi.fn();
      const pendingExecution = {
        toolName: "test_tool",
        params: { input: "test" },
        result: { output: "result" },
        toolMeta: undefined,
      };

      render(
        <PlaygroundMain
          {...defaultProps}
          pendingExecution={pendingExecution}
          onExecutionInjected={onExecutionInjected}
        />
      );

      await waitFor(() => {
        expect(onExecutionInjected).toHaveBeenCalled();
      });
    });
  });

  // BACK2-628. The selected-model sanitize effect ends in
  // `setSelectedModelIds`, which persists the lead model id
  // (`use-persisted-model.ts:150-159`) under a key shared by every chat
  // surface. Playground is the surface that actually turns compare mode on,
  // and it renders both the real Playground and the eval live-chat panel, so a
  // clobber here destroys the selection the hosted scenario reads back.
  describe("selected-model persistence", () => {
    const LEAD_KEY = "mcp-inspector-selected-model";
    const OWN_PROVIDER_MODEL_ID = "claude-haiku-4-5";
    const originalSetSelectedModelIds = mockUseChatSession.setSelectedModelIds;

    beforeEach(() => {
      // Assert on the key that actually gets clobbered rather than on a spy
      // standing in for it.
      mockUseChatSession.setSelectedModelIds = vi.fn((modelIds: string[]) => {
        saveSelectedModelId(modelIds[0] ?? null);
      });
    });

    afterEach(() => {
      mockUseChatSession.setSelectedModelIds = originalSetSelectedModelIds;
    });

    it("does not persist the derived fallback while the selection is unresolved", () => {
      localStorage.setItem(LEAD_KEY, OWN_PROVIDER_MODEL_ID);
      // The org-managed provider config is still in flight: the persisted id
      // is absent from `availableModels`, so `selectedModel` is only
      // `getDefaultModel`'s fallback.
      Object.assign(mockUseChatSession, {
        isSelectedModelResolved: false,
        selectedModel: {
          id: "claude-fable-5",
          name: "Claude Fable 5",
          provider: "anthropic",
        },
        availableModels: [
          {
            id: "claude-fable-5",
            name: "Claude Fable 5",
            provider: "anthropic",
          },
          { id: "gpt-5-mini", name: "GPT-5 Mini", provider: "openai" },
        ],
        selectedModelIds: [OWN_PROVIDER_MODEL_ID],
        multiModelEnabled: true,
      });

      render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

      expect(localStorage.getItem(LEAD_KEY)).toBe(OWN_PROVIDER_MODEL_ID);
      expect(mockUseChatSession.setSelectedModelIds).not.toHaveBeenCalled();
    });

    // Same window, but with the multi-model gate closed — this is the branch
    // that fires on a surface which never offers compare, because
    // `multiModelEnabled` is stored under one global key.
    it("does not persist the derived fallback when resetting a stale multi-model toggle", () => {
      localStorage.setItem(LEAD_KEY, OWN_PROVIDER_MODEL_ID);
      Object.assign(mockUseChatSession, {
        isSelectedModelResolved: false,
        selectedModel: {
          id: "claude-fable-5",
          name: "Claude Fable 5",
          provider: "anthropic",
        },
        selectedModelIds: [OWN_PROVIDER_MODEL_ID],
        multiModelEnabled: true,
      });

      // No `enableMultiModelChat` ⇒ `canEnableMultiModel` is false.
      render(<PlaygroundMain {...defaultProps} />);

      expect(localStorage.getItem(LEAD_KEY)).toBe(OWN_PROVIDER_MODEL_ID);
      expect(mockUseChatSession.setMultiModelEnabled).not.toHaveBeenCalled();
    });

    it("sanitizes once the selection has resolved", () => {
      Object.assign(mockUseChatSession, {
        isSelectedModelResolved: true,
        selectedModel: {
          id: OWN_PROVIDER_MODEL_ID,
          name: "Claude Haiku 4.5",
          provider: "anthropic",
        },
        selectedModelIds: ["stale-model"],
        multiModelEnabled: false,
      });

      render(<PlaygroundMain {...defaultProps} />);

      expect(mockUseChatSession.setSelectedModelIds).toHaveBeenCalledWith([
        OWN_PROVIDER_MODEL_ID,
      ]);
      expect(localStorage.getItem(LEAD_KEY)).toBe(OWN_PROVIDER_MODEL_ID);
    });
  });

  /**
   * A conversation restored from `?conversation=` carries a model id, but the
   * model catalog loads independently and can arrive afterwards. The deferred
   * apply therefore has to remember WHICH conversation asked for that model.
   */
  describe("restored model applied late", () => {
    const RESTORED_SESSION_ID = "restored-chat-session";
    const LATE_MODEL = {
      id: "late-model",
      name: "Late Model",
      provider: "openai",
      contextWindow: 8192,
      maxOutputTokens: 4096,
      supportsTools: true,
      supportsVision: false,
      supportsStreaming: true,
    };

    const arriveAtRestoredConversation = () => {
      window.history.replaceState(
        {},
        "",
        `/playground?conversation=${RESTORED_SESSION_ID}`
      );
      mockReadHistory.mockResolvedValue({
        ok: true,
        session: {
          _id: "history-restored",
          chatSessionId: RESTORED_SESSION_ID,
          firstMessagePreview: "Hello",
          status: "active" as const,
          directVisibility: "private" as const,
          version: 3,
          createdAt: 1,
          updatedAt: 1,
          lastActivityAt: 1,
          isPinned: false,
          manualUnread: false,
          isUnread: false,
          messagesBlobUrl: "https://storage.test/blob",
          // The catalog is empty at restore time, so `loadChatSession` cannot
          // apply this and it becomes the deferred model.
          modelId: LATE_MODEL.id,
          resumeConfig: {},
        },
        widgetSnapshots: [],
      });
    };

    beforeEach(() => {
      // The detail cache is module-level and outlives a test, so without this
      // the second restore of the same id is served from the first test's
      // entry and never reaches the mock.
      invalidateChatHistoryPrefetch();
    });

    afterEach(() => {
      window.history.replaceState({}, "", "/");
      invalidateChatHistoryPrefetch();
    });

    it("reopens the first stopped turn when its history row is missing at reload", async () => {
      arriveAtRestoredConversation();
      mockReadHistory.mockRejectedValueOnce(new WebApiError(404, null, "Missing chat"));
      let finishSave!: (saved: boolean) => void;
      mockUseChatSession.recoverStoppedChat.mockImplementationOnce(
        () => new Promise<boolean>((resolve) => { finishSave = resolve; }),
      );

      render(<PlaygroundMain {...defaultProps} syncConversationToUrl />);

      await waitFor(() => expect(mockReadHistory).toHaveBeenCalledOnce());
      expect(mockUseChatSession.recoverStoppedChat).toHaveBeenCalledWith(RESTORED_SESSION_ID);
      expect(mockUseChatSession.loadChatSession).not.toHaveBeenCalled();
      expect(window.location.search).toBe(`?conversation=${RESTORED_SESSION_ID}`);
      await act(async () => finishSave(true));

      await waitFor(() => expect(mockUseChatSession.loadChatSession).toHaveBeenCalledWith(
        expect.objectContaining({ chatSessionId: RESTORED_SESSION_ID }),
        expect.anything(),
      ));
      expect(mockReadHistory).toHaveBeenCalledTimes(2);
      expect(window.location.search).toBe(`?conversation=${RESTORED_SESSION_ID}`);
    });

    it("clears a conversation link after Stop before dispatch skips the first save", async () => {
      arriveAtRestoredConversation();
      mockReadHistory.mockRejectedValueOnce(new WebApiError(404, null, "Missing chat"));
      mockUseChatSession.recoverStoppedChat.mockResolvedValueOnce(false);

      render(<PlaygroundMain {...defaultProps} syncConversationToUrl />);

      await waitFor(() => expect(window.location.search).toBe(""));
      expect(mockReadHistory).toHaveBeenCalledOnce();
      expect(mockUseChatSession.recoverStoppedChat).toHaveBeenCalledWith(RESTORED_SESSION_ID);
      expect(mockUseChatSession.loadChatSession).not.toHaveBeenCalled();
    });

    it("applies the restored model when the catalog arrives", async () => {
      arriveAtRestoredConversation();

      const { rerender } = render(
        <PlaygroundMain {...defaultProps} syncConversationToUrl />
      );

      await waitFor(() => {
        expect(mockReadHistory).toHaveBeenCalledWith(
          expect.objectContaining({ chatSessionId: RESTORED_SESSION_ID })
        );
      });
      expect(mockUseChatSession.setSelectedModel).not.toHaveBeenCalled();

      // Hydration lands, then the catalog does.
      mockUseChatSession.chatSessionId = RESTORED_SESSION_ID;
      mockUseChatSession.availableModels = [LATE_MODEL];
      await act(async () => {
        rerender(<PlaygroundMain {...defaultProps} syncConversationToUrl />);
      });

      expect(mockUseChatSession.setSelectedModel).toHaveBeenCalledWith(
        LATE_MODEL
      );
    });

    it("does not retag a different thread opened before the catalog arrives", async () => {
      arriveAtRestoredConversation();

      const { rerender } = render(
        <PlaygroundMain {...defaultProps} syncConversationToUrl />
      );

      await waitFor(() => {
        expect(mockReadHistory).toHaveBeenCalledWith(
          expect.objectContaining({ chatSessionId: RESTORED_SESSION_ID })
        );
      });

      // The user moves to another thread while the catalog is still loading.
      mockUseChatSession.chatSessionId = "some-other-session";
      mockUseChatSession.availableModels = [LATE_MODEL];
      await act(async () => {
        rerender(<PlaygroundMain {...defaultProps} syncConversationToUrl />);
      });

      // Applying it now would silently switch THEIR thread to the restored
      // conversation's model.
      expect(mockUseChatSession.setSelectedModel).not.toHaveBeenCalled();

      // And the stale pending model must not linger to fire later either.
      mockUseChatSession.chatSessionId = "yet-another-session";
      await act(async () => {
        rerender(<PlaygroundMain {...defaultProps} syncConversationToUrl />);
      });
      expect(mockUseChatSession.setSelectedModel).not.toHaveBeenCalled();
    });
  });
  /**
   * A reopened conversation renders under the viewer's AMBIENT host and
   * environment — those live in per-project browser storage, not on the
   * session — so the composer describes the viewer, not the chat. Left
   * unlabelled that reads as history, and the reply goes to whatever is
   * selected: a Cursor-harness transcript answering as Claude.
   */
  describe("as-run execution target", () => {
    const RESTORED_SESSION_ID = "restored-target-session";

    const arriveAtRestoredConversation = (
      resumeConfig: Record<string, unknown>,
      sessionFields: Record<string, unknown> = {}
    ) => {
      window.history.replaceState(
        {},
        "",
        `/playground?conversation=${RESTORED_SESSION_ID}`
      );
      mockReadHistory.mockResolvedValue({
        ok: true,
        session: {
          _id: "history-restored-target",
          chatSessionId: RESTORED_SESSION_ID,
          firstMessagePreview: "what harness are you",
          status: "active" as const,
          directVisibility: "private" as const,
          version: 3,
          createdAt: 1,
          updatedAt: 1,
          lastActivityAt: 1,
          isPinned: false,
          manualUnread: false,
          isUnread: false,
          messagesBlobUrl: "https://storage.test/blob",
          resumeConfig,
          ...sessionFields,
        },
        widgetSnapshots: [],
      });
    };

    /**
     * Open the conversation and let the chat hook adopt its session id, which
     * is what binds the disclosure to the thread on screen.
     */
    const openRestoredConversation = async (
      resumeConfig: Record<string, unknown>,
      extraProps: Record<string, unknown> = {},
      sessionFields: Record<string, unknown> = {}
    ) => {
      arriveAtRestoredConversation(resumeConfig, sessionFields);
      const props = { ...defaultProps, ...extraProps };
      const { rerender: rerenderRaw } = render(
        <PlaygroundMain {...props} syncConversationToUrl />
      );
      await waitFor(() => {
        expect(mockReadHistory).toHaveBeenCalledWith(
          expect.objectContaining({ chatSessionId: RESTORED_SESSION_ID })
        );
      });
      mockUseChatSession.chatSessionId = RESTORED_SESSION_ID;
      // Keeps the caller's props on every re-render, so a test that entered
      // via `displayMode: "fullscreen"` does not silently fall back to the
      // docked composer on the next flush.
      const rerender = () =>
        rerenderRaw(<PlaygroundMain {...props} syncConversationToUrl />);
      await act(async () => {
        rerender();
      });
      return { rerender };
    };

    beforeEach(() => {
      invalidateChatHistoryPrefetch();
      // The bridge is a module-level store; a request left pending by one test
      // would fire on the next one's first render.
      useAgentToolPromptBridge.setState({ pending: null });
    });

    afterEach(() => {
      window.history.replaceState({}, "", "/");
      invalidateChatHistoryPrefetch();
      useAgentToolPromptBridge.setState({ pending: null });
      // Module-level store, not reset by the global `beforeEach`; the overlay
      // tests below change it and every other test assumes the default.
      mockUIPlaygroundStore.deviceType = "mobile";
    });

    it("keeps the saved thread beside the warning and starts a separate empty chat", async () => {
      mockUseChatSession.messages = [{ id: "m1", role: "assistant", parts: [{ type: "text", text: "Saved response" }] }];
      const warning = "MCPJam couldn't confirm whether the last action completed. Check its result on the server before trying again.";
      mockUseChatSession.stoppedTurnSendBlock = warning;
      mockUseChatSession.submitBlocked = true;
      render(<PlaygroundMain {...defaultProps} />);
      expect(screen.getByText(warning)).toBeInTheDocument();
      expect(mockThread.mock.calls.at(-1)![0].messages).toEqual(mockUseChatSession.messages);
      expect(mockChatInputProps.mock.calls.at(-1)![0].submitDisabled).toBe(true);
      expect(mockThread.mock.calls.at(-1)![0].onToolApprovalResponse).toBeUndefined();
      fireEvent.click(screen.getByRole("button", { name: "Start a new chat" }));
      await waitFor(() => expect(mockUseChatSession.resetChat).toHaveBeenCalledOnce());
    });

    it("asks the owner to check a stopped write from another chat before sending here", async () => {
      mockUseChatSession.messages = [{ id: "m1", role: "assistant", parts: [{ type: "text", text: "Saved response" }] }];
      const warning = "An action in another chat or pane has an unknown result. Check it on the server before you retry it here.";
      mockUseChatSession.stoppedTurnSendBlock = warning;
      mockUseChatSession.submitBlocked = true;
      mockUseChatSession.confirmOtherChatsChecked = vi.fn().mockResolvedValue(undefined);
      render(<PlaygroundMain {...defaultProps} />);
      expect(screen.getByText(warning)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Start a new chat" })).not.toBeInTheDocument();
      expect(mockChatInputProps.mock.calls.at(-1)![0].submitDisabled).toBe(true);
      expect(mockThread.mock.calls.at(-1)![0].onToolApprovalResponse).toBeUndefined();
      fireEvent.click(screen.getByRole("button", { name: "I've checked it" }));
      await waitFor(() => expect(mockUseChatSession.confirmOtherChatsChecked).toHaveBeenCalledOnce());
    });

    it.each([null, { browserSessionId: "logical", state: "active" }])("makes API history view-only and describes available control: %j", async (browser) => {
      mockUseChatSession.messages = [{ id: "m1", role: "assistant", parts: [{ type: "text", text: "Saved response" }] }];
      render(<PlaygroundMain {...defaultProps} />);
      act(() => useActiveChatSessionStore.getState().setRestoredSession({ sessionId: mockUseChatSession.chatSessionId, origin: "api", browser }));
      expect(screen.getByText(/This conversation is driven by an agent/)).toBeInTheDocument();
      expect(!!screen.queryByText(/You can take over its browser here/)).toBe(!!browser);
      const thread = mockThread.mock.calls.at(-1)![0];
      expect(thread.interactive).toBe(false);
      await expect(thread.onToolApprovalResponse({ id: "approval", approved: true })).resolves.toBe(false);
      expect(mockUseChatSession.addToolApprovalResponse).not.toHaveBeenCalled();
    });

    it("says nothing about a live chat the user started here", () => {
      render(<PlaygroundMain {...defaultProps} syncConversationToUrl />);

      expect(
        screen.queryByTestId("conversation-target-notice"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("chat-submit-button")).not.toBeDisabled();
    });

    // The binding outranks every engine default, so a local conversation
    // bound to Cloud keeps minting hosted tokens the backend refuses.
    it.each([
      ["local", "local"],
      ["hosted", "cloud"],
    ])(
      "binds a reopened %s browser conversation to where its browser runs",
      async (engine, location) => {
        await openRestoredConversation(
          { executionTarget: { kind: "adhoc" } },
          {},
          {
            projectId: "project-1",
            browser: { browserSessionId: "logical", state: "active", engine },
          }
        );
        await waitFor(() =>
          expect(useActiveChatSessionStore.getState().browserLocation).toEqual({
            projectId: "project-1",
            sessionId: RESTORED_SESSION_ID,
            engine: location,
          })
        );
      }
    );

    it("reopens an explicitly ad-hoc conversation without the unavailable-configuration gate", async () => {
      await openRestoredConversation({ executionTarget: { kind: "adhoc" } });
      await waitFor(() =>
        expect(mockUseChatSession.loadChatSession).toHaveBeenCalled(),
      );
      expect(
        screen.queryByTestId("conversation-target-notice"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("chat-submit-button")).not.toBeDisabled();
    });

    it("discloses that a reopened conversation recorded no target, instead of passing the current selection off as history", async () => {
      // The shape every `origin: "playground"` row has: prompt/servers, no
      // host and no environment anywhere on the session.
      await openRestoredConversation({ selectedServers: ["deepwiki"] });

      const notice = await screen.findByTestId("conversation-target-notice");
      expect(notice).toHaveAttribute("data-disclosure", "unrecorded");
      expect(notice.textContent).toContain("As-run configuration unavailable");
    });

    it("blocks the reply until the user accepts the target it will actually run on", async () => {
      await openRestoredConversation({ selectedServers: ["deepwiki"] });

      await screen.findByTestId("conversation-target-notice");
      expect(screen.getByTestId("chat-submit-button")).toBeDisabled();

      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge")
      );

      await waitFor(() => {
        expect(
          screen.queryByTestId("conversation-target-notice")
        ).not.toBeInTheDocument();
      });
      expect(screen.getByTestId("chat-submit-button")).not.toBeDisabled();
    });

    it("refuses the send outright, not just the button, while the target is unaccepted", async () => {
      await openRestoredConversation({ selectedServers: ["deepwiki"] });
      await screen.findByTestId("conversation-target-notice");

      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "what harness are you" },
      });
      fireEvent.submit(screen.getByTestId("chat-input"));

      await act(async () => {});
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    it("holds a widget-driven follow-up to the same gate", async () => {
      // A widget follow-up bypasses the composer entirely, so a disabled Send
      // button is no protection: it would be the first thing to run on a
      // target the transcript never used.
      const { rerender } = await openRestoredConversation({
        selectedServers: ["deepwiki"],
      });
      mockUseChatSession.messages = [
        { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ] as any;
      await act(async () => {
        rerender();
      });

      const sendFollowUpMessage =
        mockThread.mock.calls.at(-1)?.[0].sendFollowUpMessage;
      expect(sendFollowUpMessage).toBeDefined();
      await act(async () => {
        sendFollowUpMessage("follow up from a widget");
      });

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    });

    // Every remaining way to start a turn. A gate that only covers the
    // composer is theatre: each of these reaches `sendMessage`,
    // `queueBroadcastRequest` or `rewindToMessage` without the composer's
    // Send button ever being pressed.
    it("holds a starter chip to the same gate, and keeps its prompt as a draft", async () => {
      // A chip is a one-click SEND from the empty state — the shortest path of
      // all to running a reopened conversation on the wrong target.
      await openRestoredConversation({ selectedServers: ["deepwiki"] });
      await screen.findByTestId("conversation-target-notice");

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));
      await act(async () => {});

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      // Refused, not discarded: the text is waiting in the composer.
      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "Starter chip prompt",
      );
    });

    it("lets the starter chip through once the target is accepted", async () => {
      // The other half of the gate: it has to open, or the disclosure is a
      // dead end rather than a decision.
      await openRestoredConversation({ selectedServers: ["deepwiki"] });
      await screen.findByTestId("conversation-target-notice");

      fireEvent.click(
        screen.getByTestId("conversation-target-notice-acknowledge"),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("conversation-target-notice"),
        ).not.toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole("button", { name: "Starter chip" }));

      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ text: "Starter chip prompt" }),
        );
      });
    });

    it("holds an 'Ask agent to run' prompt to the same gate, and keeps it as a draft", async () => {
      // The Tools rail requests this send from a sibling subtree through the
      // bridge store, so a disabled Send button is no protection at all.
      await openRestoredConversation({ selectedServers: ["deepwiki"] });
      await screen.findByTestId("conversation-target-notice");

      await act(async () => {
        useAgentToolPromptBridge
          .getState()
          .requestRun("Run read_file on /etc/hosts");
      });
      await act(async () => {});

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "Run read_file on /etc/hosts",
      );
    });

    it("will not rewind a reopened conversation, and shows the edit action as unavailable", async () => {
      // A rewind is a send AND a fork: it would run the edited turn on the
      // ambient target and mint a branch recording that it did.
      mockConvexAuthState.isAuthenticated = true;
      const { rerender } = await openRestoredConversation({
        selectedServers: ["deepwiki"],
      });
      mockUseChatSession.messages = [
        { id: "1", role: "user", parts: [{ type: "text", text: "hi" }] },
      ] as any;
      await act(async () => {
        rerender();
      });
      await screen.findByTestId("conversation-target-notice");

      // Disabled, not merely inert: the affordance says so before it is used.
      expect(screen.getByTestId("edit-first-message")).toBeDisabled();

      // And the handler refuses even when invoked directly, which is what the
      // real `UserMessageRow` does fire-and-forget from its editor.
      const onEditUserMessage =
        mockThread.mock.calls.at(-1)?.[0].onEditUserMessage;
      expect(onEditUserMessage).toBeDefined();
      await act(async () => {
        await onEditUserMessage(mockUseChatSession.messages[0], "edited");
      });

      expect(mockUseChatSession.rewindToMessage).not.toHaveBeenCalled();
    });

    /**
     * The gate must never be reachable from a surface that cannot lift it.
     * Disabling Send while the only "Continue here" button lives in a composer
     * the layout has hidden is a worse failure than the one the gate prevents:
     * it has no exit.
     */
    describe("surfaces that replace the docked composer", () => {
      /**
       * `displayMode` reaches the component through the host-context draft,
       * not the prop: `extractEffectiveHostDisplayMode` always resolves to a
       * concrete mode (defaulting to "inline"), so the prop's `??` fallback
       * never fires. Every layout below is entered through the store.
       */
      const setHostDisplayMode = (mode: string) => {
        useHostContextStore.setState({
          draftHostContext: { displayMode: mode },
        });
      };

      /** Widget fullscreen on a desktop-ish frame swaps in the pinned overlay. */
      const enterFullscreenOverlay = async (
        rerender: () => void,
      ): Promise<void> => {
        mockUseChatSession.messages = [
          { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
        ] as any;
        await act(async () => {
          rerender();
        });
        const onFullscreenChange =
          mockThread.mock.calls.at(-1)?.[0].onFullscreenChange;
        expect(onFullscreenChange).toBeDefined();
        await act(async () => {
          onFullscreenChange(true);
        });
      };

      it("moves the acknowledgement into the fullscreen overlay instead of stranding it in the hidden composer", async () => {
        mockUIPlaygroundStore.deviceType = "fill";
        setHostDisplayMode("fullscreen");
        const { rerender } = await openRestoredConversation({
          selectedServers: ["deepwiki"],
        });
        await screen.findByTestId("conversation-target-notice");

        await enterFullscreenOverlay(rerender);

        // The docked composer really is gone — this is what made it a dead end.
        expect(screen.getByTestId("fullscreen-overlay")).toBeInTheDocument();
        expect(screen.queryByTestId("chat-input")).not.toBeInTheDocument();

        // ...and the notice moved with it, rather than disappearing.
        const notice = screen.getByTestId("conversation-target-notice");
        expect(screen.getByTestId("fullscreen-overlay")).toContainElement(
          notice,
        );
        expect(screen.getByTestId("fullscreen-overlay-send")).toBeDisabled();
      });

      it("sends from the overlay once its own acknowledgement is used", async () => {
        // The "gate opens" direction: the overlay is a decision point, not a
        // trap. Without a reachable control this test cannot even be written.
        mockUIPlaygroundStore.deviceType = "fill";
        setHostDisplayMode("fullscreen");
        const { rerender } = await openRestoredConversation({
          selectedServers: ["deepwiki"],
        });
        await screen.findByTestId("conversation-target-notice");
        await enterFullscreenOverlay(rerender);

        fireEvent.click(
          screen.getByTestId("conversation-target-notice-acknowledge"),
        );
        await waitFor(() => {
          expect(
            screen.queryByTestId("conversation-target-notice"),
          ).not.toBeInTheDocument();
        });

        fireEvent.change(screen.getByTestId("fullscreen-overlay-input"), {
          target: { value: "continue here" },
        });
        await waitFor(() => {
          expect(
            screen.getByTestId("fullscreen-overlay-send"),
          ).not.toBeDisabled();
        });
        fireEvent.click(screen.getByTestId("fullscreen-overlay-send"));

        await waitFor(() => {
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ text: "continue here" }),
          );
        });
      });

      it("pins the acknowledgement over a widget full takeover, which renders no composer at all", async () => {
        // Mobile/tablet fullscreen hides the footer composer AND forbids the
        // overlay, yet a widget can still request a follow-up — which the gate
        // refuses. Nothing on screen would lift it without this.
        mockUIPlaygroundStore.deviceType = "mobile";
        setHostDisplayMode("fullscreen");
        const { rerender } = await openRestoredConversation({
          selectedServers: ["deepwiki"],
        });
        mockUseChatSession.messages = [
          { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
        ] as any;
        await act(async () => {
          rerender();
        });

        expect(screen.queryByTestId("chat-input")).not.toBeInTheDocument();
        expect(
          screen.queryByTestId("fullscreen-overlay"),
        ).not.toBeInTheDocument();

        const pinned = await screen.findByTestId(
          "pinned-conversation-target-notice",
        );
        expect(pinned).toContainElement(
          screen.getByTestId("conversation-target-notice"),
        );

        // A widget follow-up is refused until it is used, and goes through after.
        const sendFollowUpMessage =
          mockThread.mock.calls.at(-1)?.[0].sendFollowUpMessage;
        await act(async () => {
          sendFollowUpMessage("follow up from a widget");
        });
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();

        fireEvent.click(
          screen.getByTestId("conversation-target-notice-acknowledge"),
        );
        await waitFor(() => {
          expect(
            screen.queryByTestId("pinned-conversation-target-notice"),
          ).not.toBeInTheDocument();
        });
        await act(async () => {
          sendFollowUpMessage("follow up from a widget");
        });
        await waitFor(() => {
          expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ text: "follow up from a widget" }),
          );
        });
      });
    });

    it("names the environment a conversation pinned when the composer points elsewhere", async () => {
      // `resumeConfig.environmentId` is the one execution target that IS
      // persisted (Agent Playground turns pin it), and the browser ignored it.
      await openRestoredConversation({ environmentId: "env_recorded" });

      const notice = await screen.findByTestId("conversation-target-notice");
      expect(notice).toHaveAttribute("data-disclosure", "mismatch");
      expect(notice.textContent).toContain("env_recorded");
    });
  });

describe("multi-model columns", () => {
  const snapshot: Record<string, unknown> = {};
  const fields = [
    "isSelectedModelResolved",
    "selectedModel",
    "availableModels",
    "selectedModelIds",
    "multiModelEnabled",
  ] as const;

  beforeEach(() => {
    for (const field of fields) {
      snapshot[field] = (mockUseChatSession as Record<string, unknown>)[field];
    }
    mockMultiModelPlaygroundCard.mockClear();
  });

  afterEach(() => {
    Object.assign(mockUseChatSession, snapshot);
  });

  // The multi-host columns always received the org config; the multi-model
  // columns did not. A "Your providers" model (bare id, e.g. `claude-fable-5`)
  // was then missing from the column's model list, its provider was guessed
  // from the bare id as Ollama, and the turn failed with "ollama is not
  // enabled for this workspace's organization".
  it("hands every multi-model column the org provider config the tab resolves", () => {
    const hosted = {
      id: "anthropic/claude-haiku-4.5",
      name: "Claude Haiku 4.5",
      provider: "anthropic",
      hosted: true,
    };
    const ownKey = {
      id: "claude-fable-5",
      name: "Claude Fable 5",
      provider: "anthropic",
    };
    Object.assign(mockUseChatSession, {
      isSelectedModelResolved: true,
      selectedModel: hosted,
      availableModels: [hosted, ownKey],
      selectedModelIds: [hosted.id, ownKey.id],
      multiModelEnabled: true,
    });

    render(<PlaygroundMain {...defaultProps} enableMultiModelChat={true} />);

    const cardProps = mockMultiModelPlaygroundCard.mock.calls.map(
      (call) => call[0] as { compareKind: string; model: { id: string }; hostedOrgModelConfig?: unknown },
    );
    const modelColumns = cardProps.filter((props) => props.compareKind === "model");
    expect(modelColumns.map((props) => String(props.model.id))).toEqual(
      expect.arrayContaining([hosted.id, ownKey.id]),
    );
    for (const props of modelColumns) {
      expect(props.hostedOrgModelConfig).toBe(mockHostedOrgModelConfig);
    }
  });
});

  describe("composer attachments on a computer host", () => {
    // Convex-shaped, so the real `useHost` queries it (see the edit tests).
    const HOST_ID = "hlk3m9x2q7v5b8n1t4r6s0dc";
    const UPLOADED_PATH = "/home/user/attachments/ab12cd34-report.csv";

    function previewComputerHost(extra: Record<string, unknown>) {
      localStorage.setItem(
        "mcp-previewed-host-id",
        JSON.stringify({ "project-1": HOST_ID })
      );
      mockHostQueryState.result = {
        hostId: HOST_ID,
        name: "Computer host",
        config: {
          id: "config-1",
          modelId: "",
          systemPrompt: "",
          temperature: 0.7,
          requireToolApproval: false,
          serverIds: [],
          optionalServerIds: [],
          computer: { kind: "personal" },
          ...extra,
        },
      };
    }

    async function sendWithAttachment() {
      render(<PlaygroundMain {...defaultProps} activeProjectId="project-1" />);
      const file = new File(["region,total\nwest,12\n"], "report.csv", {
        type: "text/csv",
      });
      await act(async () => {
        (
          mockChatInputProps.mock.calls.at(-1)?.[0] as {
            onChangeFileAttachments: (next: unknown[]) => void;
          }
        ).onChangeFileAttachments([{ id: "attachment-1", file }]);
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "how many rows?" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      await waitFor(() =>
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1)
      );
      return mockUseChatSession.sendMessage.mock.calls[0]![0] as {
        text: string;
        files?: unknown[];
      };
    }

    beforeEach(() => {
      mockConvexAuthState.isAuthenticated = true;
      mockComputersFlag.enabled = true;
      mockUploadAttachments.mockResolvedValue([
        { name: "report.csv", path: UPLOADED_PATH },
      ]);
    });

    afterEach(() => {
      mockComputersFlag.enabled = false;
    });

    it("a harness host never uploads to the personal computer and sends the file as a file part", async () => {
      // The harness runs on the conversation's own box; the server writes the
      // file there from this part.
      previewComputerHost({ harness: "claude-code" });

      const sent = await sendWithAttachment();

      expect(mockUploadAttachments).not.toHaveBeenCalled();
      expect(sent.text).toBe("how many rows?");
      expect(sent.files).toEqual([
        expect.objectContaining({
          type: "file",
          mediaType: "text/csv",
          filename: "report.csv",
          url: expect.stringMatching(/^data:text\/csv;base64,/),
        }),
      ]);
    });

    it("sends nothing when the send is cancelled during the computer upload", async () => {
      previewComputerHost({});
      let finishUpload!: () => void;
      mockUploadAttachments.mockImplementation(
        () =>
          new Promise((resolve) => {
            finishUpload = () =>
              resolve([{ name: "report.csv", path: UPLOADED_PATH }]);
          }),
      );
      render(<PlaygroundMain {...defaultProps} activeProjectId="project-1" />);
      const composer = () =>
        mockChatInputProps.mock.calls.at(-1)?.[0] as {
          onChangeFileAttachments: (next: unknown[]) => void;
          onCancelSubmit?: () => void;
          isSubmitting?: boolean;
        };
      await act(async () => {
        composer().onChangeFileAttachments([
          { id: "attachment-1", file: new File(["a,b\n"], "report.csv") },
        ]);
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "how many rows?" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      await waitFor(() =>
        expect(mockUploadAttachments).toHaveBeenCalledTimes(1),
      );

      await act(async () => composer().onCancelSubmit?.());
      expect(composer().isSubmitting).toBe(false);
      await act(async () => finishUpload());
      await act(async () => {});

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue(
        "how many rows?",
      );
    });

    it("a non-harness computer host still uploads and notes the path, as before", async () => {
      previewComputerHost({});

      const sent = await sendWithAttachment();

      expect(mockUploadAttachments).toHaveBeenCalledTimes(1);
      expect(sent.text).toContain(`- report.csv: ${UPLOADED_PATH}`);
      expect(sent.files).toHaveLength(1);
    });
  });
});

describe("PlaygroundMain tester rules", () => {
  const study = {
    serverName: "asana",
    pendingExecution: null,
    onExecutionInjected: vi.fn(),
    tester: {
      hostedContext: {
        scenarioId: "sbx_1",
        projectId: "ws_1",
        accessVersion: 3,
        scenarioSurface: "share_link" as const,
        selectedServerIds: ["srv_asana"],
        requiresWebChatApi: true,
      },
      executionConfig: {
        modelId: "openai/gpt-5-mini",
        systemPrompt: "You are helpful.",
        temperature: 0.4,
        requireToolApproval: true,
      },
      selectedServerNames: ["asana", "down"],
      serverConfigs: {
        asana: {
          name: "asana",
          config: { url: "https://scenario-chat.invalid" },
          lastConnectionTime: new Date(),
          connectionStatus: "connected" as const,
          retryCount: 0,
          enabled: true,
        },
        down: {
          name: "down",
          config: { url: "https://scenario-chat.invalid" },
          lastConnectionTime: new Date(),
          connectionStatus: "failed" as const,
          retryCount: 0,
          enabled: true,
        },
      },
      composerBlocked: true,
      composerBlockedReason: "Get started or authorize to send messages…",
      optionalServers: [
        { serverId: "srv_opt", serverName: "optional", useOAuth: false },
      ],
      onEnableOptionalServer: vi.fn(),
    },
  };

  it("skips hosts:listHosts when tester is set and the tester has no active Convex project (PLB-674)", () => {
    mockConvexAuthState.isAuthenticated = true;
    mockSharedAppState.projects = {};
    mockQueryCalls.length = 0;

    try {
      render(
        <PlaygroundMain
          {...study}
          activeProjectId="pn8casvnyybhaehahbfx6dd04h8m6xj2"
        />,
      );

      const listHostsCalls = mockQueryCalls.filter(
        (call) => call.name === "hosts:listHosts",
      );
      expect(listHostsCalls.length).toBeGreaterThan(0);
      expect(listHostsCalls.every((call) => call.args === "skip")).toBe(true);
    } finally {
      mockConvexAuthState.isAuthenticated = false;
    }
  });

  it("locks the study into the shared chat session and quiets the composer", () => {
    render(<PlaygroundMain {...study} />);

    expect(capturedChatSessionOptions.executionConfig).toEqual(
      study.tester.executionConfig,
    );
    expect(capturedChatSessionOptions.minimalMode).toBe(true);
    expect(capturedChatSessionOptions.rememberPickedTarget).toBe(false);
    expect(capturedChatSessionOptions.reasoningEffortEnabled).toBe(false);
    expect(capturedChatSessionOptions.selectionIntent).toBe("inherit");
    expect(capturedChatSessionOptions.hostedContext).toEqual(
      expect.objectContaining({
        scenarioId: "sbx_1",
        projectId: "ws_1",
        selectedServerIds: ["srv_asana"],
        requiresWebChatApi: true,
      }),
    );
    expect(capturedChatSessionOptions.hostedContext.executionTarget).toBeUndefined();
    expect(capturedChatSessionOptions.selectedServers).toEqual(["asana"]);

    const composer = mockChatInputProps.mock.calls.at(-1)?.[0] as {
      minimalMode?: boolean;
      showContextPopover?: boolean;
      clientSelector?: unknown;
      placeholder?: string;
      submitDisabled?: boolean;
      hasMessages?: boolean;
      scenarioAttachableServers?: Array<{ serverId: string }>;
    };
    expect(composer.minimalMode).toBe(true);
    expect(composer.showContextPopover).toBe(false);
    expect(composer.clientSelector).toBeUndefined();
    expect(composer.placeholder).toBe(
      "Get started or authorize to send messages…",
    );
    expect(composer.submitDisabled).toBe(true);
    expect(composer.scenarioAttachableServers).toEqual([
      { serverId: "srv_opt", serverName: "optional", useOAuth: false },
    ]);
    expect(
      screen.queryByText(/This is your playground for MCP/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("playground-empty-state-shell"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("playground-thread-shell")).toContainElement(
      screen.getByTestId("chat-input"),
    );
    expect(composer.hasMessages).toBe(false);
  });

  it("leaves the Playground uncontrolled when no study is mounted", () => {
    render(
      <PlaygroundMain
        serverName="test-server"
        pendingExecution={null}
        onExecutionInjected={vi.fn()}
      />,
    );
    expect(capturedChatSessionOptions.executionConfig).toBeUndefined();
    expect(capturedChatSessionOptions.minimalMode).toBeUndefined();
    expect(capturedChatSessionOptions.rememberPickedTarget).toBe(true);
    expect(capturedChatSessionOptions.hostedContext.scenarioId).toBeUndefined();
    expect(screen.getByTestId("playground-empty-state-shell")).toContainElement(
      screen.getByTestId("chat-input"),
    );
  });

  it("drops a widget follow-up while the study composer is blocked", async () => {
    const originalMessages = mockUseChatSession.messages;
    mockUseChatSession.messages = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    try {
      render(<PlaygroundMain {...study} />);
      const threadProps = mockThread.mock.calls.at(-1)?.[0] as {
        sendFollowUpMessage?: (text: string) => Promise<void> | void;
        interactive?: boolean;
      };
      mockUseChatSession.sendMessage.mockClear();
      await threadProps.sendFollowUpMessage?.("widget follow-up");
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(threadProps.interactive).toBe(false);
    } finally {
      mockUseChatSession.messages = originalMessages;
    }
  });

  it("keeps the draft when the study blocks the composer during send preparation", async () => {
    let releaseReady!: (value: {
      readyServerNames: string[];
      missingServerNames: string[];
      failedServerNames: string[];
      reauthServerNames: string[];
    }) => void;
    const ensureServersReady = vi.fn(
      () =>
        new Promise<{
          readyServerNames: string[];
          missingServerNames: string[];
          failedServerNames: string[];
          reauthServerNames: string[];
        }>((resolve) => {
          releaseReady = resolve;
        }),
    );
    const open = {
      ...study,
      tester: { ...study.tester, composerBlocked: false },
      ensureServersReady,
    };
    const view = render(<PlaygroundMain {...open} />);
    fireEvent.change(screen.getByTestId("chat-input-field"), {
      target: { value: "hello from the study" },
    });
    mockUseChatSession.sendMessage.mockClear();

    const submit = (
      mockChatInputProps.mock.calls.at(-1)?.[0] as {
        onSubmit: (event: { preventDefault: () => void }) => Promise<boolean>;
      }
    ).onSubmit;
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = submit({ preventDefault: () => {} });
    });
    await waitFor(() => expect(ensureServersReady).toHaveBeenCalledTimes(1));
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();

    view.rerender(
      <PlaygroundMain
        {...open}
        tester={{ ...open.tester, composerBlocked: true }}
      />,
    );
    await act(async () => {
      releaseReady({
        readyServerNames: ["asana"],
        missingServerNames: [],
        failedServerNames: [],
        reauthServerNames: [],
      });
      await pending;
    });

    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-input-field")).toHaveValue(
      "hello from the study",
    );
  });

  it("keeps the draft when the study blocks during chat-session preparation", async () => {
    mockSharedAppState.servers.asana = { connectionStatus: "connected" };
    let releaseSend!: () => void;
    let admittedAtDispatch = true;
    mockUseChatSession.sendMessage.mockImplementation(
      (options: { isCurrent?: () => boolean; prependMessages?: unknown[] }) =>
        new Promise<boolean>((resolve) => {
          releaseSend = () => {
            admittedAtDispatch =
              Boolean(options.isCurrent?.()) &&
              (options.prependMessages?.length ?? 0) === 1;
            resolve(admittedAtDispatch);
          };
        }),
    );
    const open = {
      ...study,
      tester: { ...study.tester, composerBlocked: false },
    };
    try {
    const view = render(<PlaygroundMain {...open} />);
    fireEvent.click(screen.getByTestId("chat-input-attach-skill"));
    fireEvent.change(screen.getByTestId("chat-input-field"), {
      target: { value: "hello from the study" },
    });
    mockUseChatSession.sendMessage.mockClear();
    mockUseChatSession.setMessages.mockClear();

    const submit = (
      mockChatInputProps.mock.calls.at(-1)?.[0] as {
        onSubmit: (event: { preventDefault: () => void }) => Promise<boolean>;
      }
    ).onSubmit;
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = submit({ preventDefault: () => {} });
    });
    await waitFor(() =>
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1),
    );
    expect(mockUseChatSession.setMessages).not.toHaveBeenCalled();

    view.rerender(
      <PlaygroundMain
        {...open}
        tester={{ ...open.tester, composerBlocked: true }}
      />,
    );
    await act(async () => {
      releaseSend();
      await pending;
    });

    expect(admittedAtDispatch).toBe(false);
    expect(screen.getByTestId("chat-input-field")).toHaveValue(
      "hello from the study",
    );
    expect(screen.getByTestId("chat-input")).toHaveAttribute(
      "data-skill-count",
      "1",
    );
    expect(mockUseChatSession.setMessages).not.toHaveBeenCalled();
    } finally {
      delete mockSharedAppState.servers.asana;
      mockUseChatSession.sendMessage.mockReset();
    }
  });

  it("drops a widget follow-up that finishes preparing after the study blocks", async () => {
    const originalMessages = mockUseChatSession.messages;
    mockUseChatSession.messages = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    let releaseReady!: (value: {
      readyServerNames: string[];
      missingServerNames: string[];
      failedServerNames: string[];
      reauthServerNames: string[];
    }) => void;
    const ensureServersReady = vi.fn(
      () =>
        new Promise<{
          readyServerNames: string[];
          missingServerNames: string[];
          failedServerNames: string[];
          reauthServerNames: string[];
        }>((resolve) => {
          releaseReady = resolve;
        }),
    );
    try {
      const open = {
        ...study,
        tester: { ...study.tester, composerBlocked: false },
        ensureServersReady,
      };
      const view = render(<PlaygroundMain {...open} />);
      const threadProps = mockThread.mock.calls.at(-1)?.[0] as {
        sendFollowUpMessage?: (text: string) => Promise<void> | void;
      };
      mockUseChatSession.sendMessage.mockClear();
      const pending = threadProps.sendFollowUpMessage?.("widget follow-up");
      await waitFor(() => expect(ensureServersReady).toHaveBeenCalledTimes(1));

      view.rerender(
        <PlaygroundMain
          {...open}
          tester={{ ...open.tester, composerBlocked: true }}
        />,
      );
      await act(async () => {
        releaseReady({
          readyServerNames: ["asana"],
          missingServerNames: [],
          failedServerNames: [],
          reauthServerNames: [],
        });
        await pending;
      });

      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    } finally {
      mockUseChatSession.messages = originalMessages;
    }
  });

  it.each([
    { visitor: false, studyPolicy: undefined, enabled: true },
    { visitor: false, studyPolicy: true, enabled: true },
    { visitor: true, studyPolicy: false, enabled: false },
  ])(
    "uses the study WebMCP policy $studyPolicy with visitor setting $visitor",
    ({ visitor, studyPolicy, enabled }) => {
      const { pageToolsLive } = useWebmcpInspectorStore.getState();
      const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
      mockConvexAuthState.isAuthenticated = true;
      localStorage.setItem(
        "mcp-previewed-host-id",
        JSON.stringify({ "project-1": hostId }),
      );
      mockHostQueryState.result = {
        hostId,
        name: "Saved host",
        config: {
          id: "cfg_saved",
          mcpProfile: { profileVersion: 1, webmcp: visitor },
        },
      };
      useWebmcpInspectorStore.setState({ pageToolsLive: () => true });
      try {
        const view = render(
          <PlaygroundMain
            {...study}
            activeProjectId="project-1"
            tester={{
              ...study.tester,
              executionConfig: {
                ...study.tester.executionConfig,
                webmcp: studyPolicy,
              },
            }}
          />,
        );
        expect(capturedChatSessionOptions.usePageTools).toBe(enabled);
        view.rerender(
          <PlaygroundMain
            {...study}
            tester={undefined}
            activeProjectId="project-1"
          />,
        );
        expect(capturedChatSessionOptions.usePageTools).toBe(visitor);
        view.unmount();
      } finally {
        useWebmcpInspectorStore.setState({ pageToolsLive });
        mockConvexAuthState.isAuthenticated = false;
        mockHostQueryState.result = null;
        localStorage.removeItem("mcp-previewed-host-id");
      }
    },
  );

  it("keeps the study's prompt and image policy off the visitor's saved host", () => {
    const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
    mockConvexAuthState.isAuthenticated = true;
    localStorage.setItem(
      "mcp-previewed-host-id",
      JSON.stringify({ "project-1": hostId }),
    );
    const studyImages = { placement: "collapsed" as const };
    const hostVisibility = { directContent: { image: false } };
    mockHostQueryState.result = {
      hostId,
      name: "Saved host",
      config: {
        id: "cfg_saved",
        systemPrompt: "from the saved host",
        temperature: 0.1,
        requireToolApproval: true,
        mcpToolResultImageRendering: { placement: "inline" },
        modelVisibleMcpToolResults: hostVisibility,
      },
    };
    const originalMessages = mockUseChatSession.messages;
    mockUseChatSession.messages = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    try {
      const view = render(
        <PlaygroundMain
          {...study}
          activeProjectId="project-1"
          tester={{
            ...study.tester,
            executionConfig: {
              ...study.tester.executionConfig,
              mcpToolResultImageRendering: studyImages,
            },
          }}
        />,
      );
      expect(mockUseChatSession.setSystemPrompt).not.toHaveBeenCalledWith(
        "from the saved host",
      );
      expect(mockUseChatSession.setTemperature).not.toHaveBeenCalledWith(0.1);
      expect(
        mockUseChatSession.setRequireToolApproval,
      ).not.toHaveBeenCalledWith(true);
      expect(capturedChatSessionOptions.mcpToolResultImageRendering).toEqual(
        studyImages,
      );
      expect(
        capturedChatSessionOptions.modelVisibleMcpToolResults,
      ).toBeUndefined();

      view.unmount();
      mockUseChatSession.setSystemPrompt.mockClear();
      render(
        <PlaygroundMain
          serverName="test-server"
          pendingExecution={null}
          onExecutionInjected={vi.fn()}
          activeProjectId="project-1"
        />,
      );
      expect(mockUseChatSession.setSystemPrompt).toHaveBeenCalledWith(
        "from the saved host",
      );
      expect(capturedChatSessionOptions.modelVisibleMcpToolResults).toEqual(
        hostVisibility,
      );
    } finally {
      mockUseChatSession.messages = originalMessages;
      mockConvexAuthState.isAuthenticated = false;
      mockHostQueryState.result = null;
    }
  });

  it("keeps widget context a follow-up did not send", async () => {
    mockSharedAppState.servers.asana = { connectionStatus: "connected" };
    const originalMessages = mockUseChatSession.messages;
    mockUseChatSession.messages = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] },
    ];
    const resolvers: Array<(sent: boolean) => void> = [];
    mockUseChatSession.sendMessage.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    try {
      render(
        <PlaygroundMain
          {...study}
          tester={{ ...study.tester, composerBlocked: false }}
        />,
      );
      const thread = () =>
        mockThread.mock.calls.at(-1)?.[0] as {
          onModelContextUpdate?: (
            toolCallId: string,
            context: { structuredContent?: Record<string, unknown> },
          ) => void;
          sendFollowUpMessage?: (text: string) => Promise<void>;
        };
      const contextFor = (toolCallId: string, rows: number) =>
        expect.objectContaining({
          toolCallId,
          context: { structuredContent: { rows } },
        });
      act(() => {
        thread().onModelContextUpdate?.("call_1", {
          structuredContent: { rows: 3 },
        });
      });

      let followUp: Promise<void> | undefined;
      act(() => {
        followUp = thread().sendFollowUpMessage?.("refused");
      });
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      });
      await act(async () => {
        resolvers[0]?.(false);
        await followUp;
      });
      expect(mockUseChatSession.sendMessage.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          widgetModelContext: [contextFor("call_1", 3)],
        }),
      );

      act(() => {
        followUp = thread().sendFollowUpMessage?.("admitted");
      });
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(2);
      });
      act(() => {
        thread().onModelContextUpdate?.("call_1", {
          structuredContent: { rows: 9 },
        });
        thread().onModelContextUpdate?.("call_2", {
          structuredContent: { rows: 1 },
        });
      });
      expect(mockUseChatSession.sendMessage.mock.calls[1]?.[0]).toEqual(
        expect.objectContaining({
          widgetModelContext: [contextFor("call_1", 3)],
        }),
      );
      await act(async () => {
        resolvers[1]?.(true);
        await followUp;
      });

      act(() => {
        followUp = thread().sendFollowUpMessage?.("next");
      });
      await waitFor(() => {
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(3);
      });
      expect(mockUseChatSession.sendMessage.mock.calls[2]?.[0]).toEqual(
        expect.objectContaining({
          widgetModelContext: [contextFor("call_1", 9), contextFor("call_2", 1)],
        }),
      );
      await act(async () => {
        resolvers[2]?.(true);
        await followUp;
      });
    } finally {
      delete mockSharedAppState.servers.asana;
      mockUseChatSession.messages = originalMessages;
      mockUseChatSession.sendMessage.mockReset();
    }
  });

  it("sends a study attachment inline instead of uploading it to the visitor's computer", async () => {
    const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
    mockConvexAuthState.isAuthenticated = true;
    mockComputersFlag.enabled = true;
    mockUploadAttachments.mockResolvedValue([
      { name: "report.csv", path: "/home/user/attachments/report.csv" },
    ]);
    localStorage.setItem(
      "mcp-previewed-host-id",
      JSON.stringify({ "project-1": hostId }),
    );
    mockHostQueryState.result = {
      hostId,
      name: "Computer host",
      config: {
        id: "config-1",
        modelId: "",
        systemPrompt: "",
        temperature: 0.7,
        requireToolApproval: false,
        serverIds: [],
        optionalServerIds: [],
        computer: { kind: "personal" },
      },
    };
    mockSharedAppState.servers.asana = { connectionStatus: "connected" };
    try {
      render(
        <PlaygroundMain
          {...study}
          activeProjectId="project-1"
          tester={{ ...study.tester, composerBlocked: false }}
        />,
      );
      const file = new File(["region,total\nwest,12\n"], "report.csv", {
        type: "text/csv",
      });
      await act(async () => {
        (
          mockChatInputProps.mock.calls.at(-1)?.[0] as {
            onChangeFileAttachments: (next: unknown[]) => void;
          }
        ).onChangeFileAttachments([{ id: "attachment-1", file }]);
      });
      fireEvent.change(screen.getByTestId("chat-input-field"), {
        target: { value: "how many rows?" },
      });
      await act(async () => {
        fireEvent.submit(screen.getByTestId("chat-input"));
      });
      await waitFor(() =>
        expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1),
      );
      expect(mockUploadAttachments).not.toHaveBeenCalled();
      expect(mockUseChatSession.sendMessage.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          text: "how many rows?",
          files: [
            expect.objectContaining({
              type: "file",
              filename: "report.csv",
            }),
          ],
        }),
      );
    } finally {
      mockComputersFlag.enabled = false;
      mockConvexAuthState.isAuthenticated = false;
      mockHostQueryState.result = null;
      delete mockSharedAppState.servers.asana;
      mockUploadAttachments.mockReset();
    }
  });

  it("offers Retry for a temporary study failure", () => {
    const originalMessages = mockUseChatSession.messages;
    const originalError = mockUseChatSession.error;
    mockUseChatSession.messages = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "hello study" }] },
    ];
    try {
      mockUseChatSession.error = Object.assign(new Error("gateway"), {
        formatted: { code: "upstream_error_page" },
      });
      const upstream = render(<PlaygroundMain {...study} />);
      expect(screen.getByTestId("error-box-retry")).toBeInTheDocument();
      upstream.unmount();

      mockUseChatSession.error = Object.assign(new Error("busy"), {
        formatted: { code: "user_rate_limit", limitKind: "concurrency" },
      });
      const busy = render(<PlaygroundMain {...study} />);
      expect(screen.getByTestId("error-box-retry")).toBeInTheDocument();
      busy.unmount();

      mockUseChatSession.error = Object.assign(new Error("spent"), {
        formatted: { code: "user_rate_limit", limitKind: "total" },
      });
      const spent = render(<PlaygroundMain {...study} />);
      expect(screen.queryByTestId("error-box-retry")).not.toBeInTheDocument();
      spent.unmount();

      mockUseChatSession.error = Object.assign(new Error("gateway"), {
        formatted: { code: "upstream_error_page" },
      });
      render(
        <PlaygroundMain
          serverName="test-server"
          pendingExecution={null}
          onExecutionInjected={vi.fn()}
        />,
      );
      expect(screen.queryByTestId("error-box-retry")).not.toBeInTheDocument();
    } finally {
      mockUseChatSession.messages = originalMessages;
      mockUseChatSession.error = originalError;
    }
  });

  it("asks the study to authorize once for the same chat error", () => {
    const onOAuthRequired = vi.fn();
    mockUseChatSession.error = new Error(
      "Server requires OAuth authentication",
    );
    const props = {
      ...study,
      tester: { ...study.tester, onOAuthRequired, composerBlocked: false },
    };
    try {
      const view = render(<PlaygroundMain {...props} />);
      expect(onOAuthRequired).toHaveBeenCalledTimes(1);
      view.rerender(
        <PlaygroundMain
          {...props}
          tester={{
            ...props.tester,
            selectedServerNames: ["asana"],
          }}
        />,
      );
      expect(onOAuthRequired).toHaveBeenCalledTimes(1);
    } finally {
      mockUseChatSession.error = null;
    }
  });

  it("detaches active history when clicking Reset chat on a failed turn error banner", async () => {
    const originalMessages = mockUseChatSession.messages;
    const originalError = mockUseChatSession.error;
    const originalResumedVersion = mockUseChatSession.resumedVersion;
    const session = {
      _id: "history-failed-turn",
      chatSessionId: "chat-session-failed-turn",
      firstMessagePreview: "Call the record_marker MCP tool",
      status: "active" as const,
      directVisibility: "private" as const,
      messageCount: 2,
      version: 2,
      startedAt: 1,
      lastActivityAt: 2,
      modelId: "gpt-4",
      modelSource: "openai",
      messagesBlobUrl: "https://example.com/messages-v2.json",
    };

    mockConvexAuthState.isAuthenticated = true;
    mockGetChatHistoryDetail.mockResolvedValue({
      session,
      widgetSnapshots: [],
    });

    try {
      const view = render(
        <PlaygroundMain
          serverName="test-server"
          pendingExecution={null}
          onExecutionInjected={vi.fn()}
        />,
      );

      await waitFor(() => {
        expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBe(
          null,
        );
      });

      await act(async () => {
        const bridge = usePlaygroundChatHistoryBridgeStore.getState().bridge;
        await Promise.resolve(bridge?.onSelectThread(session));
      });

      expect(
        usePlaygroundChatHistoryBridgeStore.getState().bridge?.activeSessionId,
      ).toBe(session._id);

      // Simulate a persisted turn that subsequently failed and rendered ErrorBox
      // with a Reset chat action. Reactive history is at version 3, matching
      // resumedVersion so reactive sync is initially idle.
      mockUseChatSession.messages = [
        {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "Call the record_marker MCP tool" }],
        },
      ];
      mockUseChatSession.error = new Error(
        "GitHub Copilot CLI cannot continue this turn after a pause.",
      );
      mockUseChatSession.resumedVersion = 3;
      mockReactiveHistoryState.session = {
        ...session,
        version: 3,
        messagesBlobUrl: "https://example.com/messages-v3.json",
      };
      mockReactiveHistoryState.widgetSnapshots = [];
      mockUseChatSession.loadChatSession.mockClear();
      mockUseChatSession.resetChat.mockImplementation(() => {
        mockUseChatSession.messages = [];
        mockUseChatSession.error = null;
        mockUseChatSession.resumedVersion = null;
      });

      view.rerender(
        <PlaygroundMain
          serverName="test-server"
          pendingExecution={null}
          onExecutionInjected={vi.fn()}
        />,
      );

      expect(screen.getByTestId("error-box-reset")).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByTestId("error-box-reset"));
      });

      view.rerender(
        <PlaygroundMain
          serverName="test-server"
          pendingExecution={null}
          onExecutionInjected={vi.fn()}
        />,
      );

      expect(mockUseChatSession.resetChat).toHaveBeenCalledTimes(1);
      expect(
        usePlaygroundChatHistoryBridgeStore.getState().bridge?.activeSessionId,
      ).toBeNull();
      expect(mockUseChatSession.loadChatSession).not.toHaveBeenCalled();
    } finally {
      mockUseChatSession.messages = originalMessages;
      mockUseChatSession.error = originalError;
      mockUseChatSession.resumedVersion = originalResumedVersion;
      mockUseChatSession.resetChat.mockReset();
      invalidateChatHistoryPrefetch();
    }
  });
});
