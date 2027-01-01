import { useEffect, useState } from "react";
import type { UIMessage } from "ai";
/** Saved-client comparison wiring and mode transitions. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlaygroundMain } from "../PlaygroundMain";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { setHostedModeForTest } from "@/test/mocks/hosted-mode";
import { useSignOutStore } from "@/stores/sign-out-store";
import { GUEST_LOCKED_MODEL_REASON } from "@/components/chat-v2/shared/available-models";
import { usePlaygroundChatHistoryBridgeStore } from "@/components/playground/playground-chat-history-bridge";
import { invalidateChatHistoryPrefetch } from "@/components/chat-v2/history/chat-history-prefetch";
import { getChatHistoryDetail } from "@/lib/apis/web/chat-history-api";
import { useHostContextStore } from "@/stores/client-context-store";
import type { HostDetail } from "@/hooks/useClients";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { savePreviewedHostId } from "@/lib/previewed-client-storage";
import { usePluginOnboardingIntentStore } from "@/lib/plugin-onboarding-intent";

/** The Playground's handle, as PlaygroundCenter passes it. */
const PLAYGROUND_DEVTOOLS = createPlaygroundTools(
  "playground",
  PLAYGROUND_TOOL_VIEWS,
);

vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => false };
});

const mockMultiModelPlaygroundCard = vi.fn();
const mockLaneDispose = vi.fn();
const cardReadiness = vi.hoisted(() => ({ ready: true }));
const extensionFormFixture = vi.hoisted(() => ({ enabled: false, ownerAvailable: true, actor: "actor" }));

vi.mock("lucide-react", async (importOriginal) => ({
  // Spread the real icon set so a newly-rendered icon (e.g. Columns2) never
  // breaks the whole suite; the explicit stubs below stay as overrides.
  ...(await importOriginal<typeof import("lucide-react")>()),
  ArrowDown: () => <span />,
  ArrowUp: () => <span />,
  Braces: () => <span />,
  Loader2: () => <span />,
  Smartphone: () => <span />,
  Tablet: () => <span />,
  Monitor: () => <span />,
  Trash2: () => <span />,
  Sun: () => <span />,
  Moon: () => <span />,
  Globe: () => <span />,
  Clock: () => <span />,
  Shield: () => <span />,
  MousePointer2: () => <span />,
  Hand: () => <span />,
  Settings2: () => <span />,
  Eye: () => <span />,
  Pencil: () => <span />,
  AlignLeft: () => <span />,
  Copy: () => <span />,
  Check: () => <span />,
  Undo2: () => <span />,
  Redo2: () => <span />,
  Maximize2: () => <span />,
  Minimize2: () => <span />,
  ChevronRight: () => <span />,
  ArrowLeft: () => <span />,
  Code2: () => <span />,
  MessageSquare: () => <span />,
  Server: () => <span />,
  X: () => <span />,
}));

vi.mock("@mcpjam/design-system/button", () => ({
  Button: ({ children, onClick, className, ...props }: any) => (
    <button onClick={onClick} className={className} {...props}>
      {children}
    </button>
  ),
}));

vi.mock("@mcpjam/design-system/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@mcpjam/design-system/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("@mcpjam/design-system/input", () => ({
  Input: (props: any) => <input {...props} />,
}));

vi.mock("@mcpjam/design-system/label", () => ({
  Label: ({ children, ...props }: any) => <label {...props}>{children}</label>,
}));

vi.mock("@/lib/mcp-ui/mcp-apps-utils", () => ({
  UIType: {
    OPENAI_SDK: "openai-apps",
    MCP_APPS: "mcp-apps",
    OPENAI_SDK_AND_MCP_APPS: "both",
  },
}));

// Project Environments (Phase 2) is flag-gated; default OFF so every existing
// multi-host assertion keeps exercising the unchanged host path.
const {
  environmentsFlag,
  environmentPreviewFixture,
  environmentPreviewLoading,
} = vi.hoisted(() => ({
  environmentsFlag: { value: false as boolean | undefined },
  environmentPreviewFixture: { value: null as unknown },
  // Separate from the body on purpose: a live EDIT of the SELECTED
  // environment refetches while KEEPING the previous body on screen, so
  // "loading" and "has a preview" are simultaneously true and the fixture
  // has to be able to express that pair.
  environmentPreviewLoading: { value: false },
}));
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: vi.fn() }),
  useFeatureFlagEnabled: (flag: string) =>
    flag === "project-environments-enabled" ? environmentsFlag.value : flag === "plugin-extensions-enabled" ? extensionFormFixture.enabled : false,
}));
// The preview is a network read (`/api/web/environments/:id/preview`); the
// fixture stands in for the resolver so the test drives what the environment
// resolves to.
vi.mock("@/hooks/use-environment-preview", () => ({
  useEnvironmentPreview: (
    projectId: string | null,
    environmentId: string | null
  ) => ({
    preview:
      projectId && environmentId ? environmentPreviewFixture.value : null,
    isLoading: environmentPreviewLoading.value,
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

vi.mock("@/lib/PosthogUtils", () => ({
  detectEnvironment: () => "test",
  detectPlatform: () => "web",
  standardEventProps: () => ({}),
}));

// `setting` is the MEMBER's stored answer, the one `useBrowserToolIds` reads
// from `hosts:getLocalBrowserSettings` (see the convex mock below). A guest
// never reaches that query, so guest rows drive the host config's
// `localBrowserEnabled` instead.
const browserFixture = vi.hoisted(() => ({
  guest: false,
  granted: false,
  setting: null as boolean | null,
}));
vi.mock("@/hooks/use-is-member-actor", () => ({
  useIsMemberActor: () => !browserFixture.guest,
}));
const browserConsent = vi.hoisted(() => () => ({
  status: browserFixture.granted ? "granted" : "absent",
  granted: browserFixture.granted,
  token: browserFixture.granted ? "device-consent" : null,
  grant: async () => true,
  revoke: async () => {},
}));
vi.mock("@/hooks/useBrowserEngine", () => ({
  useBrowserEngine: () => ({
    engine: "local", selectedEngine: "local", localAvailable: true,
    consent: browserConsent(),
  }),
}));
// The same store the engine hook reads — `useBrowserToolIds` subscribes to it
// directly, and the two must not be able to disagree about one device grant.
vi.mock("@/hooks/useLocalBrowserConsent", () => ({
  useLocalBrowserConsent: () => browserConsent(),
}));
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    signUp: vi.fn(),
    user: browserFixture.guest ? null : { id: "u1" },
    isLoading: false,
  }),
}));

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

vi.mock("convex/react", () => ({
  // useChatSession resolves the Convex client to submit elicitation answers
  // straight to the rendezvous table (the blocked replica isn't addressable).
  useConvex: () => ({ mutation: vi.fn().mockResolvedValue({ ok: true }) }),
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQuery: (name: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (name === "users:getCurrentUser" && extensionFormFixture.enabled) return extensionFormFixture.ownerAvailable ? { _id: extensionFormFixture.actor } : undefined;
    // Shaped like the real query: an object whose `enabled` is null when the
    // member has stored nothing. Returning a bare null would read as "still
    // loading" and mask what these tests are asserting.
    if (name === "hosts:getLocalBrowserSettings")
      return { enabled: browserFixture.setting };
    return null;
  },
  useMutation: () => () => Promise.resolve(),
  // COMP-14: useComputerAttachmentUpload pulls in useMintTerminalToken (a
  // Convex action). The flag mock keeps the flow inert; this keeps it mountable.
  useAction: () => () => Promise.resolve({ token: "test-token" }),
}));

// Comparison setup is project-admin only; default to an admin so the lineup
// test exercises it. The member case opts out explicitly.
const clientsRoleFixture = vi.hoisted(() => ({
  value: { canManage: true, isLoading: false },
}));
vi.mock("@/hooks/useProjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useProjects")>()),
  useCanManageProjectClients: () => clientsRoleFixture.value,
}));

vi.mock("@/hooks/usePluginExtensionsAccess", () => ({
  usePluginExtensionsAccess: () => ({ enabled: extensionFormFixture.enabled, status: "ready" }),
}));
vi.mock("@/components/host-workspace/ExtensionWorkspaceProvider", async original => ({
  ...await original<typeof import("@/components/host-workspace/ExtensionWorkspaceProvider")>(),
  useExtensionRegistration: () => extensionFormFixture.enabled,
  useExtensionOwners: () => ({ global: extensionFormFixture.enabled ? { scope: { projectId: "project", hostId: "h-A", threadId: "global", pluginWorkspace: { version: 1, workspaceId: 'playground:["actor","project","h-A","global"]' } }, contextReferences: [], contextAttachments: [] } : null, chat: null }),
}));
vi.mock("@/components/elicitation/OwnedPluginFormHost", () => ({
  ChatPluginFormHosts: () => null,
  OwnedPluginFormHost: ({ projectId, workspaceId }: { projectId: string; workspaceId: string }) => <output data-testid="global-owned-form-host">{JSON.stringify({ projectId, workspaceId })}</output>,
}));

const projectServersFixture = vi.hoisted(() => ({
  byName: new Map<string, string>(),
}));
vi.mock("@/hooks/useViews", () => ({
  useProjectServers: () => ({
    serversByName: projectServersFixture.byName,
    serversById: new Map(),
  }),
}));

vi.mock("@/lib/apis/web/chat-history-api", () => ({
  getChatHistoryDetail: vi.fn(),
  getChatHistoryState: vi.fn(),
  chatHistoryAction: vi.fn().mockResolvedValue({ ok: true }),
}));

// `useChatSession` is shared with single-host tests; we don't need it
// to do anything beyond return the standard mock object.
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
    id: "openai/gpt-5-mini",
    name: "GPT-4o",
    provider: "openai",
    contextWindow: 8192,
    maxOutputTokens: 4096,
    supportsTools: true,
    supportsVision: false,
    supportsStreaming: true,
  },
  setSelectedModel: vi.fn(),
  selectedModelIds: [],
  setSelectedModelIds: vi.fn(),
  multiModelEnabled: false,
  setMultiModelEnabled: vi.fn(),
  // The root session's catalog before its harness filter; the mock has no
  // filter, so it is the same list (and follows per-test overrides).
  get catalogModels() {
    return this.availableModels;
  },
  availableModels: [
    {
      id: "openai/gpt-5-mini",
      name: "GPT-4o",
      provider: "openai",
    },
    {
      id: "anthropic/claude-sonnet-4.5",
      name: "Claude Sonnet 4.5",
      provider: "anthropic",
    },
  ],
  isAuthLoading: false,
  systemPrompt: "GLOBAL_SYSTEM_PROMPT",
  setSystemPrompt: vi.fn(),
  temperature: 0.42,
  setTemperature: vi.fn(),
  toolsMetadata: {},
  toolServerMap: {},
  tokenUsage: null,
  resetChat: vi.fn(),
  loadChatSession: vi.fn(async () => undefined),
  recoverStoppedChat: vi.fn(async () => false),
  syncResumedVersion: vi.fn(),
  resumedVersion: null,
  consumePersistReceipt: vi.fn(() => null),
  consumeTurnAborted: vi.fn(() => false),
  detachToLocalFork: vi.fn(async () => ({ chatSessionId: "forked-session" })),
  restoredToolRenderOverrides: {},
  chatSessionId: "chat-session-1",
  startChatWithMessages: vi.fn(),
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

vi.mock("use-stick-to-bottom", () => {
  const StickToBottomComponent = ({ children }: any) => <div>{children}</div>;
  StickToBottomComponent.Content = ({ children }: any) => <div>{children}</div>;
  return {
    StickToBottom: StickToBottomComponent,
    useStickToBottomContext: () => ({
      isAtBottom: true,
      scrollToBottom: vi.fn(),
    }),
  };
});

vi.mock("@/components/chat-v2/thread", () => ({
  Thread: () => <div />,
}));

// Capture-mock so submit/stop routing tests can drive the composer's
// `onSubmit` and `stop` props directly. `mockChatInput.mock.calls.at(-1)[0]`
// gives the most-recent props.
const mockChatInput = vi.fn();
vi.mock("@/components/chat-v2/chat-input", () => ({
  ChatInput: (props: any) => {
    mockChatInput(props);
    return <div data-testid="chat-input" />;
  },
}));

vi.mock("@/components/chat-v2/error", () => ({
  ErrorBox: () => <div />,
}));

vi.mock("@/components/evals/trace-viewer", () => ({
  TraceViewer: () => <div />,
}));

vi.mock("@/components/evals/trace-view-mode-tabs", () => ({
  TraceViewModeTabs: () => <div />,
  ChatTraceViewModeHeaderBar: () => <div />,
}));

// The mock captures props per render so we can assert the card received
// the right `compareId`, `hostSnapshot`, `executionConfig`, etc.
vi.mock("@/components/ui-playground/multi-model-playground-card", () => ({
  MultiModelPlaygroundCard: (props: any) => {
    const [draft, setDraft] = useState("");
    useEffect(() => () => mockLaneDispose(props.compareId), []);
    useEffect(() => {
      props.onSendReadinessChange?.(
        `${props.compareKind}:${props.compareId}`,
        cardReadiness.ready,
      );
    }, [
      props.onSendReadinessChange,
      props.compareKind,
      props.compareId,
      cardReadiness.ready,
    ]);
    mockMultiModelPlaygroundCard(props);
    return (
      <div
        data-testid="multi-host-card"
        className={props.className}
        data-compare-id={props.compareId}
        data-compare-kind={props.compareKind}
        data-host-style={props.hostStyle}
      >
        {props.compareLabel}
        <input aria-label={`draft-${props.compareId}`} value={draft} onChange={(event) => setDraft(event.target.value)} />
      </div>
    );
  },
}));

