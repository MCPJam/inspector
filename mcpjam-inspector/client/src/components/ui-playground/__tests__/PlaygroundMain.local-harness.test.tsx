const autoConsentMocks = vi.hoisted(() => ({ fetch: vi.fn(), acknowledge: vi.fn(async () => {}) }));
const ensureReadyMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/local-harness-consent", async () => ({ ...(await vi.importActual("@/lib/local-harness-consent")), ensureLocalHarnessReady: ensureReadyMock, fetchLocalHarnessAvailability: autoConsentMocks.fetch, acknowledgeLocalAutoApprove: autoConsentMocks.acknowledge }));
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { PlaygroundMain } from "../PlaygroundMain";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { setHostedModeForTest } from "@/test/mocks/hosted-mode";
import { useHostContextStore } from "@/stores/client-context-store";
import { usePlaygroundChatHistoryBridgeStore } from "@/components/playground/playground-chat-history-bridge";
import { persistLocalHarnessConsent } from "@/lib/local-harness-consent";
import { track } from "@/lib/analytics";
import { toast } from "sonner";

/** The Playground's handle, as PlaygroundCenter passes it. */
const PLAYGROUND_DEVTOOLS = createPlaygroundTools(
  "playground",
  PLAYGROUND_TOOL_VIEWS,
);

/**
 * The composer's side of local Claude Code.
 *
 * The controller has its own suite; what is under test HERE is the wiring, and
 * every case is one the plan calls out because getting it wrong is expensive:
 * a chip that appears on a host that cannot run locally, a first Send that
 * downloads 200 MB without asking, a Cancel that leaves the draft consumed or
 * an install running, a cold completion that fires a prompt the user typed
 * minutes ago, and a Send disabled for missing consent — which would make
 * first-send setup unreachable, since both Enter and the button are refused
 * before `onSubmit` ever runs.
 */

const mockLocalHarness = vi.hoisted(() => ({
  state: {
    requestedTarget: "local-native" as string | null,
    effectiveTarget: "hosted",
    phase: "needs-consent" as string,
    reason: null as string | null,
    availability: {
      available: true,
      status: "ok",
      message: null,
      platform: "darwin",
      machineId: "mach_1",
      keyFingerprint: "fp",
      permissionProfile: "workspace-edits",
      policyVersion: "policy-1",
      runtime: null,
      runtimeStatus: { state: "absent", packVersion: "3.4.0" },
      runtimeRootConfigured: true,
      hostedAvailable: false,
      expectedPack: { packVersion: "3.4.0", treeDigest: "sha256:" + "a".repeat(64) },
      suggestedWorkspace: { displayRoot: "~/code/project" },
    } as unknown,
    loading: false,
    availabilityError: null,
    runtimeStatus: { state: "absent", packVersion: "3.4.0" } as unknown,
    statusFetchFailed: false,
    consent: null as unknown,
    workspace: { workspaceGrantId: "ws_1", displayRoot: "~/code/project" } as unknown,
    pendingApproval: null as unknown,
    hostedAvailable: false as boolean | null,
    select: vi.fn(),
    refresh: vi.fn(),
    chooseWorkspace: vi.fn(async () => ({ ok: true })),
    adoptWorkspace: vi.fn(),
    captureApproval: vi.fn(() => ({ attemptId: "approval_1" })),
    cancelApproval: vi.fn(),
    startInstall: vi.fn(async () => ({ ok: true, kind: "accepted" })),
    authorize: vi.fn(async () => ({ ok: true, consent: {} })),
    revoke: vi.fn(async () => {}),
    resolveSendTarget: vi.fn(() => null),
    beginSetup: () => new AbortController().signal,
  },
}));
const localControllerArgs = vi.hoisted(() => ({
  last: null as { harnessId?: string | null } | null,
  useRealController: false,
  current: null as import("@/hooks/useLocalHarnessTarget").LocalHarnessControllerState | null,
}));
vi.mock("@/hooks/useLocalHarnessTarget", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useLocalHarnessTarget")>();
  return {
    ...actual,
    useLocalHarnessController: (args: Parameters<typeof actual.useLocalHarnessController>[0]) => {
      localControllerArgs.last = args;
      if (localControllerArgs.useRealController) {
        const controller = actual.useLocalHarnessController(args);
        localControllerArgs.current = controller;
        return controller;
      }
      return mockLocalHarness.state;
    },
    useLocalHarnessRunsHere: () => false,
  };
});
vi.mock("@/hooks/useComputersEnabled", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/hooks/useComputersEnabled")
  >();
  return { ...actual, useLocalHarnessEnabled: () => true, useLocalHarnessRollouts: () => ({ "claude-code": true }) };
});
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
const mockMultiModelPlaygroundCard = vi.fn();
const mockTraceViewer = vi.fn();
const mockGetChatHistoryDetail = vi.hoisted(() => vi.fn());
const mockChatHistoryAction = vi.hoisted(() => vi.fn());
// Convex auth is what decides whether chat history — and therefore the way back
// from a branch — is reachable at all. Mutable so the edit/branch tests can
// exercise both sides of that gate. Defaults to signed out, which is what every
// other test in this file has always run as.
const mockConvexAuthState = vi.hoisted(() => ({ isAuthenticated: false }));
const mockCurrentUser = vi.hoisted(() => ({
  value: null as { _id: string } | null,
}));
const mockReactiveHistoryState = vi.hoisted(() => ({
  session: undefined as any,
  widgetSnapshots: undefined as any,
}));