vi.mock(
  "@/components/chat-v2/chat-input/dialogs/confirm-chat-reset-dialog",
  () => ({
    ConfirmChatResetDialog: () => null,
  })
);

vi.mock("@/components/chat-v2/fullscreen-chat-overlay", () => ({
  FullscreenChatOverlay: () => <div />,
}));

vi.mock("@/components/chat-v2/mcpjam-free-models-prompt", () => ({
  MCPJamFreeModelsPrompt: () => <div />,
}));

vi.mock("../SafeAreaEditor", () => ({
  SafeAreaEditor: () => <div />,
}));

vi.mock("../playground-helpers", () => ({
  createDeterministicToolMessages: vi.fn().mockReturnValue({ messages: [] }),
}));

const mockPreferencesState = {
  themeMode: "light",
  themePreset: "soft-pop",
  hostStyle: "claude",
  hostCapabilitiesOverride: undefined,
  chatUiOverride: undefined,
  setThemeMode: vi.fn(),
  setHostStyle: vi.fn(),
};

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: any) =>
    selector ? selector(mockPreferencesState) : mockPreferencesState,
}));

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

vi.mock("@/components/shared/ClientContextHeader", () => ({
  ClientContextHeader: () => <div />,
  PRESET_DEVICE_CONFIGS: {
    mobile: { width: 375, height: 667, label: "Phone", icon: () => null },
    tablet: { width: 768, height: 1024, label: "Tablet", icon: () => null },
    desktop: { width: 1280, height: 800, label: "Desktop", icon: () => null },
  },
}));

// Capture the props the parent threads into the picker so we can assert
// that:
//   - After Blocker 1 (lift state ownership), the picker receives the
//     SAME `selectedHostIds` array as the grid uses, plus setters.
//   - After Blocker 2 (project-id alignment), the `projectId` prop
//     matches the project id used for `usePersistedHost` (the grid's
//     storage scope).
vi.mock("@/stores/traffic-log-store", () => ({
  useTrafficLogStore: (selector: any) => {
    const state = { clear: vi.fn() };
    return selector ? selector(state) : state;
  },
}));

const mockSharedAppState = {
  servers: {
    "test-server": { connectionStatus: "connected" },
  } as Record<string, { connectionStatus: string }>,
  projects: {},
  activeProjectId: "default",
};

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => mockSharedAppState,
}));

vi.mock("@/components/chat-v2/shared/chat-helpers", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/components/chat-v2/shared/chat-helpers")
  >();
  return {
    ...actual,
    formatErrorMessage: (error: any) =>
      error ? { message: error.message || "Error", details: null } : null,
    STARTER_PROMPTS: [],
  };
});

vi.mock("@/lib/utils", () => ({
  cn: (...args: any[]) => args.filter(Boolean).join(" "),
}));

// --- Multi-host stack: drive the test fixture from a mutable object. ---

const multiHostFixture = {
  multiHostEnabled: true,
  loading: false,
  selectedHostIds: [] as string[],
  panes: undefined as
    | {
        paneId: string;
        target:
          | { kind: "host"; hostId: string }
          | { kind: "environment"; environmentId: string };
        pickedSelection?: unknown;
        serverIds?: string[] | null;
      }[]
    | undefined,
  hostList: [] as { hostId: string; name: string }[],
  hosts: {} as Record<string, HostDetail>,
};

const previewedHostFixture = { resolve: false };

// Track the project id `PlaygroundMain` passes to `useComparePanes`
// (a.k.a. `multiHostProjectId`). After Blocker 2 (project-id alignment)
// the picker must receive the SAME id; we assert both reads.
const usePersistedHostProjectIds: (string | null)[] = [];
const mockSetSelectedHostIds = vi.fn();
const mockSetMultiHostEnabled = vi.fn();
const mockRestorePanes = vi.fn();
const mockSetPaneTarget = vi.fn();
const mockEnsureProjectClient = vi.hoisted(() => vi.fn());
const mockHostMutations = vi.hoisted(() => ({
  ensureProjectClient: mockEnsureProjectClient,
  updateHost: vi.fn(),
  deleteHost: vi.fn(),
  duplicateHost: vi.fn(),
}));

// Local Claude Code execution, forced ON so the per-column wiring is
// observable. Left to the real controller this would settle to "unavailable"
// under jsdom, every column would read `requested: false`, and a test asserting
// that would pass just as happily with the bug in place.
const localHarnessFixture = vi.hoisted(() => ({
  requestedTarget: "local-native" as string | null,
}));
const autoApproveConsent = vi.hoisted(() => ({
  availability: vi.fn(),
  acknowledge: vi.fn(),
}));
vi.mock("@/lib/local-harness-consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/local-harness-consent")>()),
  fetchLocalHarnessAvailability: autoApproveConsent.availability,
  acknowledgeLocalAutoApprove: autoApproveConsent.acknowledge,
}));
vi.mock("@/hooks/useLocalHarnessTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useLocalHarnessTarget")>()),
  // ONLY `requestedTarget` is meaningful here — it is what the per-column
  // derivation reads, and it is what these tests assert on. The rest is filler
  // to satisfy the shape. `needs-consent` rather than `ready` because `ready`
  // means a verified runtime AND a live grant, and `consent: null` below would
  // make that an impossible state for anyone who later renders the dialog from
  // this file.
  useLocalHarnessController: () => ({
    requestedTarget: localHarnessFixture.requestedTarget,
    effectiveTarget: "hosted",
    phase: "needs-consent",
    reason: null,
    availability: null,
    loading: false,
    availabilityError: null,
    runtimeStatus: { state: "ready", packVersion: "3.4.0" },
    statusFetchFailed: false,
    consent: null,
    workspace: { workspaceGrantId: "ws_1", displayRoot: "~/code/project" },
    pendingApproval: null,
    hostedAvailable: false,
    select: vi.fn(),
    refresh: vi.fn(),
    chooseWorkspace: vi.fn(),
    adoptWorkspace: vi.fn(),
    captureApproval: vi.fn(),
    cancelApproval: vi.fn(),
    startInstall: vi.fn(),
    authorize: vi.fn(),
    revoke: vi.fn(),
    resolveSendTarget: vi.fn(() => null),
  }),
  useLocalHarnessRunsHere: () => false,
}));

vi.mock("@/hooks/use-compare-panes", () => ({
  useComparePanes: (projectId: string | null) => {
    usePersistedHostProjectIds.push(projectId);
    return {
      // A test can give panes their own ids; by default each client's pane
      // is keyed by its id, as a migrated v1 lineup is.
      panes:
        multiHostFixture.panes ??
        multiHostFixture.selectedHostIds.map((hostId) => ({
          paneId: hostId,
          target: { kind: "host", hostId },
        })),
      selectedHostIds: multiHostFixture.selectedHostIds,
      setSelectedHostIds: mockSetSelectedHostIds,
      restorePanes: mockRestorePanes,
      setPaneOverrides: vi.fn(),
      setPanePick: vi.fn(),
      setPaneTarget: mockSetPaneTarget,
      multiHostEnabled: multiHostFixture.multiHostEnabled,
      setMultiHostEnabled: mockSetMultiHostEnabled,
    };
  },
}));

vi.mock("@/hooks/use-playground-host-slots", () => ({
  usePlaygroundHostSlots: (
    _isAuthenticated: boolean,
    ids: (string | null | undefined)[]
  ) => {
    const resolve = (id: string | null | undefined) =>
      !multiHostFixture.loading && id ? multiHostFixture.hosts[id] ?? null : null;
    return [
      { host: resolve(ids[0]), isLoading: multiHostFixture.loading },
      { host: resolve(ids[1]), isLoading: multiHostFixture.loading },
      { host: resolve(ids[2]), isLoading: multiHostFixture.loading },
    ];
  },
}));

vi.mock("@/hooks/useClients", () => ({
  // Resolves only when a test opts in: most of this file is about the
  // compare lineup and wants no previewed host at all.
  useHost: ({ hostId }: { hostId: string | null }) => ({
    host:
      previewedHostFixture.resolve && hostId
        ? multiHostFixture.hosts[hostId] ?? null
        : null,
    isLoading: false,
  }),
  useHostList: () => ({
    hosts: multiHostFixture.hostList,
    isLoading: false,
  }),
  // Stable references, matching Convex's `useMutation`, which memoizes per
  // mutation.
  useHostMutations: () => mockHostMutations,
}));

function readPreviewedHostId(projectId = "default"): string | null {
  const raw = localStorage.getItem("mcp-previewed-host-id");
  if (!raw) return null;
  return (JSON.parse(raw) as Record<string, string | null>)[projectId] ?? null;
}

function makeHost(
  id: string,
  name: string,
  config: Partial<HostConfigDtoV2>
): HostDetail {
  return {
    hostId: id,
    name,
    config: {
      id: `${id}-config`,
      schemaVersion: 1,
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
      systemPrompt: "",
      temperature: 0.7,
      requireToolApproval: false,
      serverIds: [],
      optionalServerIds: [],
      connectionDefaults: { headers: {}, requestTimeout: 30000 },
      clientCapabilities: {},
      hostContext: {},
      ...config,
    } as HostConfigDtoV2,
  };
}

const claimLatestBroadcast = () => {
  const props = mockMultiModelPlaygroundCard.mock.calls
    .map(([cardProps]) => cardProps)
    .filter((cardProps) => cardProps.broadcastRequest)
    .slice(-2);
  act(() => {
    for (const cardProps of props) {
      cardProps.claimBroadcastDelivery(cardProps.broadcastRequest);
    }
  });
};

describe("PlaygroundMain — multi-host render path", () => {
  const defaultProps = {
    activeProjectId: "default",
    serverName: "test-server",
    pendingExecution: null,
    onExecutionInjected: vi.fn(),
    devtools: PLAYGROUND_DEVTOOLS,
  };

  it("refuses imported plugin setup in Compare without selecting or sending to a lane", async () => {
    mockSharedAppState.projects = { ...mockSharedAppState.projects, default: { ...mockSharedAppState.projects.default, sharedProjectId: "project" } };
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }, { hostId: "h-B", name: "Host B" }];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    usePluginOnboardingIntentStore.getState().request({
      projectId: "project", serverIds: ["saved-server"],
      pluginId: "plugin", pluginName: "Fixture", conversation: "new",
    });
    render(<PlaygroundMain {...defaultProps} />);
    expect(screen.getByTestId("playground-multi-host-compare-section")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Setup did not start in Compare.");
    expect(screen.getByRole("alert")).toHaveTextContent("Switch to a single chat");
    expect(usePluginOnboardingIntentStore.getState().intent).toBeNull();
    expect(mockSetMultiHostEnabled).not.toHaveBeenCalled();
    expect(mockUseChatSession.setMultiModelEnabled).not.toHaveBeenCalled();
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    expect(mockUseChatSession.startChatWithMessages).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    usePluginOnboardingIntentStore.getState().clear();
    previewedHostFixture.resolve = false;
    extensionFormFixture.enabled = false;
    extensionFormFixture.ownerAvailable = true;
    extensionFormFixture.actor = "actor";
    useSignOutStore.setState({ isSigningOut: false });
    mockPreferencesState.hostStyle = "claude";
    browserFixture.guest = false;
    browserFixture.granted = false;
    browserFixture.setting = null;
    vi.clearAllMocks();
    usePlaygroundChatHistoryBridgeStore.getState().setBridge(null);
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
      multiModelEnabled: false,
      selectedModelIds: [],
      chatSessionId: "chat-session-1",
      status: "ready",
      resumedVersion: null,
    });
    mockUseChatSession.consumePersistReceipt.mockReset().mockReturnValue(null);
    mockUseChatSession.startChatWithMessages.mockReset();
    mockMultiModelPlaygroundCard.mockClear();
    mockChatInput.mockClear();
    // Reset, not clear: `vi.clearAllMocks()` keeps a test's implementation.
    mockSetSelectedHostIds.mockReset();
    mockSetMultiHostEnabled.mockReset();
    mockEnsureProjectClient.mockResolvedValue({
      hostId: "h-mcpjam",
      created: false,
      comparison: null,
    });
    usePersistedHostProjectIds.length = 0;
    localStorage.clear();
    // Reset fixture defaults — individual tests opt in to deviations.
    multiHostFixture.multiHostEnabled = true;
    multiHostFixture.loading = false;
    multiHostFixture.selectedHostIds = [];
    multiHostFixture.panes = undefined;
    projectServersFixture.byName = new Map();
    multiHostFixture.hostList = [];
    multiHostFixture.hosts = {};
    localHarnessFixture.requestedTarget = "local-native";
    autoApproveConsent.availability.mockReset().mockResolvedValue({
      ok: true,
      availability: { preferredVenue: "hosted" },
    });
    autoApproveConsent.acknowledge.mockReset().mockResolvedValue(undefined);
    // Reset shared-app-state to the default project; the shared-project
    // test mutates this to force `convexProjectId !== activeProjectId`.
    mockSharedAppState.projects = {};
    mockSharedAppState.activeProjectId = "default";
    capturedChatSessionOptions = null;
    environmentsFlag.value = false;
    environmentPreviewFixture.value = null;
    environmentPreviewLoading.value = false;
    clientsRoleFixture.value = { canManage: true, isLoading: false };
  });

  it("waits for the eval recording session to load before sending its prompt", async () => {
    multiHostFixture.multiHostEnabled = false;
    localHarnessFixture.requestedTarget = null;
    let finishHydration!: (id: string) => void;
    mockUseChatSession.startChatWithMessages.mockReturnValue(
      new Promise<string>((resolve) => {
        finishHydration = resolve;
      }),
    );
    const onConsumed = vi.fn();
    const props = {
      ...defaultProps,
      enableMultiModelChat: false,
      autoRunInput: "Show products",
      evalChatHandoff: {
        id: "eval-live:case-1",
        messages: [],
        serverNames: ["test-server"],
        executionConfig: { modelId: "anthropic/claude-sonnet-4.5" },
      },
      onEvalChatHandoffConsumed: onConsumed,
    };
    const { rerender } = render(<PlaygroundMain {...props} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockUseChatSession.startChatWithMessages).toHaveBeenCalledTimes(1);
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    expect(onConsumed).not.toHaveBeenCalled();
    mockUseChatSession.chatSessionId = "recording-session";
    rerender(<PlaygroundMain {...props} />);
    await act(async () => {
      finishHydration("recording-session");
    });
    await waitFor(() =>
      expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1),
    );
    expect(mockUseChatSession.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Show products" }),
    );
    expect(onConsumed).toHaveBeenCalledWith("eval-live:case-1");
  });

  it("allows the same eval handoff to retry after hydration fails", async () => {
    multiHostFixture.multiHostEnabled = false;
    localHarnessFixture.requestedTarget = null;
    let failHydration!: (error: Error) => void;
    let finishRetry!: (id: string) => void;
    mockUseChatSession.startChatWithMessages
      .mockReturnValueOnce(
        new Promise<string>((_, reject) => {
          failHydration = reject;
        }),
      )
      .mockReturnValue(
        new Promise<string>((resolve) => {
          finishRetry = resolve;
        }),
      );
    const onConsumed = vi.fn();
    const props = {
      ...defaultProps,
      enableMultiModelChat: false,
      autoRunInput: "Show products",
      evalChatHandoff: {
        id: "eval-live:case-1",
        messages: [],
        serverNames: ["test-server"],
        executionConfig: { modelId: "anthropic/claude-sonnet-4.5" },
      },
      onEvalChatHandoffConsumed: onConsumed,
    };
    const { rerender } = render(<PlaygroundMain {...props} />);
    await act(async () => {
      failHydration(new Error("Couldn't hydrate the session"));
    });
    expect(onConsumed).not.toHaveBeenCalled();
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    rerender(
      <PlaygroundMain
        {...props}
        evalChatHandoff={{ ...props.evalChatHandoff }}
      />,
    );
    await waitFor(() =>
      expect(mockUseChatSession.startChatWithMessages).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      finishRetry("chat-session-1");
    });
    await waitFor(() =>
      expect(onConsumed).toHaveBeenCalledWith("eval-live:case-1"),
    );
    expect(mockUseChatSession.startChatWithMessages).toHaveBeenCalledTimes(2);
    expect(mockUseChatSession.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("ignores eval hydration after another chat session becomes active", async () => {
    multiHostFixture.multiHostEnabled = false;
    localHarnessFixture.requestedTarget = null;
    let finishHydration!: (id: string) => void;
    mockUseChatSession.startChatWithMessages.mockReturnValue(
      new Promise<string>((resolve) => {
        finishHydration = resolve;
      }),
    );
    const onConsumed = vi.fn();
    const props = {
      ...defaultProps,
      enableMultiModelChat: false,
      autoRunInput: "Show products",
      evalChatHandoff: {
        id: "eval-live:case-1",
        messages: [],
        serverNames: ["test-server"],
        executionConfig: { modelId: "anthropic/claude-sonnet-4.5" },
      },
      onEvalChatHandoffConsumed: onConsumed,
    };
    const { rerender } = render(<PlaygroundMain {...props} />);
    mockUseChatSession.chatSessionId = "another-session";
    rerender(<PlaygroundMain {...props} />);
    await act(async () => {
      finishHydration("recording-session");
    });
    expect(mockUseChatSession.startChatWithMessages).toHaveBeenCalledTimes(1);
    expect(onConsumed).not.toHaveBeenCalled();
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
  });

  it("keeps restoring comparison columns visible before their messages hydrate", () => {
    const a = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const b = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": a, "h-B": b };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    window.history.replaceState(
      {},
      "",
      "/playground?comparisonRecovery=recovery-test",
    );
    sessionStorage.setItem(
      "mcp-comparison-auth-v1:recovery-test",
      JSON.stringify({
        version: 1,
        id: "recovery-test",
        projectId: "local",
        multiModelEnabled: false,
        hostIds: ["h-A", "h-B"],
        selectedServers: [],
        modelSelections: null,
        clickedColumn: "h-A",
        continuationId: "c1",
        columns: ["h-A", "h-B"].map((compareId, order) => ({
          compareId,
          order,
          kind: "host",
          chatSessionId: "chat-" + compareId,
          hasMessages: true,
        })),
      }),
    );
    try {
      render(<PlaygroundMain {...defaultProps} />);
      expect(
        screen.getByTestId("playground-multi-host-compare-section"),
      ).toHaveAttribute("aria-hidden", "false");
    } finally {
      sessionStorage.clear();
      window.history.replaceState({}, "", "/");
    }
  });

  it("settles a restored host column whose host no longer exists", async () => {
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];
    multiHostFixture.hosts = { "h-A": makeHost("h-A", "Host A") };
    multiHostFixture.selectedHostIds = ["h-A", "h-gone"];
    window.history.replaceState({}, "", "/playground?comparisonRecovery=gone");
    const key = "mcp-comparison-auth-v1:gone";
    sessionStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        id: "gone",
        projectId: "local",
        multiModelEnabled: false,
        hostIds: ["h-A", "h-gone"],
        selectedServers: [],
        modelSelections: null,
        clickedColumn: "h-gone",
        continuationId: "c1",
        columns: [
          {
            compareId: "h-gone",
            order: 1,
            kind: "host",
            chatSessionId: "chat-gone",
            hasMessages: true,
          },
        ],
      }),
    );
    try {
      render(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => expect(sessionStorage.getItem(key)).toBeNull());
      expect(window.location.search).toBe("");
    } finally {
      sessionStorage.clear();
      window.history.replaceState({}, "", "/");
    }
  });

  it("keeps the saved comparison server set while other servers reconnect", () => {
    window.history.replaceState(
      {},
      "",
      "/playground?comparisonRecovery=server-recovery",
    );
    sessionStorage.setItem(
      "mcp-comparison-auth-v1:server-recovery",
      JSON.stringify({
        version: 1,
        id: "server-recovery",
        projectId: "local",
        multiModelEnabled: false,
        hostIds: [],
        selectedServers: ["saved-server"],
        modelSelections: null,
        clickedColumn: "a",
        continuationId: "c1",
        columns: [
          {
            compareId: "a",
            order: 0,
            kind: "model",
            chatSessionId: "chat-a",
            hasMessages: true,
          },
        ],
      }),
    );
    try {
      render(<PlaygroundMain {...defaultProps} />);
      expect(capturedChatSessionOptions?.selectedServers).toEqual([
        "saved-server",
      ]);
    } finally {
      sessionStorage.clear();
      window.history.replaceState({}, "", "/");
    }
  });

  it("uses later server selections after the saved comparison selection restores", async () => {
    window.history.replaceState(
      {},
      "",
      "/playground?comparisonRecovery=selection-recovery",
    );
    sessionStorage.setItem(
      "mcp-comparison-auth-v1:selection-recovery",
      JSON.stringify({
        version: 1,
        id: "selection-recovery",
        projectId: "local",
        multiModelEnabled: false,
        hostIds: [],
        selectedServers: ["test-server"],
        modelSelections: null,
        clickedColumn: "a",
        continuationId: "c1",
        columns: [
          {
            compareId: "a",
            order: 0,
            kind: "model",
            chatSessionId: "chat-a",
            hasMessages: true,
          },
        ],
      }),
    );
    mockSharedAppState.servers["other-server"] = {
      connectionStatus: "connected",
    };
    const selector = {
      serverConfigs: {},
      selectedServer: "test-server",
      selectedMultipleServers: ["test-server"],
      isMultiSelectEnabled: true,
      onServerChange: vi.fn(),
      onMultiServerToggle: vi.fn(),
      onConnect: vi.fn(),
    };
    try {
      const view = render(
        <PlaygroundMain
          {...defaultProps}
          playgroundServerSelectorProps={selector}
        />,
      );
      await waitFor(() =>
        expect(capturedChatSessionOptions?.selectedServers).toEqual([
          "test-server",
        ]),
      );
      view.rerender(
        <PlaygroundMain
          {...defaultProps}
          playgroundServerSelectorProps={{
            ...selector,
            selectedMultipleServers: ["other-server"],
          }}
        />,
      );
      await waitFor(() =>
        expect(capturedChatSessionOptions?.selectedServers).toEqual([
          "other-server",
        ]),
      );
    } finally {
      delete mockSharedAppState.servers["other-server"];
      sessionStorage.clear();
      window.history.replaceState({}, "", "/");
    }
  });

  it("restores the saved servers that still exist when one was removed", async () => {
    window.history.replaceState(
      {},
      "",
      "/playground?comparisonRecovery=subset-recovery",
    );
    sessionStorage.setItem(
      "mcp-comparison-auth-v1:subset-recovery",
      JSON.stringify({
        version: 1,
        id: "subset-recovery",
        projectId: "local",
        multiModelEnabled: false,
        hostIds: [],
        selectedServers: ["test-server", "gone-server"],
        modelSelections: null,
        clickedColumn: "a",
        continuationId: "c1",
        columns: [
          {
            compareId: "a",
            order: 0,
            kind: "model",
            chatSessionId: "chat-a",
            hasMessages: true,
          },
        ],
      }),
    );
    const selector = {
      serverConfigs: {},
      selectedServer: "test-server",
      selectedMultipleServers: ["test-server"],
      isMultiSelectEnabled: true,
      onServerChange: vi.fn(),
      onMultiServerToggle: vi.fn(),
      onConnect: vi.fn(),
    };
    try {
      render(
        <PlaygroundMain
          {...defaultProps}
          playgroundServerSelectorProps={selector}
        />,
      );
      await waitFor(() =>
        expect(capturedChatSessionOptions?.selectedServers).toEqual([
          "test-server",
        ]),
      );
    } finally {
      sessionStorage.clear();
      window.history.replaceState({}, "", "/");
    }
  });

  it("does not report a failed restore when Connect saves the comparison on this page", () => {
    const view = render(<PlaygroundMain {...defaultProps} />);
    // What a comparison Connect click does just before it redirects.
    act(() => {
      window.history.replaceState(
        {},
        "",
        "/playground?comparisonRecovery=just-saved",
      );
    });
    try {
      view.rerender(<PlaygroundMain {...defaultProps} />);
      expect(
        screen.queryByText(/couldn’t restore this comparison/),
      ).not.toBeInTheDocument();
    } finally {
      window.history.replaceState({}, "", "/");
    }
  });

  it("follows a single-server change made after the saved server is back", async () => {
    window.history.replaceState(
      {},
      "",
      "/playground?comparisonRecovery=single-recovery",
    );
    sessionStorage.setItem(
      "mcp-comparison-auth-v1:single-recovery",
      JSON.stringify({
        version: 1,
        id: "single-recovery",
        projectId: "local",
        multiModelEnabled: false,
        hostIds: [],
        selectedServers: ["test-server"],
        modelSelections: null,
        clickedColumn: "a",
        continuationId: "c1",
        columns: [
          {
            compareId: "a",
            order: 0,
            kind: "model",
            chatSessionId: "chat-a",
            hasMessages: true,
          },
        ],
      }),
    );
    const saved = mockSharedAppState.servers["test-server"];
    mockSharedAppState.servers["test-server"] = {
      ...saved,
      connectionStatus: "connecting",
    };
    mockSharedAppState.servers["other-server"] = {
      connectionStatus: "connected",
    };
    try {
      const view = render(<PlaygroundMain {...defaultProps} />);
      expect(capturedChatSessionOptions?.selectedServers).toEqual([
        "test-server",
      ]);
      // The saved server never reconnects; the user picks another one.
      view.rerender(
        <PlaygroundMain {...defaultProps} serverName="other-server" />,
      );
      await waitFor(() =>
        expect(capturedChatSessionOptions?.selectedServers).toEqual([
          "other-server",
        ]),
      );
    } finally {
      mockSharedAppState.servers["test-server"] = saved;
      delete mockSharedAppState.servers["other-server"];
      sessionStorage.clear();
      window.history.replaceState({}, "", "/");
    }
  });

  it("selects MCPJam as the previewed client when no current client is selected", async () => {
    multiHostFixture.multiHostEnabled = false;
    multiHostFixture.hostList = [
      { hostId: "h-zed", name: "Zed" },
      { hostId: "h-mcpjam", name: "MCPJam" },
    ];

    render(<PlaygroundMain {...defaultProps} />);

    await waitFor(() => {
      expect(readPreviewedHostId()).toBe("h-mcpjam");
    });
  });

  it("ensures the default for a member and asks for no comparison", async () => {
    clientsRoleFixture.value = { canManage: false, isLoading: false };
    multiHostFixture.hostList = [];

    render(<PlaygroundMain {...defaultProps} />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockEnsureProjectClient.mock.calls).toEqual([
      [{ projectId: "default", themeMode: expect.any(String) }],
    ]);
  });

  it("selects the comparison lineup, Claude leading, when the backend creates it", async () => {
    // The backend's single transaction: the lineup arrives with the default.
    multiHostFixture.hostList = [
      { hostId: "h-mcpjam", name: "MCPJam" },
      { hostId: "h-claude", name: "Claude" },
      { hostId: "h-chatgpt", name: "ChatGPT" },
      { hostId: "h-cursor", name: "Cursor" },
    ];
    mockEnsureProjectClient.mockResolvedValue({
      hostId: "h-mcpjam",
      created: false,
      comparison: {
        state: "complete",
        hostIds: ["h-claude", "h-chatgpt", "h-cursor"],
        created: true,
      },
    });

    render(<PlaygroundMain {...defaultProps} />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mockEnsureProjectClient).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "default",
        initializeComparison: true,
      }),
    );
    expect(readPreviewedHostId()).toBe("h-claude");
    expect(mockSetSelectedHostIds).toHaveBeenLastCalledWith([
      "h-claude",
      "h-chatgpt",
      "h-cursor",
    ]);
  });

  // EVERY COLUMN ANSWERS LIKE THE SINGLE PANE. The grid resolves each column
  // through `useBrowserToolIds` — the same hook the pane uses — so the rule
  // itself is pinned at that hook's altitude (a member's stored setting needs
  // a queryable project scope, which this harness deliberately does not have).
  // What matters here is that the grid asks the question at all, per column,
  // and does not re-answer it with a copy that drifts.
  it.each([
    { guest: true, granted: true, enabled: undefined, hosted: true, expected: [] },
    { guest: true, granted: true, enabled: undefined, hosted: false, expected: ["browser"] },
    { guest: true, granted: false, enabled: undefined, hosted: false, expected: [] },
    { guest: true, granted: true, enabled: false, hosted: false, expected: [] },
    { guest: false, granted: true, enabled: undefined, hosted: false, expected: ["browser"] },
    { guest: false, granted: true, enabled: false, hosted: false, expected: [] },
  ])("resolves comparison Browser tools: guest=$guest consent=$granted host=$enabled hosted=$hosted", ({ guest, granted, enabled, hosted, expected }) => {
    setHostedModeForTest(hosted);
    browserFixture.guest = guest;
    browserFixture.granted = granted;
    multiHostFixture.hostList = [{ hostId: "h-A", name: "A" }, { hostId: "h-B", name: "B" }];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "A", { builtInToolIds: [], localBrowserEnabled: enabled }),
      "h-B": makeHost("h-B", "B", { builtInToolIds: ["web_search"], localBrowserEnabled: enabled }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    render(<PlaygroundMain {...defaultProps} />);
    expect(screen.getAllByTestId("multi-host-card")).toHaveLength(2);
    for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
      expect(props.executionConfig.builtInToolIds).toEqual(
        props.compareId === "h-B" ? ["web_search", ...expected] : expected,
      );
    }
  });

  it("renders one card per resolved host in a multi-host grid", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
      systemPrompt: "host-A-prompt",
      temperature: 0.1,
    });
    const hostB = makeHost("h-B", "Host B", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
      systemPrompt: "host-B-prompt",
      temperature: 0.9,
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    const grid = screen.getByTestId("playground-multi-host-grid");
    expect(grid).toBeTruthy();
    const cards = screen.getAllByTestId("multi-host-card");
    expect(cards).toHaveLength(2);
    expect(cards[0].getAttribute("data-compare-id")).toBe("h-A");
    expect(cards[1].getAttribute("data-compare-id")).toBe("h-B");
    expect(cards[0].getAttribute("data-host-style")).toBe("chatgpt");
    expect(cards[1].getAttribute("data-host-style")).toBe("claude");
    expect(cards[0].getAttribute("data-compare-kind")).toBe("host");
  });

  it("keeps a single chat to one pane and one client, leaving the saved lineup alone", () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} singleChat />);

    expect(screen.queryByTestId("playground-multi-host-grid")).toBeNull();
    expect(screen.queryAllByTestId("multi-host-card")).toHaveLength(0);
    const clientSelector = mockChatInput.mock.calls.at(-1)![0].clientSelector;
    expect(clientSelector.enableMultiHost).toBe(false);
    expect(clientSelector.environmentPanes).toEqual([]);
    expect(mockSetSelectedHostIds).not.toHaveBeenCalled();
    expect(mockSetMultiHostEnabled).not.toHaveBeenCalled();
    expect(mockRestorePanes).not.toHaveBeenCalled();
  });

  it("supports keyboard selection on a phone without unmounting either client", async () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(354);
    try {
      render(<PlaygroundMain {...defaultProps} />);
    } finally {
      width.mockRestore();
    }

    const [hostA, hostB] = within(
      screen.getByRole("tablist", { name: "Clients" }),
    ).getAllByRole("tab");
    expect(hostA).toHaveAttribute("aria-selected", "true");
    expect(hostB).toHaveAttribute("aria-selected", "false");
    const draft = screen.getByRole("textbox", { name: "draft-h-A" });
    fireEvent.change(draft, { target: { value: "keep this draft" } });
    expect(screen.getAllByTestId("multi-host-card")).toHaveLength(2);

    hostA.focus();
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(hostB).toHaveFocus());
    expect(hostB).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Host B/);
    expect(draft).not.toBeVisible();

    await userEvent.keyboard("{Home}");
    await waitFor(() => expect(hostA).toHaveFocus());
    expect(draft).toBeVisible();
    expect(draft).toHaveValue("keep this draft");
    expect(mockLaneDispose).not.toHaveBeenCalled();
  });

  it("keeps every client side by side on a wider screen", () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    expect(screen.queryByRole("tablist", { name: "Clients" })).toBeNull();
    for (const node of screen.getAllByTestId("multi-host-card")) {
      expect(node.className ?? "").not.toContain("hidden");
    }
  });

  it("shows one tabbed lane when the Compare area is too narrow for columns", async () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "ChatGPT" },
      { hostId: "h-B", name: "Grokbot" },
      { hostId: "h-C", name: "Claude" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "ChatGPT", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Grokbot", { hostStyle: "grokbot" }),
      "h-C": makeHost("h-C", "Claude", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B", "h-C"];
    multiHostFixture.multiHostEnabled = true;
    let areaWidth = 880;
    let reportResize = () => {};
    const BaseObserver = ResizeObserver;
    class GridObserver extends BaseObserver {
      constructor(private readonly callback: ResizeObserverCallback) {
        super(callback);
      }
      observe(target: Element) {
        if (target.getAttribute("data-testid") === "playground-multi-host-grid") {
          reportResize = () => this.callback([], this);
        }
      }
    }
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(() => areaWidth);
    vi.stubGlobal("ResizeObserver", GridObserver);
    try {
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);

      const tabs = within(screen.getByRole("tablist", { name: "Clients" }));
      expect(tabs.getAllByRole("tab")).toHaveLength(3);
      const grokbot = tabs.getByRole("tab", { name: /Grokbot/ });
      expect(grokbot.querySelector("img")).toHaveAttribute(
        "src",
        expect.stringContaining("grokbot_logo.png"),
      );
      expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
      await userEvent.click(grokbot);
      expect(grokbot).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tabpanel")).toHaveTextContent("Grokbot");
      const draft = screen.getByRole("textbox", { name: "draft-h-B" });
      fireEvent.change(draft, { target: { value: "same conversation" } });

      areaWidth = 1350;
      act(reportResize);
      expect(screen.queryByRole("tablist", { name: "Clients" })).toBeNull();
      expect(screen.getByTestId("playground-multi-host-grid")).toHaveClass(
        "grid-cols-3",
      );
      for (const card of screen.getAllByTestId("multi-host-card")) {
        expect(card).toBeVisible();
      }

      areaWidth = 1000;
      act(reportResize);
      expect(screen.getByRole("tab", { name: /Grokbot/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(screen.getByRole("textbox", { name: "draft-h-B" })).toBe(draft);
      expect(draft).toHaveValue("same conversation");
      expect(mockLaneDispose).not.toHaveBeenCalled();

      areaWidth = 0;
      act(reportResize);
      expect(screen.getByRole("tab", { name: "Grokbot" })).toHaveAttribute(
        "aria-selected",
        "true",
      );

      const grokbotCard = mockMultiModelPlaygroundCard.mock.calls
        .map(([props]) => props)
        .findLast((props) => props.compareId === "h-B");
      for (const [status, label] of [
        ["running", "Running"],
        ["error", "Failed"],
        ["ready", "Complete"],
      ]) {
        act(() =>
          grokbotCard.onSummaryChange({
            modelId: "h-B",
            status,
            durationMs: null,
            tokens: 0,
            toolCount: 0,
            hasMessages: true,
          }),
        );
        expect(screen.getByRole("tab", { name: "Grokbot" }))
          .toHaveAccessibleDescription(label);
      }

      areaWidth = 354;
      act(reportResize);
      multiHostFixture.selectedHostIds = ["h-A", "h-C"];
      rerender(<PlaygroundMain {...defaultProps} />);
      expect(screen.queryByRole("tab", { name: /Grokbot/ })).toBeNull();
      expect(screen.getByRole("tab", { name: /ChatGPT/ })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(mockLaneDispose.mock.calls).toEqual([["h-B"]]);
    } finally {
      vi.unstubAllGlobals();
      width.mockRestore();
    }
  });

  // ── Local execution is per-LANE ────────────────────────────────────────
  //
  // The regression: `localHarnessExecution` was computed once from the
  // PREVIEWED host and handed to every column. In a grid whose lead runs
  // Claude Code, a Codex column inherited `requested: true`: Claude Code's
  // local authorization, which a Codex turn can never satisfy.
  // `use-chat-session` then refuses the send, and the only screen that could
  // clear it authorizes a different harness.
  //
  // Each column runs its own host, so each answers this for itself. The page
  // has one local controller, for the previewed host's harness, so only the
  // columns running THAT harness can take its target.
  function seedClaudeCodeAndCodexGrid(previewed: "h-cc" | "h-codex") {
    // Each column resolves on its own harness, so the Claude Code client
    // saves a model Claude Code runs.
    const claudeCode = makeHost("h-cc", "Claude Code", {
      hostStyle: "claude",
      harness: "claude-code",
      modelId: "anthropic/claude-sonnet-4.5",
    } as Partial<HostConfigDtoV2>);
    const codex = makeHost("h-codex", "Codex", {
      hostStyle: "chatgpt",
      harness: "codex",
    } as Partial<HostConfigDtoV2>);
    multiHostFixture.hostList = [
      { hostId: "h-cc", name: "Claude Code" },
      { hostId: "h-codex", name: "Codex" },
    ];
    multiHostFixture.hosts = { "h-cc": claudeCode, "h-codex": codex };
    multiHostFixture.selectedHostIds = ["h-cc", "h-codex"];
    multiHostFixture.multiHostEnabled = true;
    previewedHostFixture.resolve = true;
    savePreviewedHostId("default", previewed);
  }

  function requestedByColumn() {
    const byColumn = new Map<string, boolean>();
    for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
      byColumn.set(props.compareId, props.localHarnessExecution?.requested);
    }
    return byColumn;
  }

  it("does not request local execution in any hosted comparison column", () => {
    setHostedModeForTest(true);
    seedClaudeCodeAndCodexGrid("h-cc");
    render(<PlaygroundMain {...defaultProps} />);
    const byColumn = requestedByColumn();
    expect(byColumn.get("h-cc")).toBe(false);
    expect(byColumn.get("h-codex")).toBe(false);
  });

  it("asks the local-execution question per column, not once per page", () => {
    setHostedModeForTest(false);
    seedClaudeCodeAndCodexGrid("h-cc");

    render(<PlaygroundMain {...defaultProps} />);

    const byColumn = requestedByColumn();
    expect(byColumn.get("h-cc")).toBe(true);
    expect(byColumn.get("h-codex")).toBe(false);
    const propsByColumn = new Map(
      mockMultiModelPlaygroundCard.mock.calls.map(([props]) => [props.compareId, props]),
    );
    expect(propsByColumn.get("h-cc")?.secondaryLocalConsent).toBeUndefined();
    expect(propsByColumn.get("h-codex")?.secondaryLocalConsent).toMatchObject({ harnessId: "codex" });
  });

  it("gives the local target to the Codex column when Codex is previewed", () => {
    setHostedModeForTest(false);
    seedClaudeCodeAndCodexGrid("h-codex");

    render(<PlaygroundMain {...defaultProps} />);

    const byColumn = requestedByColumn();
    expect(byColumn.get("h-codex")).toBe(true);
    expect(byColumn.get("h-cc")).toBe(false);
  });

  // The other half of the same rule: nothing is local when nothing asked for
  // it, so a Claude Code column is not special-cased into running here.
  it("leaves every column non-local when local execution is not requested", () => {
    localHarnessFixture.requestedTarget = "hosted";
    // Each column resolves on its own harness, so the Claude Code client
    // saves a model Claude Code runs.
    const claudeCode = makeHost("h-cc", "Claude Code", {
      hostStyle: "claude",
      harness: "claude-code",
      modelId: "anthropic/claude-sonnet-4.5",
    } as Partial<HostConfigDtoV2>);
    const codex = makeHost("h-codex", "Codex", {
      hostStyle: "chatgpt",
      harness: "codex",
    } as Partial<HostConfigDtoV2>);
    multiHostFixture.hostList = [
      { hostId: "h-cc", name: "Claude Code" },
      { hostId: "h-codex", name: "Codex" },
    ];
    multiHostFixture.hosts = { "h-cc": claudeCode, "h-codex": codex };
    multiHostFixture.selectedHostIds = ["h-cc", "h-codex"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
      expect(props.localHarnessExecution?.requested).toBe(false);
    }
  });

  it("shares selectedServers across all columns (project-scoped invariant)", () => {
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    const calls = mockMultiModelPlaygroundCard.mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const serversPerCard = calls.map((call) => call[0].selectedServers);
    for (const servers of serversPerCard) {
      expect(servers).toEqual(["test-server"]);
    }
  });

  it("passes each host id into the per-column hosted runtime context", () => {
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    const lastByCompareId = new Map<string, any>();
    for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
      lastByCompareId.set(props.compareId, props);
    }

    expect(lastByCompareId.get("h-A")?.hostedContext?.hostId).toBe("h-A");
    expect(lastByCompareId.get("h-B")?.hostedContext?.hostId).toBe("h-B");
  });

  it("each column uses its own saved execution settings and model", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
      systemPrompt: "host-A-prompt",
      temperature: 0.1,
      requireToolApproval: true,
    });
    const hostB = makeHost("h-B", "Host B", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
      systemPrompt: "host-B-prompt",
      temperature: 0.9,
      requireToolApproval: false,
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    const calls = mockMultiModelPlaygroundCard.mock.calls;
    const lastByCompareId = new Map<string, any>();
    for (const [props] of calls) {
      lastByCompareId.set(props.compareId, props);
    }
    const leadProps = lastByCompareId.get("h-A");
    const secondaryProps = lastByCompareId.get("h-B");

    expect(leadProps.executionConfig).toMatchObject({
      systemPrompt: "host-A-prompt", temperature: 0.1, requireToolApproval: true,
    });
    expect(secondaryProps.executionConfig).toMatchObject({
      systemPrompt: "host-B-prompt", temperature: 0.9, requireToolApproval: false,
    });
    expect(String(leadProps.model.id)).toBe("openai/gpt-5-mini");
    expect(String(secondaryProps.model.id)).toBe("anthropic/claude-sonnet-4.5");

  });

  it("multi-host cards hide Latency/Tokens chrome but show host identity", () => {
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    const calls = mockMultiModelPlaygroundCard.mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // `showComparisonChrome=false` removes the per-card model title +
    // Latency/Tokens block. Identity header brands each column; the tab
    // strip stays via `showTraceTabs` inside `ModelCompareCardHeader`.
    for (const [props] of calls) {
      expect(props.showComparisonChrome).toBe(false);
      expect(props.showIdentityHeader).toBe(true);
      expect(typeof props.logoSrc).toBe("string");
      expect(props.logoSrc.length).toBeGreaterThan(0);
    }
  });

  it("two hosts with the SAME default model still render as two cards with distinct compareIds (polymorphic-card regression)", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
    });
    const hostB = makeHost("h-B", "Host B", {
      // Same model id as hostA — pre-Phase-3 this collided on the
      // model-keyed transcript state.
      hostStyle: "claude",
      modelId: "openai/gpt-5-mini",
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    const cards = screen.getAllByTestId("multi-host-card");
    expect(cards).toHaveLength(2);
    const compareIds = cards.map((c) => c.getAttribute("data-compare-id"));
    expect(new Set(compareIds).size).toBe(2);
    expect(compareIds.sort()).toEqual(["h-A", "h-B"]);
  });

  it("keeps one global owned form host in Compare and single chat with the exact owner", () => {
    extensionFormFixture.enabled = true;
    mockPreferencesState.hostStyle = "chatgpt";
    savePreviewedHostId("project", "h-A");
    previewedHostFixture.resolve = true;
    mockSharedAppState.projects = { ...mockSharedAppState.projects, default: { ...mockSharedAppState.projects.default, sharedProjectId: "project" } };
    mockSharedAppState.activeProjectId = "default";
    const a = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const b = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }, { hostId: "h-B", name: "Host B" }];
    multiHostFixture.hosts = { "h-A": a, "h-B": b };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    const view = render(<PlaygroundMain {...defaultProps} />);
    expect(screen.getByTestId("playground-multi-host-grid")).toBeInTheDocument();
    expect(screen.getAllByTestId("global-owned-form-host")).toHaveLength(1);
    const hostNode = screen.getByTestId("global-owned-form-host");
    const owner = hostNode.textContent;
    expect(JSON.parse(owner!)).toEqual({ projectId: "project", workspaceId: 'playground:["actor","project","h-A","global"]' });
    multiHostFixture.multiHostEnabled = false;
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(screen.getAllByTestId("global-owned-form-host")).toHaveLength(1);
    expect(screen.getByTestId("global-owned-form-host")).toBe(hostNode);
    expect(hostNode).toHaveTextContent(owner!);
    extensionFormFixture.ownerAvailable = false;
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(screen.getByTestId("global-owned-form-host")).toBe(hostNode);
    extensionFormFixture.ownerAvailable = true;
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(screen.getByTestId("global-owned-form-host")).toBe(hostNode);
    extensionFormFixture.actor = "another-actor";
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(screen.queryByTestId("global-owned-form-host")).toBeNull();
    extensionFormFixture.actor = "actor";
    view.rerender(<PlaygroundMain {...defaultProps} />);
    act(() => useSignOutStore.setState({ isSigningOut: true }));
    expect(screen.queryByTestId("global-owned-form-host")).toBeNull();
  });

  it("keeps running lane owners and drafts through a temporary host-query gap", () => {
    const a = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const b = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }, { hostId: "h-B", name: "Host B" }];
    multiHostFixture.hosts = { "h-A": a, "h-B": b };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    const view = render(<PlaygroundMain {...defaultProps} />);
    fireEvent.change(screen.getByLabelText("draft-h-A"), { target: { value: "left false and zero" } });
    fireEvent.change(screen.getByLabelText("draft-h-B"), { target: { value: "right true" } });
    multiHostFixture.loading = true;
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(screen.getAllByTestId("multi-host-card")).toHaveLength(2);
    expect(mockLaneDispose).not.toHaveBeenCalled();
    expect(mockChatInput.mock.calls.at(-1)?.[0].submitDisabled).toBe(true);
    expect(screen.getByLabelText("draft-h-A")).toHaveValue("left false and zero");
    expect(screen.getByLabelText("draft-h-B")).toHaveValue("right true");
    multiHostFixture.loading = false;
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(screen.getByLabelText("draft-h-A")).toHaveValue("left false and zero");
    expect(mockLaneDispose).not.toHaveBeenCalled();
  });

  it("disposes retained lanes for changed configuration, confirmed removal and selection removal", () => {
    const a = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const b = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }, { hostId: "h-B", name: "Host B" }];
    multiHostFixture.hosts = { "h-A": a, "h-B": b };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    const view = render(<PlaygroundMain {...defaultProps} />);
    fireEvent.change(screen.getByLabelText("draft-h-A"), { target: { value: "old owner draft" } });
    multiHostFixture.hosts["h-A"] = { ...a, config: { ...a.config, systemPrompt: "New configuration" } };
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(mockLaneDispose).toHaveBeenCalledWith("h-A");
    expect(screen.getByLabelText("draft-h-A")).toHaveValue("");
    delete multiHostFixture.hosts["h-B"];
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(mockLaneDispose).toHaveBeenCalledWith("h-B");
    expect(screen.queryByLabelText("draft-h-B")).not.toBeInTheDocument();
    mockLaneDispose.mockClear();
    multiHostFixture.selectedHostIds = [];
    view.rerender(<PlaygroundMain {...defaultProps} />);
    expect(mockLaneDispose).toHaveBeenCalledWith("h-A");
  });

  it("shows both unavailable clients when neither configuration resolves", () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {}; // ids point at nothing
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    expect(screen.getAllByText("This client is unavailable. Remove it to continue.")).toHaveLength(2);
    expect(mockChatInput.mock.calls.at(-1)?.[0].submitDisabled).toBe(true);
  });

  it("does NOT render the multi-host grid when the project has only one host (host-count gate)", () => {
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    // Only one host in the project — `canEnableMultiHost` is gated on
    // `hostList.length > 1`, so the grid stays disabled even if the
    // persisted `multiHostEnabled` flag flips true.
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];
    multiHostFixture.hosts = { "h-A": hostA };
    multiHostFixture.selectedHostIds = ["h-A"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    expect(screen.queryByTestId("playground-multi-host-grid")).toBeNull();
  });

  // --- Reviewer-flagged blockers ---

  it("chat-input client chip is controlled: receives the SAME selectedHostIds + setters as the grid uses (Blocker 1)", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
    });
    const hostB = makeHost("h-B", "Host B", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    // The standalone "Compare" picker moved into the chat-input client chip:
    // host state is now wired through `ChatInput`'s `clientSelector` prop. It
    // must get the same array (by ref) and the same setters PlaygroundMain
    // owns — guarding against a regression to a separate `usePersistedHost`
    // instance (separate array refs + setter identities that drift).
    expect(mockChatInput).toHaveBeenCalled();
    const clientSelector =
      mockChatInput.mock.calls[mockChatInput.mock.calls.length - 1][0]
        .clientSelector;
    expect(clientSelector).toBeDefined();
    expect(clientSelector.selectedHostIds).toBe(
      multiHostFixture.selectedHostIds
    );
    // PUR-11 removed the "Multiple clients" toggle, and with it the selector's
    // `multiHostEnabled` input — compare state is derived from the lineup
    // length. The `onMultiHostEnabledChange` callback stays: it's how the
    // selector keeps the parent's multi-model mutual exclusion in sync.
    expect(clientSelector.multiHostEnabled).toBeUndefined();
    expect(typeof clientSelector.onSelectedHostIdsChange).toBe("function");
    expect(typeof clientSelector.onMultiHostEnabledChange).toBe("function");
    expect(typeof clientSelector.onPromoteLead).toBe("function");

    // Setter from the client chip maps to the parent's hook setter (single
    // source of truth — no separate hook instance to drift away).
    clientSelector.onSelectedHostIdsChange(["h-B", "h-A"]);
    expect(mockSetSelectedHostIds).toHaveBeenCalledWith(["h-B", "h-A"]);

    // `usePersistedHost` was called with `multiHostProjectId` — the
    // grid's storage scope. There is no separate picker hook anymore.
    expect(usePersistedHostProjectIds.length).toBeGreaterThan(0);
  });

  it("client chip host state matches multiHostProjectId scope in shared-project flows (Blocker 2)", () => {
    // Mirror the shared-project shape: `appState.projects[active]`
    // has a `sharedProjectId` distinct from the local `activeProjectId`.
    // The grid's `usePersistedHost` is scoped to `convexProjectId`; the
    // chat-input run picker reads that SAME lifted state, so there's no
    // second storage scope to diverge (`...:{activeProjectId}` vs
    // `...:{convexProjectId}`).
    mockSharedAppState.projects = {
      "local-project": { sharedProjectId: "convex-shared-id" } as any,
    };
    mockSharedAppState.activeProjectId = "local-project";

    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(
      <PlaygroundMain {...defaultProps} activeProjectId="local-project" />
    );

    // Grid's `usePersistedHost` is scoped to `convexProjectId`.
    expect(usePersistedHostProjectIds.at(-1)).toBe("convex-shared-id");

    // The client chip received the SAME lifted array — its reads align with
    // the grid's storage scope (one source of truth, not two).
    const clientSelector =
      mockChatInput.mock.calls[mockChatInput.mock.calls.length - 1][0]
        .clientSelector;
    expect(clientSelector?.selectedHostIds).toBe(
      multiHostFixture.selectedHostIds
    );
  });

  it("unavailable lead stays identifiable and blocks comparison", () => {
    const hostC = makeHost("h-C", "Host C", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-C", name: "Host C" },
    ];
    multiHostFixture.hosts = { "h-C": hostC };
    multiHostFixture.selectedHostIds = ["h-A", "h-C"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    expect(screen.getByTestId("playground-multi-host-grid")).toBeTruthy();
    expect(screen.getByText("This client is unavailable. Remove it to continue.")).toBeTruthy();
    expect(mockChatInput.mock.calls.at(-1)?.[0].submitDisabled).toBe(true);
  });

  it("missing secondary stays visible and blocks the remaining clients", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
      systemPrompt: "host-A-prompt",
      temperature: 0.1,
    });
    const hostC = makeHost("h-C", "Host C", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
      systemPrompt: "host-C-prompt",
      temperature: 0.9,
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
      { hostId: "h-C", name: "Host C" },
    ];
    // Slot 1 ("h-B") deliberately missing. The fix iterates
    // `selectedHostIds` (not the compacted list), so the lead stays
    // pinned to `selectedHostIds[0]`.
    multiHostFixture.hosts = { "h-A": hostA, "h-C": hostC };
    multiHostFixture.selectedHostIds = ["h-A", "h-B", "h-C"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    const cards = screen.getAllByTestId("multi-host-card");
    expect(cards).toHaveLength(2);
    // Order is preserved: lead first, slot 2 second. Slot 1's hole
    // does NOT promote slot 2 into the lead position.
    expect(cards[0].getAttribute("data-compare-id")).toBe("h-A");
    expect(cards[1].getAttribute("data-compare-id")).toBe("h-C");

    expect(screen.getByText("This client is unavailable. Remove it to continue.")).toBeTruthy();
    expect(mockChatInput.mock.calls.at(-1)?.[0].submitDisabled).toBe(true);

  });

  it("saved clients render independently of the chat-input model", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
    });
    const hostB = makeHost("h-B", "Host B", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    const previousSelectedModel = mockUseChatSession.selectedModel;
    mockUseChatSession.selectedModel = null;
    try {
      render(<PlaygroundMain {...defaultProps} />);
      expect(screen.getAllByTestId("multi-host-card")).toHaveLength(2);
    } finally {
      mockUseChatSession.selectedModel = previousSelectedModel;
    }
  });

  it("unavailable saved model cannot fall back to the chat-input model", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-4o",
    });
    const hostB = makeHost("h-B", "Host B", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    expect(screen.getAllByTestId("multi-host-card")).toHaveLength(1);
    expect(screen.getByText("The saved model or connection is unavailable. Edit this client in Connect.")).toBeTruthy();
    expect(mockChatInput.mock.calls.at(-1)?.[0].submitDisabled).toBe(true);
  });

  it("sign-in-locked saved model leaves the reason to the composer notice", () => {
    const hostA = makeHost("h-A", "Host A", {
      hostStyle: "chatgpt",
      modelId: "openai/gpt-5-mini",
    });
    const hostB = makeHost("h-B", "Host B", {
      hostStyle: "claude",
      modelId: "anthropic/claude-sonnet-4.5",
    });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    const previousModels = mockUseChatSession.availableModels;
    mockUseChatSession.availableModels = previousModels.map((model) =>
      model.id === "anthropic/claude-sonnet-4.5"
        ? {
            ...model,
            disabled: true,
            disabledReason: GUEST_LOCKED_MODEL_REASON,
          }
        : model,
    );
    try {
      render(<PlaygroundMain {...defaultProps} />);

      expect(screen.getAllByTestId("multi-host-card")).toHaveLength(1);
      expect(
        screen.queryByText(
          "The saved model or connection is unavailable. Edit this client in Connect.",
        ),
      ).toBeNull();
      const inputProps = mockChatInput.mock.calls.at(-1)![0];
      expect(inputProps.submitDisabled).toBe(true);
      render(<>{inputProps.notice}</>);
      expect(screen.getByTestId("sign-in-model-notice").textContent).toContain(
        "Host B can't run Claude Sonnet 4.5.",
      );
    } finally {
      mockUseChatSession.availableModels = previousModels;
    }
  });

  it("keeps client transcripts by identity when adding, removing and reordering clients", () => {
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    const hostC = makeHost("h-C", "Host C", { hostStyle: "chatgpt" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
      { hostId: "h-C", name: "Host C" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB, "h-C": hostC };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    const { rerender } = render(<PlaygroundMain {...defaultProps} />);

    const leadCallBefore = mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props)
      .filter((props) => props.compareId === "h-A")
      .at(-1);
    expect(leadCallBefore).toBeDefined();
    const liveTranscript = [
      { id: "u-1", role: "user", parts: [{ type: "text", text: "live-msg" }] },
      {
        id: "a-1",
        role: "assistant",
        parts: [{ type: "text", text: "live-reply" }],
      },
    ] satisfies UIMessage[];
    leadCallBefore.onTranscriptSync("h-A", liveTranscript);

    // Now the user adds a 3rd host while compare is still running.
    multiHostFixture.selectedHostIds = ["h-A", "h-B", "h-C"];
    rerender(<PlaygroundMain {...defaultProps} />);

    const latest = (id: string) => mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props).filter((props) => props.compareId === id).at(-1);
    expect(latest("h-C").compareEnterMessages).toEqual([]);
    expect(latest("h-C").addColumnSeed).toBeUndefined();
    expect(latest("h-B").compareEnterMessages).toEqual([]);
    multiHostFixture.selectedHostIds = ["h-B", "h-C"];
    rerender(<PlaygroundMain {...defaultProps} />);
    multiHostFixture.selectedHostIds = ["h-C", "h-A", "h-B"];
    rerender(<PlaygroundMain {...defaultProps} />);
    expect(latest("h-A").compareEnterMessages).toEqual(liveTranscript);
    expect(latest("h-B").compareEnterMessages).toEqual([]);
    expect(latest("h-C").compareEnterMessages).toEqual([]);
    expect(mockChatInput.mock.calls.at(-1)?.[0].hideExecutionControls).toBe(true);
  });

  // -----------------------------------------------------------------
  // Reviewer-flagged P1 routing blockers — every spot in PlaygroundMain
  // that previously branched on `isMultiModelMode` and writes to (or
  // reads from) the compare cards needs to fire for host-axis compare
  // too. These tests pin down each routing decision so a future
  // mode-flag refactor can't silently regress host compare.
  // -----------------------------------------------------------------

  it("submit in multi-host mode broadcasts to the compare cards and does NOT also fire the hidden root sendMessage", async () => {
    // P1 #1. Pre-fix the submit handler branched on `isMultiModelMode`,
    // so multi-host mode fell through the `else` branch which called
    // BOTH `queueBroadcastRequest` AND `sendMessage`. The hidden run
    // produced a duplicate stream and broke the transcript-handoff
    // baseline.
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    // The composer's input lives inside `useComposerOnboarding`. Drive
    // it via the captured `onChange` so `composer.input` becomes
    // non-empty; otherwise `onSubmit` short-circuits on the empty-
    // content guard.
    const initialInputProps = mockChatInput.mock.calls.at(-1)![0];
    await act(async () => {
      initialInputProps.onChange("hello hosts");
    });

    const updatedInputProps = mockChatInput.mock.calls.at(-1)![0];
    await act(async () => {
      await updatedInputProps.onSubmit({
        preventDefault: () => {},
      } as any);
    });

    // The hidden parent chat session must NOT have been kicked off —
    // multi-host mode broadcasts only to the visible cards.
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();

    // The compare cards must have received a fresh broadcast request.
    const broadcastsAfter = mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props.broadcastRequest)
      .filter(Boolean);
    expect(broadcastsAfter.length).toBeGreaterThan(0);
    const latestBroadcast = broadcastsAfter.at(-1)!;
    expect(latestBroadcast.text).toBe("hello hosts");
  });

  it.each([
    { harnesses: ["codex"], cancel: false },
    { harnesses: ["codex"], cancel: true },
    { harnesses: ["codex", "claude-code"], cancel: false },
  ])("gates a shared send with MCPJam previewed ($harnesses, cancel=$cancel)", async ({ harnesses, cancel }) => {
    setHostedModeForTest(false);
    const projectId = "convex-shared-id";
    mockSharedAppState.projects = { default: { sharedProjectId: projectId } };
    const clients = [
      makeHost("h-mcpjam", "MCPJam", { harness: null }),
      makeHost("h-codex", "Codex", { harness: "codex" }),
      ...(harnesses.length === 2
        ? [makeHost("h-cc", "Claude Code", {
            harness: "claude-code",
            modelId: "anthropic/claude-sonnet-4.5",
          })]
        : []),
    ];
    multiHostFixture.hosts = Object.fromEntries(clients.map((host) => [host.hostId, host]));
    multiHostFixture.hostList = clients.map(({ hostId, name }) => ({ hostId, name }));
    multiHostFixture.selectedHostIds = clients.map(({ hostId }) => hostId);
    previewedHostFixture.resolve = true;
    savePreviewedHostId(projectId, "h-mcpjam");
    localHarnessFixture.requestedTarget = null;
    autoApproveConsent.availability.mockResolvedValue({
      ok: true,
      availability: { preferredVenue: "local", autoApproveAcknowledged: false },
    });
    const getInput = () => mockChatInput.mock.calls.at(-1)![0];
    const broadcasts = () => mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props.broadcastRequest)
      .filter(Boolean);

    render(<PlaygroundMain {...defaultProps} />);
    const dialogName = "Run commands without asking?";
    expect(screen.queryByRole("dialog", { name: dialogName })).not.toBeInTheDocument();
    await act(async () => getInput().onChange("hello local lanes"));
    let submit: Promise<unknown> | undefined;
    await act(async () => {
      submit = getInput().onSubmit(new Event("submit"));
    });
    for (const harness of harnesses) {
      const dialog = await screen.findByRole("dialog", { name: dialogName });
      expect(screen.getAllByRole("dialog", { name: dialogName })).toHaveLength(1);
      expect(dialog).toHaveTextContent(harness === "codex" ? "Codex will run" : "Claude Code will run");
      expect(broadcasts()).toHaveLength(0);
      expect(autoApproveConsent.availability).toHaveBeenLastCalledWith(projectId, harness);
      fireEvent.click(within(dialog).getByRole("button", { name: cancel ? "Cancel" : "Run without asking" }));
      if (!cancel) {
        await waitFor(() => expect(autoApproveConsent.acknowledge).toHaveBeenLastCalledWith(projectId, harness));
        await waitFor(() => expect(dialog).not.toBeInTheDocument());
      }
    }
    await act(async () => { await submit; });
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    if (cancel) {
      expect(autoApproveConsent.acknowledge).not.toHaveBeenCalled();
      expect(broadcasts()).toHaveLength(0);
      expect(getInput().value).toBe("hello local lanes");
    } else {
      expect(autoApproveConsent.acknowledge.mock.calls).toEqual(harnesses.map((harness) => [projectId, harness]));
      expect(broadcasts().at(-1)?.text).toBe("hello local lanes");
    }
  });

  it.each([
    { status: 404, kind: "not-found", shouldSend: true },
    { status: 503, kind: "unavailable", shouldSend: false },
  ])("checks shared sends when local availability returns $status", async ({ status, kind, shouldSend }) => {
    setHostedModeForTest(false);
    const projectId = "convex-shared-id";
    mockSharedAppState.projects = { default: { sharedProjectId: projectId } };
    const clients = [
      makeHost("h-mcpjam", "MCPJam", { harness: null }),
      makeHost("h-cc", "Claude Code", {
        harness: "claude-code",
        modelId: "anthropic/claude-sonnet-4.5",
        requireToolApproval: false,
      }),
    ];
    multiHostFixture.hosts = Object.fromEntries(clients.map((host) => [host.hostId, host]));
    multiHostFixture.hostList = clients.map(({ hostId, name }) => ({ hostId, name }));
    multiHostFixture.selectedHostIds = clients.map(({ hostId }) => hostId);
    previewedHostFixture.resolve = true;
    savePreviewedHostId(projectId, "h-mcpjam");
    localHarnessFixture.requestedTarget = null;
    autoApproveConsent.availability.mockResolvedValue({
      ok: false, status, kind, message: status === 404 ? "Not found" : "Unavailable",
    });
    const getInput = () => mockChatInput.mock.calls.at(-1)![0];

    render(<PlaygroundMain {...defaultProps} />);
    await act(async () => getInput().onChange("hello comparison"));
    await act(async () => getInput().onSubmit(new Event("submit")));

    expect(autoApproveConsent.availability).toHaveBeenCalledWith(projectId, "claude-code");
    expect(screen.queryByRole("dialog", { name: "Run commands without asking?" })).not.toBeInTheDocument();
    expect(autoApproveConsent.acknowledge).not.toHaveBeenCalled();
    const broadcast = mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props.broadcastRequest)
      .filter(Boolean)
      .at(-1);
    if (shouldSend) {
      expect(broadcast?.text).toBe("hello comparison");
    } else {
      expect(broadcast).toBeUndefined();
      expect(getInput().value).toBe("hello comparison");
    }
  });

  it("auto-runs its prompt as one broadcast to the compare cards", async () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;
    const onAutoRunSent = vi.fn();

    render(
      <PlaygroundMain
        {...defaultProps}
        autoRunInput="What can this server do?"
        onAutoRunSent={onAutoRunSent}
      />,
    );

    await waitFor(() =>
      expect(
        mockMultiModelPlaygroundCard.mock.calls.some(
          ([props]) => props.broadcastRequest,
        ),
      ).toBe(true),
    );
    expect(onAutoRunSent).not.toHaveBeenCalled();
    claimLatestBroadcast();
    expect(onAutoRunSent).toHaveBeenCalledTimes(1);
    expect(mockUseChatSession.sendMessage).not.toHaveBeenCalled();
    const broadcasts = new Set(
      mockMultiModelPlaygroundCard.mock.calls
        .map(([props]) => props.broadcastRequest)
        .filter(Boolean),
    );
    expect([...broadcasts].map((request) => request.text)).toEqual([
      "What can this server do?",
    ]);
  });

  it("drops the compare auto-run when New chat is clicked while its server connects", async () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;
    let release!: () => void;
    const ensureServersReady = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              readyServerNames: ["test-server"],
              missingServerNames: [],
              failedServerNames: [],
              reauthServerNames: [],
            });
        }),
    );
    mockSharedAppState.servers["test-server"] = {
      connectionStatus: "disconnected",
    };
    render(
      <PlaygroundMain
        {...defaultProps}
        autoRunInput="What can this server do?"
        ensureServersReady={ensureServersReady}
      />,
    );
    await waitFor(() => expect(ensureServersReady).toHaveBeenCalledTimes(1));

    await act(async () => {
      void usePlaygroundChatHistoryBridgeStore.getState().bridge?.onNewChat();
    });
    await act(async () => release());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(
      mockMultiModelPlaygroundCard.mock.calls.some(
        ([cardProps]) => cardProps.broadcastRequest,
      ),
    ).toBe(false);
    expect(mockChatInput.mock.calls.at(-1)?.[0].value).toBe("");
  });

  it("holds the auto-run until every compare card finishes setup", async () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;
    const onAutoRunSent = vi.fn();
    const props = {
      ...defaultProps,
      autoRunInput: "What can this server do?",
      onAutoRunSent,
    };
    cardReadiness.ready = false;
    try {
      const view = render(<PlaygroundMain {...props} />);
      await act(async () => {});
      expect(onAutoRunSent).not.toHaveBeenCalled();

      cardReadiness.ready = true;
      view.rerender(<PlaygroundMain {...props} />);
      await waitFor(() =>
        expect(
          mockMultiModelPlaygroundCard.mock.calls.some(
            ([cardProps]) => cardProps.broadcastRequest,
          ),
        ).toBe(true),
      );
      claimLatestBroadcast();
      expect(onAutoRunSent).toHaveBeenCalledTimes(1);
    } finally {
      cardReadiness.ready = true;
    }
  });

  it("holds the auto-run while sending is blocked, e.g. model settings loading", async () => {
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;
    const props = { ...defaultProps, autoRunInput: "What can this server do?" };
    mockUseChatSession.submitBlocked = true;
    try {
      const view = render(<PlaygroundMain {...props} />);
      await act(async () => {});
      const queued = () =>
        mockMultiModelPlaygroundCard.mock.calls.some(
          ([cardProps]) => cardProps.broadcastRequest,
        );
      expect(queued()).toBe(false);

      mockUseChatSession.submitBlocked = false;
      view.rerender(<PlaygroundMain {...props} />);
      await waitFor(() => expect(queued()).toBe(true));
    } finally {
      mockUseChatSession.submitBlocked = false;
    }
  });

  it("gives each pane its own servers and its picked model", () => {
    projectServersFixture.byName = new Map([["test-server", "srv-test"]]);
    const previousModels = mockUseChatSession.availableModels;
    mockUseChatSession.availableModels = [
      "openai/gpt-5-mini",
      "openai/gpt-5.5",
    ].map((id) => ({ id, name: id, provider: "openai", hosted: true }));
    try {
      const pick = {
        source: "hosted",
        modelId: "openai/gpt-5.5",
        fallback: { provider: "none", model: "none" },
      };
      const config = {
        hostStyle: "chatgpt" as const,
        modelId: "openai/gpt-5-mini",
      };
      multiHostFixture.hostList = [
        { hostId: "h-A", name: "Host A" },
        { hostId: "h-B", name: "Host B" },
      ];
      multiHostFixture.hosts = {
        "h-A": makeHost("h-A", "Host A", config),
        "h-B": makeHost("h-B", "Host B", config),
      };
      multiHostFixture.selectedHostIds = ["h-A", "h-B"];
      multiHostFixture.panes = [
        {
          paneId: "h-A",
          target: { kind: "host", hostId: "h-A" },
          pickedSelection: pick,
        },
        {
          paneId: "h-B",
          target: { kind: "host", hostId: "h-B" },
          serverIds: [],
        },
      ];

      render(<PlaygroundMain {...defaultProps} />);

      const latest = new Map<string, any>();
      for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
        latest.set(props.compareId, props);
      }
      expect(latest.get("h-A")).toMatchObject({
        model: { id: "openai/gpt-5.5" },
        selection: pick,
        modelPicked: true,
        selectedServers: ["test-server"],
        hostedContext: { selectedServerIds: ["srv-test"] },
      });
      expect(latest.get("h-B")).toMatchObject({
        model: { id: "openai/gpt-5-mini" },
        modelPicked: false,
        selectedServers: [],
        hostedContext: { selectedServerIds: [] },
      });
    } finally {
      mockUseChatSession.availableModels = previousModels;
    }
  });

  it("runs two panes on one client as two cards, each claiming one turn per send", async () => {
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA };
    multiHostFixture.selectedHostIds = ["h-A"];
    multiHostFixture.panes = ["pane-1", "pane-2"].map((paneId) => ({
      paneId,
      target: { kind: "host", hostId: "h-A" },
    }));

    render(<PlaygroundMain {...defaultProps} />);

    const cards = screen.getAllByTestId("multi-host-card");
    expect(cards.map((card) => card.dataset.compareId)).toEqual([
      "pane-1",
      "pane-2",
    ]);
    const initialInputProps = mockChatInput.mock.calls.at(-1)![0];
    await act(async () => {
      initialInputProps.onChange("hello panes");
    });
    await act(async () => {
      await mockChatInput.mock.calls.at(-1)![0].onSubmit({
        preventDefault: () => {},
      } as any);
    });

    const latest = new Map<string, any>();
    for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
      latest.set(props.compareId, props);
    }
    const request = latest.get("pane-1")?.broadcastRequest;
    expect(request?.text).toBe("hello panes");
    for (const paneId of ["pane-1", "pane-2"]) {
      const props = latest.get(paneId);
      expect(props.hostedContext?.hostId).toBe("h-A");
      expect(props.claimBroadcastDelivery(request)).toBe(true);
      expect(props.claimBroadcastDelivery(request)).toBe(false);
    }
  });

  it("deterministic tool execution in multi-host mode fans out to the visible cards (not the hidden root session)", () => {
    // P1 #2. Pre-fix the deterministic-execution effect branched on
    // `isMultiModelMode`, so in host compare a `pendingExecution` was
    // appended to the hidden root `messages` via `setMessages` instead
    // of being broadcast via `deterministicExecutionRequest`.
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    const pendingExecution = {
      toolName: "echo",
      params: { value: "ping" },
      result: { value: "ping" },
      toolMeta: {},
      state: "output-available" as const,
      errorText: undefined,
      renderOverride: undefined,
      toolCallId: "tc-1",
      replaceExisting: false,
    };

    const { rerender } = render(<PlaygroundMain {...defaultProps} />);
    rerender(
      <PlaygroundMain {...defaultProps} pendingExecution={pendingExecution} />
    );

    // Every visible card should have received the broadcast.
    const latestByCompareId = new Map<string, any>();
    for (const [props] of mockMultiModelPlaygroundCard.mock.calls) {
      latestByCompareId.set(props.compareId, props);
    }
    for (const id of ["h-A", "h-B"]) {
      const props = latestByCompareId.get(id);
      expect(props.deterministicExecutionRequest).not.toBeNull();
      expect(props.deterministicExecutionRequest.toolName).toBe("echo");
      expect(props.deterministicExecutionRequest.toolCallId).toBe("tc-1");
    }
    // The hidden root chat must NOT have grown — the host-mode branch
    // can't fall through to `setMessages` like single-pane does.
    expect(mockUseChatSession.setMessages).not.toHaveBeenCalled();
  });

  it("compare state (compareHasMessages) survives a chat-input model change in multi-host mode (host-id entries not pruned)", () => {
    // P1 #3. Pre-fix the prune effect computed activeIds from
    // `resolvedSelectedModels` only, so any time the user changed the
    // chat-input model the host-keyed entries (compareHasMessages,
    // compareSummaries) were evicted — the grid would visually
    // collapse to its empty state despite the cards still holding
    // live transcripts. Active-id set now includes host compareIds.
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    const previousSelectedModel = mockUseChatSession.selectedModel;
    try {
      const { rerender } = render(<PlaygroundMain {...defaultProps} />);

      // Mark h-A as having messages via the card's captured callback
      // (mirrors what `useChatSession.messages` length flips would do
      // in the real card).
      const hostACard = mockMultiModelPlaygroundCard.mock.calls
        .map(([props]) => props)
        .filter((props) => props.compareId === "h-A")
        .at(-1);
      expect(hostACard).toBeDefined();
      act(() => {
        hostACard.onHasMessagesChange("h-A", true);
      });

      const compareSection = screen.getByTestId(
        "playground-multi-host-compare-section"
      );
      expect(compareSection).toHaveAttribute("aria-hidden", "false");

      // Now swap the chat-input model. Pre-fix this triggered the
      // model-only prune effect which dropped h-A from
      // `compareHasMessages` even though the card transcript still
      // exists. The section would flip to aria-hidden=true.
      mockUseChatSession.selectedModel = {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        provider: "anthropic",
        contextWindow: 8192,
        maxOutputTokens: 4096,
        supportsTools: true,
        supportsVision: false,
        supportsStreaming: true,
      } as any;
      rerender(<PlaygroundMain {...defaultProps} />);

      expect(
        screen.getByTestId("playground-multi-host-compare-section")
      ).toHaveAttribute("aria-hidden", "false");
    } finally {
      mockUseChatSession.selectedModel = previousSelectedModel;
    }
  });

  it("stop control in multi-host mode bumps the broadcast stop-request and does NOT hit the hidden root stop()", () => {
    // P1 #4. `useChatStopControls` previously took `isMultiModelMode`
    // and would call the root `stop()` in host compare — leaving the
    // visible per-card streams running. Renamed to `isCompareMode` so
    // host compare routes through `setStopBroadcastRequestId`.
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    const stopRequestIdsBefore = mockMultiModelPlaygroundCard.mock.calls.map(
      ([props]) => props.stopRequestId
    );
    const baselineStopRequestId = stopRequestIdsBefore.at(-1) ?? 0;

    const inputProps = mockChatInput.mock.calls.at(-1)![0];
    act(() => {
      inputProps.stop();
    });

    expect(mockUseChatSession.stop).not.toHaveBeenCalled();

    const latestStopRequestId = mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props.stopRequestId)
      .at(-1);
    expect(latestStopRequestId).toBeGreaterThan(baselineStopRequestId);
  });

  it("enabling multi-model while in host compare clears the host lineup too (no 'two checked, Compare off' limbo)", () => {
    // Reviewer-flagged UX blocker. Pre-fix `handleMultiModelEnabledChange`
    // set `multiHostEnabled=false` but kept `selectedHostIds` intact.
    // The picker then read `effectiveSelectedHostIds.length === 2` and
    // showed two clients still ticked in the popover — with the
    // trigger displaying "Compare" (idle) — so the user had to
    // uncheck/recheck a client to re-enter compare. Now we also
    // collapse `selectedHostIds` so the next compare entry starts
    // clean from the live lead.
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    const hostB = makeHost("h-B", "Host B", { hostStyle: "claude" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = { "h-A": hostA, "h-B": hostB };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    // Grab the picker's `onMultiModelEnabledChange` from the parent-
    // owned chat input props and fire it. (The chat input is the
    // surface that toggles the model-mode flag.)
    const inputProps = mockChatInput.mock.calls.at(-1)![0];
    expect(typeof inputProps.onMultiModelEnabledChange).toBe("function");

    act(() => {
      inputProps.onMultiModelEnabledChange(true);
    });

    // Multi-host was force-cleared AND the lineup was collapsed to the lead
    // alone, environment panes included: the two mutations that prevent the
    // limbo state.
    expect(mockSetMultiHostEnabled).toHaveBeenCalledWith(false);
    expect(mockRestorePanes).toHaveBeenCalledWith([]);
  });

  it("allows explicit client comparison after preserving the single pane through a history conflict", async () => {
    invalidateChatHistoryPrefetch();
    const session = {
      _id: "conflict-history", chatSessionId: "chat-session-1", version: 4,
      firstMessagePreview: "App", status: "active" as const,
      directVisibility: "private" as const, messageCount: 1,
      startedAt: 1, lastActivityAt: 1, isPinned: false, manualUnread: false,
      isUnread: false, messagesBlobUrl: "https://storage.test/conflict",
      resumeConfig: { selectedServers: ["test-server"] },
    };
    vi.mocked(getChatHistoryDetail).mockResolvedValue({ ok: true, session, widgetSnapshots: [] });
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }, { hostId: "h-B", name: "Host B" }];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A"];
    mockSetSelectedHostIds.mockImplementation((ids: string[]) => {
      multiHostFixture.selectedHostIds = ids;
    });
    mockSetMultiHostEnabled.mockImplementation((enabled: boolean) => {
      multiHostFixture.multiHostEnabled = enabled;
    });
    mockUseChatSession.messages = [
      { id: "app", role: "assistant", parts: [{ type: "text", text: "App" }] },
    ];
    const view = render(<PlaygroundMain {...defaultProps} />);
    try {
      await waitFor(() => expect(usePlaygroundChatHistoryBridgeStore.getState().bridge).not.toBeNull());
      await act(async () => {
        await usePlaygroundChatHistoryBridgeStore.getState().bridge!.onSelectThread(session);
      });
      expect(mockUseChatSession.loadChatSession).toHaveBeenCalled();
      mockUseChatSession.resumedVersion = 4;
      mockUseChatSession.status = "streaming";
      view.rerender(<PlaygroundMain {...defaultProps} />);
      mockUseChatSession.consumePersistReceipt.mockReturnValueOnce({
        outcome: "conflict", chatSessionId: session.chatSessionId,
        currentVersion: 5, turnId: "losing-turn",
      });
      mockUseChatSession.status = "ready";
      view.rerender(<PlaygroundMain {...defaultProps} />);
      await waitFor(() => expect(mockUseChatSession.detachToLocalFork).toHaveBeenCalledWith(
        mockUseChatSession.messages, expect.objectContaining({ preserveAppSession: true }),
      ));
      mockUseChatSession.chatSessionId = "forked-session";
      view.rerender(<PlaygroundMain {...defaultProps} />);
      expect(screen.queryByTestId("playground-multi-host-compare-section")).not.toBeInTheDocument();

      const selector = mockChatInput.mock.calls.at(-1)![0].clientSelector;
      act(() => {
        selector.onSelectedHostIdsChange(["h-A", "h-B"]);
        selector.onMultiHostEnabledChange(true);
      });
      view.rerender(<PlaygroundMain {...defaultProps} />);
      expect(screen.getByTestId("playground-multi-host-compare-section")).toBeInTheDocument();
      expect(mockMultiModelPlaygroundCard).toHaveBeenCalled();
    } finally {
      view.unmount();
      invalidateChatHistoryPrefetch();
      vi.mocked(getChatHistoryDetail).mockReset();
    }
  });

  it("falls back to single-pane when multi-host is persisted on but only one host resolves (length>1 gate)", () => {
    // Valid-but-lower reviewer finding. The picker auto-disables
    // `multiHostEnabled` on the 2 → 1 transition, but a stale
    // localStorage value (or a secondary that briefly unresolves)
    // would otherwise let the grid render as a one-column variant
    // of single-pane — routing submit / stop / state through the
    // compare path with no compare value. `isMultiHostMode` now
    // requires `resolvedSelectedHosts.length > 1`.
    const hostA = makeHost("h-A", "Host A", { hostStyle: "chatgpt" });
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" }, // exists in project — canEnableMultiHost passes
    ];
    multiHostFixture.hosts = { "h-A": hostA }; // h-B intentionally unresolved
    multiHostFixture.selectedHostIds = ["h-A"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} />);

    expect(screen.queryByTestId("playground-multi-host-grid")).toBeNull();
  });
});