const mockHostQueryState = vi.hoisted(() => ({ result: null as unknown }));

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
vi.mock("@mcpjam/design-system/button", async (importOriginal) => ({
  ...await importOriginal<typeof import("@mcpjam/design-system/button")>(),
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
  useFeatureFlagEnabled: () => false,
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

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

// Mock convex/react
// The project's installed plugins, as the hidden environment reads them.
// None here, so nothing is composed.
vi.mock("@/hooks/use-playground-hidden-environment", () => ({
  usePlaygroundHiddenEnvironment: () => ({
    plugins: [],
    pluginServers: [],
    wanted: false,
    environmentId: null,
    pluginServerIds: [],
    failed: false,
    recover: async () => ({ ok: false }),
  }),
}));

vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
  // useChatSession resolves the Convex client to submit elicitation answers
  // straight to the rendezvous table (the blocked replica isn't addressable).
  useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
  useConvexAuth: () => ({
    isAuthenticated: mockConvexAuthState.isAuthenticated,
    isLoading: false,
  }),
  // `useHost` (and any other Convex-backed hook PlaygroundMain pulls in)
  // calls useQuery. The test doesn't exercise auth flows, so a static
  // null is enough — the consumer treats it as "no host resolved yet".
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (name === "users:getCurrentUser" && localControllerArgs.useRealController) return { _id: "member" };
    if (name === "hosts:getHost") return mockHostQueryState.result;
    if (name === "users:getCurrentUser") return mockCurrentUser.value;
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
  getChatHistoryState: (...args: unknown[]) => mockGetChatHistoryDetail(...args),
  getChatHistoryDetail: (...args: unknown[]) =>
    mockGetChatHistoryDetail(...args),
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
  sendMessage: vi.fn(),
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
  recoverStoppedChat: vi.fn(async () => false),
  rewindToMessage: vi.fn(),
  detachToLocalFork: vi.fn(async () => ({ chatSessionId: "forked-session" })),
  consumePersistReceipt: vi.fn(() => null),
  consumeTurnAborted: vi.fn(() => false),
  syncResumedVersion: vi.fn(),
  resumedVersion: null,
  restoredToolRenderOverrides: {},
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
} as any;
let capturedChatSessionOptions: any = null;

vi.mock("@/hooks/use-chat-session", () => ({
  useChatSession: (options: any) => {
    capturedChatSessionOptions = options;
    return mockUseChatSession;
  },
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
    onFullscreenChange,
  }: {
    messages: any[];
    isLoading: boolean;
    loadingIndicatorVariant?: string;
    onEditUserMessage?: (message: any, text: string) => void;
    editDisabled?: boolean;
    // Widget-driven follow-ups bypass the composer, so tests need the handler
    // itself — a rendered button could never stand in for that path.
    sendFollowUpMessage?: (text: string) => void;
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
        onFullscreenChange,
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

// Mock ErrorBox
vi.mock("@/components/chat-v2/error", () => ({
  ErrorBox: ({ message }: { message: string }) => (
    <div data-testid="error-box">{message}</div>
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
  MultiModelPlaygroundCard: (props: { model: { name: string } }) => {
    mockMultiModelPlaygroundCard(props);
    return (
      <div data-testid="multi-model-playground-card">{props.model.name}</div>
    );
  },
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
// these tests exist to catch.
vi.mock("@/components/chat-v2/fullscreen-chat-overlay", () => ({
  FullscreenChatOverlay: (props: {
    loadingIndicatorVariant?: string;
    notice?: React.ReactNode;
    input?: string;
    onInputChange?: (value: string) => void;
    canSend?: boolean;
    onSend?: () => void;
  }) => {
    mockFullscreenChatOverlay(props);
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

// Mock traffic log store
vi.mock("@/stores/traffic-log-store", () => ({
  useTrafficLogStore: (selector: any) => {
    const state = { clear: vi.fn() };
    return selector ? selector(state) : state;
  },
}));

// Mock shared app state (mutate `connectionStatus` in tests when needed)
const mockSharedAppState = {
  servers: {
    "test-server": { connectionStatus: "connected" },
  } as Record<string, { connectionStatus: string }>,
  projects: { default: { sharedProjectId: "project-1" } },
  activeProjectId: "default",
};

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => mockSharedAppState,
}));

// Mock chat-helpers (keep real placeholders; stub formatError + a fixed
// starter so tests don't churn when the real starter copy changes)
vi.mock("@/components/chat-v2/shared/chat-helpers", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/components/chat-v2/shared/chat-helpers")
  >();
  return {
    ...actual,
    formatErrorMessage: (error: any) =>
      error ? { message: error.message || "Error", details: null } : null,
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


describe("PlaygroundMain — local Claude Code", () => {
  const defaultProps = {
    serverName: "test-server",
    pendingExecution: null,
    onExecutionInjected: vi.fn(),
    devtools: PLAYGROUND_DEVTOOLS,
  };

  function previewHost(runtime: string | null) {
    const hostId = "hlk3m9x2q7v5b8n1t4r6s0dc";
    localStorage.setItem(
      "mcp-previewed-host-id",
      JSON.stringify({ "project-1": hostId }),
    );
    mockHostQueryState.result = {
      hostId,
      runtime,
      config: { id: "config-1", serverIds: [], optionalServerIds: [] },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setHostedModeForTest(false);
    localControllerArgs.useRealController = false;
    localControllerArgs.current = null;
    ensureReadyMock.mockReset().mockResolvedValue({});
    autoConsentMocks.fetch.mockResolvedValue({ ok: true, availability: { autoApproveAcknowledged: true } });
    autoConsentMocks.acknowledge.mockResolvedValue(undefined);
    localStorage.clear();
    mockConvexAuthState.isAuthenticated = true;
    mockReactiveHistoryState.session = undefined;
    mockReactiveHistoryState.widgetSnapshots = undefined;
    mockCurrentUser.value = null;
    // A Claude Code host, unless a test previews another local harness.
    previewHost("claude-code");
    capturedChatSessionOptions = null;
    usePlaygroundChatHistoryBridgeStore.getState().setBridge(null);
    mockGetChatHistoryDetail.mockReset();
    mockChatHistoryAction.mockReset();
    mockChatHistoryAction.mockResolvedValue({ ok: true });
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
    mockSharedAppState.servers["test-server"] = { connectionStatus: "connected" };
    Object.assign(mockUseChatSession, {
      requireToolApproval: true,
      messages: [],
      status: "ready",
      error: null,
      isAuthLoading: false,
      disableForAuthentication: false,
      submitBlocked: false,
      isStreaming: false,
      chatSessionId: "chat-session-1",
      resumedVersion: null,
      availableModels: [],
      selectedModelIds: [],
      multiModelEnabled: false,
      liveTraceEnvelope: null,
      requestPayloadHistory: [],
      hasTraceSnapshot: false,
      hasLiveTimelineContent: false,
      traceViewsSupported: false,
      rewindToMessage: vi.fn(),
    });
    Object.assign(mockLocalHarness.state, {
      requestedTarget: "local-native",
      phase: "needs-consent",
      reason: null,
      loading: false,
      statusFetchFailed: false,
      consent: null,
      runtimeStatus: { state: "absent", packVersion: "3.4.0" },
      workspace: { workspaceGrantId: "ws_1", displayRoot: "~/code/project" },
      hostedAvailable: false,
    });
    (mockLocalHarness.state.availability as any).autoApproveAcknowledged = false;
    mockChatInputProps.mockClear();
  });

  const chipData = () =>
    (mockChatInputProps.mock.calls.at(-1)?.[0] as { executionTarget?: unknown })
      ?.executionTarget as
      | { phase: string; hostedAvailable: boolean | null; onOpenDetails: () => void }
      | undefined;

  const type = (text: string) => {
    const input = screen.getByTestId("chat-input-field");
    fireEvent.change(input, { target: { value: text } });
  };

  const submit = async () => {
    await act(async () => {
      fireEvent.submit(screen.getByTestId("chat-input"));
    });
  };

  describe("the chip", () => {
    it("hides the local execution chip in the hosted app", () => {
      setHostedModeForTest(true);
      render(<PlaygroundMain {...defaultProps} />);
      expect(chipData()).toBeUndefined();
    });

    it("is offered on a Claude Code host", () => {
      render(<PlaygroundMain {...defaultProps} />);
      expect(chipData()).toMatchObject({ phase: "needs-consent" });
    });

    it("asks the previewed harness's own controller", () => {
      // Each local harness has its own runtime, rollout and authorization, so
      // a Codex host must never be answered by Claude Code's controller.
      previewHost("codex");
      (mockLocalHarness.state as Record<string, unknown>).harnessName = "Codex";
      try {
        render(<PlaygroundMain {...defaultProps} />);
        expect(localControllerArgs.last?.harnessId).toBe("codex");
        expect(chipData()).toMatchObject({ harnessName: "Codex" });
      } finally {
        delete (mockLocalHarness.state as Record<string, unknown>).harnessName;
      }
    });

    it("is not offered on a harness this machine cannot run locally", () => {
      // What the controller answers when that harness's rollout is off or it
      // has no runtime for this platform.
      previewHost("codex");
      mockLocalHarness.state.phase = "unavailable";
      render(<PlaygroundMain {...defaultProps} />);
      expect(chipData()).toBeUndefined();
    });

    it("is not offered on an ordinary model host", () => {
      previewHost(null);
      render(<PlaygroundMain {...defaultProps} />);
      expect(chipData()).toBeUndefined();
    });

    it("is not offered when the controller says this machine cannot", () => {
      mockLocalHarness.state.phase = "unavailable";
      mockLocalHarness.state.requestedTarget = null;
      render(<PlaygroundMain {...defaultProps} />);
      expect(chipData()).toBeUndefined();
    });

    it("keeps a draft when automatic readiness fails", async () => {
      ensureReadyMock.mockRejectedValueOnce(new Error("Runtime download unavailable"));
      render(<PlaygroundMain {...defaultProps} />);
      type("pwd"); await submit();
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue("pwd");
      expect(screen.queryByTestId("local-harness-trust-dialog")).not.toBeInTheDocument();
    });

    it("does not offer a cloud target for the local client", () => {
      mockLocalHarness.state.hostedAvailable = null;
      mockLocalHarness.state.phase = "loading";
      render(<PlaygroundMain {...defaultProps} />);
      expect(chipData()).toMatchObject({ hostedAvailable: false });
    });
  });

  describe("automatic readiness", () => {
    it("repairs an authorized client with a custom folder without replacing it or sending its draft", async () => {
      let finish!: () => void;
      ensureReadyMock.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({}); }));
      const state = mockLocalHarness.state;
      const { availability } = state;
      state.availability = {
        ...(availability as object),
        platform: "win32",
        preferredVenue: "local",
        status: "ownership-unprovable",
        setupAvailable: true,
      };
      state.workspace = { workspaceGrantId: "custom-folder", displayRoot: "C:/code/custom" };
      try {
        render(<PlaygroundMain {...defaultProps} />);
        type("keep my draft");
        fireEvent.click(screen.getByRole("button", { name: "Set up" }));
        expect(ensureReadyMock).toHaveBeenCalledWith("project-1", false, undefined, undefined, "claude-code", undefined, undefined);
        expect(screen.getByText("Preparing Claude Code on this machine…")).toBeInTheDocument();
        await act(async () => { finish(); });
        expect(mockLocalHarness.state.refresh).toHaveBeenCalled();
        expect(state.chooseWorkspace).not.toHaveBeenCalled();
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("chat-input-field")).toHaveValue("keep my draft");
      } finally {
        state.availability = availability;
      }
    });
    it.each([
      { entry: "chip", changed: false },
      { entry: "composer", changed: false },
      { entry: "chip", changed: true },
    ])("handles first-time setup from the $entry (terms changed: $changed)", async ({ entry, changed }) => {
      const state = mockLocalHarness.state;
      const { availability, requestedTarget, workspace } = state;
      const errorToast = vi.spyOn(toast, "error");
      const conflict = "Couldn't finish local setup because the approval details changed. Review them and allow setup again.";
      if (changed) ensureReadyMock.mockRejectedValueOnce(new Error(conflict));
      const chosen = { workspaceGrantId: "ws_chosen", displayRoot: "C:/code/qa" };
      state.chooseWorkspace.mockImplementationOnce(async () => {
        state.workspace = chosen;
        return { ok: true, workspace: chosen };
      });
      state.requestedTarget = null;
      state.availability = {
        ...(availability as object),
        platform: "win32",
        status: "ownership-unprovable",
        available: false,
        preferredVenue: "hosted",
        setupAvailable: true,
      };
      const openSetup = () => {
        if (entry === "chip") {
          act(() => chipData()?.onOpenDetails());
        } else {
          fireEvent.click(screen.getByRole("button", { name: "Set up" }));
        }
      };
      try {
        const { rerender } = render(<PlaygroundMain {...defaultProps} />);
        type("keep my draft");
        openSetup();
        expect(screen.getByTestId("local-harness-trust-dialog")).toBeInTheDocument();
        expect(screen.getByText(/can read and change any files your account can access/)).toBeInTheDocument();
        expect(screen.getByText(/With Tool Approval on/)).toBeInTheDocument();
        expect(screen.getByText(/Usage is billed through MCPJam credits/)).toBeInTheDocument();
        expect(ensureReadyMock).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(ensureReadyMock).not.toHaveBeenCalled();

        openSetup();
        fireEvent.click(screen.getByRole("button", { name: "Change…" }));
        fireEvent.change(screen.getByTestId("local-harness-trust-path"), {
          target: { value: chosen.displayRoot },
        });
        fireEvent.click(screen.getByRole("button", { name: "Use" }));
        await waitFor(() =>
          expect(state.chooseWorkspace).toHaveBeenCalledWith({ path: chosen.displayRoot }),
        );
        rerender(<PlaygroundMain {...defaultProps} />);
        expect(screen.getByTestId("local-harness-trust-folder")).toHaveTextContent(chosen.displayRoot);
        fireEvent.click(screen.getByRole("button", { name: "Install & allow" }));
        await waitFor(() =>
          expect(ensureReadyMock).toHaveBeenCalledWith(expect.any(String), true, expect.any(AbortSignal), undefined, "claude-code", chosen.workspaceGrantId, {
            machineId: "mach_1",
            packVersion: "3.4.0",
            treeDigest: "sha256:" + "a".repeat(64),
            permissionProfile: "workspace-edits",
            policyVersion: "policy-1",
          }),
        );
        await waitFor(() => expect(mockLocalHarness.state.refresh).toHaveBeenCalled());
        if (changed) {
          expect(errorToast).toHaveBeenCalledWith(conflict);
          expect(track).not.toHaveBeenCalledWith("local_harness_consent_granted", expect.anything());
          openSetup();
          expect(screen.getByTestId("local-harness-trust-dialog")).toBeInTheDocument();
        } else {
          expect(track).toHaveBeenCalledWith("local_harness_consent_granted", { trigger: "chip", cold: true });
        }
        expect(mockLocalHarness.state.startInstall).not.toHaveBeenCalled();
        expect(mockLocalHarness.state.authorize).not.toHaveBeenCalled();
        expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
        expect(screen.getByTestId("chat-input-field")).toHaveValue("keep my draft");
      } finally {
        errorToast.mockRestore();
        state.availability = availability;
        state.requestedTarget = requestedTarget;
        state.workspace = workspace;
      }
    });
    it("repairs and renews the previewed harness", async () => {
      // A Codex host's Set up and Send must reach Codex's own readiness:
      // Claude Code's would store a consent the Codex transport never reads.
      previewHost("codex");
      const state = mockLocalHarness.state as Record<string, unknown>;
      state.harnessId = "codex";
      state.harnessName = "Codex";
      try {
        render(<PlaygroundMain {...defaultProps} />);
        fireEvent.click(screen.getByRole("button", { name: "Set up" }));
        await waitFor(() =>
          expect(ensureReadyMock).toHaveBeenCalledWith(expect.any(String), false, undefined, undefined, "codex", undefined, undefined),
        );
        await waitFor(() => expect(screen.getByRole("button", { name: "Set up" })).toBeInTheDocument());
        type("pwd"); await submit();
        expect(ensureReadyMock).toHaveBeenLastCalledWith(expect.any(String), false, undefined, undefined, "codex", undefined, undefined);
      } finally {
        delete state.harnessId;
        delete state.harnessName;
      }
    });
    it("renews readiness and sends without another setup dialog", async () => {
      render(<PlaygroundMain {...defaultProps} />);
      type("pwd"); await submit();
      expect(ensureReadyMock).toHaveBeenCalledOnce();
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledOnce();
      expect(screen.queryByTestId("local-harness-trust-dialog")).not.toBeInTheDocument();
      expect(mockLocalHarness.state.captureApproval).not.toHaveBeenCalled();
    });
    it("retries readiness on the next Send after a recoverable failure", async () => {
      ensureReadyMock.mockRejectedValueOnce(new Error("offline"));
      render(<PlaygroundMain {...defaultProps} />);
      type("pwd"); await submit();
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      await submit();
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledOnce();
    });
  });

  describe("the composer notice", () => {
    it("blocks sending and offers re-authorization after local folder consent is revoked", () => {
      const state = mockLocalHarness.state;
      const originalAvailability = state.availability;
      state.availability = { ...(originalAvailability as object), preferredVenue: "hosted", setupAvailable: true, consentRevoked: true };
      state.requestedTarget = null;
      try {
        render(<PlaygroundMain {...defaultProps} />);
        expect(screen.getByText("Local folder consent was revoked.")).toBeVisible();
        expect(capturedChatSessionOptions.localHarnessExecution.consentRevoked).toBe(true);
        expect(ensureReadyMock).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Re-authorize" }));
        expect(screen.getByRole("dialog")).toBeVisible();
      } finally {
        state.availability = originalAvailability;
      }
    });

    it("reports progress during setup", () => {
      mockLocalHarness.state.phase = "installing";
      mockLocalHarness.state.runtimeStatus = {
        state: "downloading",
        packVersion: "3.4.0",
        percent: 42,
      };
      render(<PlaygroundMain {...defaultProps} />);
      expect(
        screen.getByTestId("local-harness-composer-notice"),
      ).toHaveTextContent("Setting up Claude Code · 42%");
    });

    it("says Verifying when there is no fraction to report", () => {
      mockLocalHarness.state.phase = "installing";
      mockLocalHarness.state.runtimeStatus = {
        state: "verifying",
        packVersion: "3.4.0",
      };
      render(<PlaygroundMain {...defaultProps} />);
      expect(
        screen.getByTestId("local-harness-composer-notice"),
      ).toHaveTextContent("Verifying…");
    });

    it("retries readiness without asking for authorization again", async () => {
      mockLocalHarness.state.phase = "failed";
      mockLocalHarness.state.reason = "Couldn't download the runtime.";
      render(<PlaygroundMain {...defaultProps} />);
      expect(
        screen.getByTestId("local-harness-composer-notice"),
      ).toHaveTextContent("Couldn't download the runtime.");
      expect(mockLocalHarness.state.startInstall).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(ensureReadyMock).toHaveBeenCalled());
      expect(screen.queryByTestId("local-harness-trust-dialog")).not.toBeInTheDocument();
    });

    it("names an interrupted attempt as recoverable", () => {
      mockLocalHarness.state.phase = "interrupted";
      render(<PlaygroundMain {...defaultProps} />);
      expect(
        screen.getByTestId("local-harness-composer-notice"),
      ).toHaveTextContent("Setup was interrupted. Retry to continue.");
    });

    it("says to press Send again after a cold install completes", async () => {
      mockLocalHarness.state.phase = "installing";
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      mockLocalHarness.state.phase = "needs-consent";
      await act(async () => {
        rerender(<PlaygroundMain {...defaultProps} />);
      });
      expect(
        screen.getByTestId("local-harness-ready-notice"),
      ).toHaveTextContent("Ready — press Send to continue.");
    });
  });

  describe("Send", () => {
    it("blocks dispatch of a ready Windows target with a matching grant when ownership is unproven", async () => {
      localControllerArgs.useRealController = true;
      ensureReadyMock.mockRejectedValue(new Error("Process ownership could not be verified"));
      const digest = "sha256:" + "a".repeat(64);
      const runtime = { runtimeId: "rt_1", adapterVersion: "1", packVersion: "3.4.0", digest };
      const terms = { machineId: "mach_1", permissionProfile: "workspace-edits", policyVersion: "policy-1" } as const;
      const target = {
        kind: "local-native",
        harnessId: "claude-code",
        workspaceGrantId: "custom-folder",
        runtimeId: runtime.runtimeId,
        ...terms,
      } as const;
      persistLocalHarnessConsent("project-1", {
        grantId: "grant_1",
        token: "",
        serverAuthorized: true,
        target,
        runtime,
        workspaceDisplayRoot: "C:/code/custom",
        grantedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      autoConsentMocks.fetch.mockResolvedValue({
        ok: true,
        availability: {
          ...terms,
          platform: "win32",
          status: "ownership-unprovable",
          available: false,
          message: "Process ownership could not be verified",
          preferredVenue: "local",
          setupAvailable: true,
          hostedAvailable: false,
          expectedPack: { packVersion: runtime.packVersion, treeDigest: digest },
          runtimeStatus: { state: "ready", runtimeRoot: "C:/runtime", packVersion: runtime.packVersion, digest },
          suggestedWorkspace: null,
        },
      });
      render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => expect(localControllerArgs.current?.phase).toBe("unavailable"));
      expect(localControllerArgs.current?.requestedTarget).toBe("local-native");
      expect(localControllerArgs.current?.runtimeStatus?.state).toBe("ready");
      expect(localControllerArgs.current?.consent?.target).toEqual(target);
      expect(localControllerArgs.current?.resolveSendTarget()).toBeNull();
      expect(mockChatInputProps.mock.calls.at(-1)?.[0]).toMatchObject({ submitDisabled: true });

      ensureReadyMock.mockClear();
      type("keep this draft");
      await submit();
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      // Focusing the field can trigger the controller's background renewal.
      // A send would make a separate call without the renewal signal.
      for (const call of ensureReadyMock.mock.calls) {
        expect(call).toEqual(["project-1", false, expect.any(AbortSignal), undefined, "claude-code"]);
      }
      expect(screen.getByTestId("chat-input-field")).toHaveValue("keep this draft");
    });

    it("is NOT disabled for missing consent — that is how setup starts", () => {
      // Both Enter and the button are refused by `submitDisabled` before
      // `onSubmit` runs, so disabling here would make first-send setup
      // unreachable.
      render(<PlaygroundMain {...defaultProps} />);
      type("pwd");
      const props = mockChatInputProps.mock.calls.at(-1)?.[0] as {
        submitDisabled?: boolean;
      };
      expect(props.submitDisabled).toBeFalsy();
    });

    it.each(["needs-consent", "needs-workspace"])(
      "keeps the draft and starts no cloud turn when local setup is %s",
      async (phase) => {
        mockLocalHarness.state.requestedTarget = "hosted";
        mockLocalHarness.state.phase = phase;
        render(<PlaygroundMain {...defaultProps} />);
        type("keep this draft");
        await submit();
        expect(ensureReadyMock).not.toHaveBeenCalled();
        expect(screen.getByRole("textbox")).toHaveValue("keep this draft");
        expect(mockLocalHarness.state.resolveSendTarget).not.toHaveBeenCalled();
      },
    );

    it("IS disabled while setup is running", () => {
      mockLocalHarness.state.phase = "installing";
      render(<PlaygroundMain {...defaultProps} />);
      const props = mockChatInputProps.mock.calls.at(-1)?.[0] as {
        submitDisabled?: boolean;
      };
      expect(props.submitDisabled).toBe(true);
    });

    it("IS disabled, with an explanation, when this machine cannot run it", () => {
      mockLocalHarness.state.phase = "unavailable";
      mockLocalHarness.state.reason = "win32 has no local harness runtime";
      render(<PlaygroundMain {...defaultProps} />);
      const props = mockChatInputProps.mock.calls.at(-1)?.[0] as {
        submitDisabled?: boolean;
      };
      expect(props.submitDisabled).toBe(true);
      // A disabled Send with no reason on screen is the failure this pairs
      // against.
      expect(
        screen.getByTestId("local-harness-composer-notice"),
      ).toHaveTextContent("win32 has no local harness runtime");
    });

    it("sends straight through when everything is ready", async () => {
      mockLocalHarness.state.phase = "ready";
      render(<PlaygroundMain {...defaultProps} />);
      type("pwd");
      await submit();
      expect(
        screen.queryByTestId("local-harness-trust-dialog"),
      ).not.toBeInTheDocument();
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
      // Ready means no readiness round trip and no consent check with On.
      expect(ensureReadyMock).not.toHaveBeenCalled();
      expect(autoConsentMocks.fetch).not.toHaveBeenCalled();
    });
  });
  describe("Tool Approval off consent", () => {
    it("opens before Send, waits for consent, then sends once", async () => {
      mockUseChatSession.requireToolApproval = false;
      mockLocalHarness.state.phase = "ready";
      autoConsentMocks.fetch.mockResolvedValue({ ok: true, availability: { autoApproveAcknowledged: false } });
      render(<PlaygroundMain {...defaultProps} />);
      expect(screen.getByTestId("local-harness-auto-approve-dialog")).toBeInTheDocument();
      type("touch a marker"); await submit();
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Run without asking" }));
      await waitFor(() => expect(mockUseChatSession.sendMessage).toHaveBeenCalledOnce());
      expect(autoConsentMocks.acknowledge).toHaveBeenCalledOnce();
    });
    it("sends straight through once consent is known", async () => {
      mockUseChatSession.requireToolApproval = false;
      mockLocalHarness.state.phase = "ready";
      (mockLocalHarness.state.availability as any).autoApproveAcknowledged = true;
      render(<PlaygroundMain {...defaultProps} />);
      type("touch a marker"); await submit();
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledOnce();
      expect(ensureReadyMock).not.toHaveBeenCalled();
      expect(autoConsentMocks.fetch).not.toHaveBeenCalled();
      expect(screen.queryByTestId("local-harness-auto-approve-dialog")).not.toBeInTheDocument();
    });
    it("Cancel restores On and preserves the draft", async () => {
      mockUseChatSession.requireToolApproval = false;
      mockLocalHarness.state.phase = "ready";
      render(<PlaygroundMain {...defaultProps} />);
      type("keep this");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(mockUseChatSession.setRequireToolApproval).toHaveBeenCalledWith(true);
      expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
      expect(screen.getByTestId("chat-input-field")).toHaveValue("keep this");
    });
    it("opens again on the server's typed refusal", () => {
      mockUseChatSession.requireToolApproval = false;
      (mockLocalHarness.state.availability as any).autoApproveAcknowledged = true;
      mockUseChatSession.error = new Error('{"status":"auto-approve-consent-required"}') as any;
      mockLocalHarness.state.phase = "ready";
      render(<PlaygroundMain {...defaultProps} />);
      expect(screen.getByText("Run commands without asking?")).toBeInTheDocument();
    });
  });

  describe("after a save conflict", () => {
    it("keeps this machine for the user's own conversation that the conflict forked", async () => {
      mockCurrentUser.value = { _id: "user-1" };
      const session = {
        _id: "history-1",
        chatSessionId: "chat-session-1",
        userId: "user-1",
        version: 4,
        firstMessagePreview: "Hi",
        status: "active" as const,
        directVisibility: "private" as const,
        messageCount: 2,
        startedAt: 1,
        lastActivityAt: 1,
        isPinned: false,
        manualUnread: false,
        isUnread: false,
        messagesBlobUrl: "https://storage.test/own",
        resumeConfig: {},
      };
      mockGetChatHistoryDetail.mockResolvedValue({
        ok: true,
        session,
        widgetSnapshots: [],
      });
      mockUseChatSession.messages = [
        {
          id: "reply",
          role: "assistant",
          parts: [{ type: "text", text: "Hi" }],
        },
      ] as any;
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() =>
        expect(
          usePlaygroundChatHistoryBridgeStore.getState().bridge,
        ).not.toBeNull(),
      );
      await act(async () => {
        await usePlaygroundChatHistoryBridgeStore
          .getState()
          .bridge?.onSelectThread(session as any);
      });
      expect(localControllerArgs.last).toMatchObject({ inScope: true });

      // Another writer saved first: this turn's receipt is a conflict.
      mockUseChatSession.resumedVersion = 4 as any;
      mockUseChatSession.status = "streaming";
      rerender(<PlaygroundMain {...defaultProps} />);
      mockUseChatSession.consumePersistReceipt.mockReturnValueOnce({
        outcome: "conflict",
        chatSessionId: session.chatSessionId,
        currentVersion: 5,
        turnId: "losing-turn",
      } as any);
      mockUseChatSession.status = "ready";
      rerender(<PlaygroundMain {...defaultProps} />);
      await waitFor(() =>
        expect(mockUseChatSession.detachToLocalFork).toHaveBeenCalled(),
      );

      // The fork is this user's own new conversation, not another member's replay.
      expect(localControllerArgs.last).toMatchObject({ inScope: true });
      expect(chipData()).toBeDefined();
    });
  });

});