// ── Project Environments — Phase 2 (Playground integration) ────────────────
describe("PlaygroundMain — environment mode", () => {
  beforeEach(() => {
    browserFixture.guest = false;
    // The lineup and the cards it rendered, which the outer suite's reset
    // does not cover here.
    multiHostFixture.panes = undefined;
    multiHostFixture.selectedHostIds = [];
    multiHostFixture.hosts = {};
    environmentPreviewLoading.value = false;
    mockMultiModelPlaygroundCard.mockClear();
    mockRestorePanes.mockClear();
    mockSetMultiHostEnabled.mockClear();
  });
  const defaultProps = {
    activeProjectId: "default",
    serverName: "test-server",
    pendingExecution: null,
    onExecutionInjected: vi.fn(),
    devtools: PLAYGROUND_DEVTOOLS,
  };

  const preview = {
    specVersion: 1,
    environment: { environmentId: "env_1", name: "Staging", revision: 3 },
    host: {
      hostId: "h-A",
      hostName: "Host A",
      hostConfigId: "cfg_1",
      modelId: null,
      hostStyle: null,
      harness: null,
    },
    servers: [
      { serverId: "srv_plugin", name: "Docs", source: "plugin" as const },
    ],
    skills: [],
    plugins: [],
    capabilities: {
      requireToolApproval: null,
      respectToolVisibility: null,
      progressiveToolDiscovery: null,
      builtInToolIds: [],
      hasComputer: false,
      serverCount: 1,
      skillCount: 0,
      skillDelivery: "emulated" as const,
      pluginCount: 0,
      serversOverridden: false,
    },
  };

  function selectEnvironment() {
    environmentsFlag.value = true;
    environmentPreviewFixture.value = preview;
    localStorage.setItem(
      "mcp-previewed-environment-id",
      JSON.stringify({ default: "env_1" })
    );
  }

  it("does not touch the hosted context while the flag is off", () => {
    // Everything shipped before this phase was inert; that must stay true for
    // users without the flag even if they somehow have a persisted selection.
    localStorage.setItem(
      "mcp-previewed-environment-id",
      JSON.stringify({ default: "env_1" })
    );
    environmentPreviewFixture.value = preview;
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];

    render(<PlaygroundMain {...defaultProps} />);

    expect(capturedChatSessionOptions?.hostedContext?.executionTarget).toBe(
      undefined,
    );
  });

  it("keeps a stored named setup inactive for a guest with a valid Convex session", () => {
    selectEnvironment();
    browserFixture.guest = true;
    render(<PlaygroundMain {...defaultProps} />);
    expect(capturedChatSessionOptions?.hostedContext?.executionTarget).toBeUndefined();
  });

  it("keeps a single chat on the environment when the project saved a comparison", () => {
    selectEnvironment();
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { hostStyle: "chatgpt" }),
      "h-B": makeHost("h-B", "Host B", { hostStyle: "claude" }),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];
    multiHostFixture.multiHostEnabled = true;

    render(<PlaygroundMain {...defaultProps} singleChat />);

    expect(screen.queryByTestId("playground-multi-host-grid")).toBeNull();
    expect(capturedChatSessionOptions?.hostedContext?.executionTarget).toEqual({
      kind: "environment",
      environmentId: "env_1",
    });
  });

  it("targets the environment and stops sending a legacy hostId", () => {
    selectEnvironment();
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];

    render(<PlaygroundMain {...defaultProps} />);

    const hostedContext = capturedChatSessionOptions?.hostedContext;
    expect(hostedContext?.executionTarget).toEqual({
      kind: "environment",
      environmentId: "env_1",
    });
    // `hostId` + `executionTarget` in one body is a 400, not a precedence
    // question — the environment's host is presentation only.
    expect(hostedContext?.hostId).toBeUndefined();
    // No override until the user asks for one.
    expect(hostedContext?.environmentOverrides).toBeUndefined();
    // The environment's servers resolve server-side (some are plugin-owned and
    // invisible to the browser catalog), so the turn must use /api/web/chat-v2
    // and must NOT run the name→id persistence preflight.
    expect(hostedContext?.requiresWebChatApi).toBe(true);
    expect(hostedContext?.ensureServerIds).toBeUndefined();
  });

  it("blocks sends while the selected environment is still resolving", () => {
    // Activating the target is synchronous; the scope re-key and the
    // preview→previewed-host sync are not. A turn submitted in that window
    // carries the NEW environment id with the PREVIOUS host's model, system
    // prompt and approval setting, and the scope reset that follows can drop
    // the in-flight message.
    environmentsFlag.value = true;
    environmentPreviewFixture.value = null;
    localStorage.setItem(
      "mcp-previewed-environment-id",
      JSON.stringify({ default: "env_1" })
    );
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];

    render(<PlaygroundMain {...defaultProps} />);

    expect(mockChatInput.mock.calls.at(-1)![0].submitDisabled).toBe(true);
  });

  it("re-opens sends once the environment has resolved", () => {
    // Control for the gate above — it must be a transition gate, not a
    // permanent block on environment mode.
    selectEnvironment();
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];

    render(<PlaygroundMain {...defaultProps} />);

    expect(mockChatInput.mock.calls.at(-1)![0].submitDisabled).toBe(false);
  });

  it("blocks sends while a live EDIT of the selected environment is refetching", () => {
    // The gap the other two gates cannot see. Editing the SELECTED environment
    // refetches without blanking the panel (live-config semantics), so the
    // preview on screen is the STALE one: a preview exists, so nothing is
    // "resolving", and the previewed host still matches the OLD host id the
    // stale body reports. If that edit repointed the environment at another
    // host, a turn sent here resolves server-side against the NEW host while
    // carrying the PREVIOUS host's model, system prompt and approval setting.
    selectEnvironment();
    environmentPreviewLoading.value = true;
    multiHostFixture.hostList = [{ hostId: "h-A", name: "Host A" }];

    render(<PlaygroundMain {...defaultProps} />);

    expect(mockChatInput.mock.calls.at(-1)![0].submitDisabled).toBe(true);
  });

  function cardProps(compareId: string) {
    return mockMultiModelPlaygroundCard.mock.calls
      .map(([props]) => props)
      .filter((props) => props.compareId === compareId)
      .at(-1);
  }

  function compareEnvironmentBeside(clientId: string) {
    selectEnvironment();
    // The environment's resolved model, as the preview reports it.
    environmentPreviewFixture.value = {
      ...preview,
      host: { ...preview.host, modelId: "openai/gpt-5-mini" },
    };
    localStorage.removeItem("mcp-previewed-environment-id");
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: clientId, name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", { modelId: "openai/gpt-5-mini" }),
      [clientId]: makeHost(clientId, "Host B", { modelId: "openai/gpt-5-mini" }),
    };
    multiHostFixture.selectedHostIds = [clientId];
  }

  it("keeps comparing while the page has an environment, which rests until single chat", () => {
    selectEnvironment();
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.hosts = {
      "h-A": makeHost("h-A", "Host A", {}),
      "h-B": makeHost("h-B", "Host B", {}),
    };
    multiHostFixture.selectedHostIds = ["h-A", "h-B"];

    render(<PlaygroundMain {...defaultProps} />);

    expect(mockSetMultiHostEnabled).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId("playground-multi-host-grid")).toBeTruthy();
    // Neither the hidden single chat nor a client pane runs the environment.
    expect(capturedChatSessionOptions?.hostedContext?.executionTarget).toBe(
      undefined,
    );
    expect(cardProps("h-A")?.hostedContext.executionTarget).toBeUndefined();
    expect(cardProps("h-B")?.hostedContext.hostId).toBe("h-B");
  });

  it("runs an environment pane on its environment, beside a client pane on its client", () => {
    compareEnvironmentBeside("h-B");
    multiHostFixture.panes = [
      { paneId: "env_1", target: { kind: "environment", environmentId: "env_1" } },
      { paneId: "h-B", target: { kind: "host", hostId: "h-B" } },
    ];

    render(<PlaygroundMain {...defaultProps} />);

    const environment = cardProps("env_1");
    expect(environment?.hostedContext).toMatchObject({
      executionTarget: { kind: "environment", environmentId: "env_1" },
      requiresWebChatApi: true,
      presentationHostId: "h-A",
    });
    // One pointer only, and no narrowing it never asked for.
    expect(environment?.hostedContext.hostId).toBeUndefined();
    expect(environment?.hostedContext).not.toHaveProperty(
      "environmentOverrides",
    );
    // An untouched environment pane sends no model of its own.
    expect(environment?.selection).toBeUndefined();
    expect(environment?.modelPicked).toBe(false);
    expect(environment?.inheritedEnvironmentModel).toEqual({
      modelId: "openai/gpt-5-mini",
      modelSelection: undefined,
    });
    expect(environment?.compareLabel).toBe("Staging");

    const client = cardProps("h-B");
    expect(client?.hostedContext.hostId).toBe("h-B");
    expect(client?.hostedContext.executionTarget).toBeUndefined();
    expect(client?.inheritedEnvironmentModel).toBeUndefined();
  });

  it("keeps [] and following the environment apart per pane", () => {
    compareEnvironmentBeside("h-B");
    multiHostFixture.panes = [
      {
        paneId: "env_1",
        target: { kind: "environment", environmentId: "env_1" },
        serverIds: [],
      },
      {
        paneId: "env_1~2",
        target: { kind: "environment", environmentId: "env_1" },
      },
    ];

    render(<PlaygroundMain {...defaultProps} />);

    expect(cardProps("env_1")?.hostedContext.environmentOverrides).toEqual({
      serverIds: [],
    });
    expect(cardProps("env_1~2")?.hostedContext).not.toHaveProperty(
      "environmentOverrides",
    );
  });

  it("blocks Send while a saved setup is hidden, and never runs its client instead", () => {
    compareEnvironmentBeside("h-B");
    environmentsFlag.value = false;
    multiHostFixture.panes = [
      { paneId: "env_1", target: { kind: "environment", environmentId: "env_1" } },
      { paneId: "h-B", target: { kind: "host", hostId: "h-B" } },
    ];

    render(<PlaygroundMain {...defaultProps} />);

    expect(cardProps("env_1")).toBeUndefined();
    expect(
      screen.getByText("Choose a client in pane settings to continue."),
    ).toBeTruthy();
    expect(screen.queryByText("Staging")).toBeNull();
    expect(mockChatInput.mock.calls.at(-1)![0].submitDisabled).toBe(true);
    // The client pane beside it still runs its own client.
    expect(cardProps("h-B")?.hostedContext.hostId).toBe("h-B");
  });

  it("starts Compare from an environment's chat with that environment in pane 0", () => {
    selectEnvironment();
    multiHostFixture.hostList = [
      { hostId: "h-A", name: "Host A" },
      { hostId: "h-B", name: "Host B" },
    ];
    multiHostFixture.selectedHostIds = ["h-A"];

    render(<PlaygroundMain {...defaultProps} />);
    const chip = mockChatInput.mock.calls.at(-1)![0].clientSelector;
    act(() => chip.onSelectedHostIdsChange(["h-A", "h-B"]));

    expect(mockRestorePanes).toHaveBeenLastCalledWith([
      { paneId: "env_1", target: { kind: "environment", environmentId: "env_1" } },
      { paneId: "h-B", target: { kind: "host", hostId: "h-B" } },
    ]);
    // The environment moved into the pane; the page no longer runs it.
    expect(localStorage.getItem("mcp-previewed-environment-id")).not.toContain(
      "env_1",
    );
  });
});
