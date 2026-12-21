import { createContext, useContext, type ReactNode } from "react";
import type { ClientAnalyticsEventName } from "@/shared/analytics-events";
import type * as ResourcesApi from "@/lib/apis/mcp-resources-api";
import type * as ResourceTemplatesApi from "@/lib/apis/mcp-resource-templates-api";
import type * as PromptsApi from "@/lib/apis/mcp-prompts-api";
import type * as ToolsApi from "@/lib/apis/mcp-tools-api";
import type * as SkillsApi from "@/lib/apis/mcp-skills-api";
import type * as ServerSkillsApi from "@/lib/apis/server-skills-api";
import type { driveOwnedPluginMrtr } from "@/lib/apis/owned-plugin-mrtr";
import type { CreditBalanceState } from "@/hooks/useCreditBalance";
import type { ClientFeatureFlagKey } from "@/shared/client-feature-flags";
import type { ProjectHostContextDraft } from "@/lib/client-config";
import type { ServerWithName } from "@/state/app-types";
import type { PluginExtensionIssue } from "@/lib/plugin-extension-logs";
import type {
  CspMode,
  DeviceCapabilities,
  DeviceType,
  DisplayMode,
  SafeAreaInsets,
  SafeAreaPreset,
} from "@/stores/ui-playground-store";
import type {
  CspMountId,
  WidgetDebugInfo,
  WidgetDebugSink,
} from "@mcpjam/widget-react";
import type { WidgetSandboxInfo } from "@/stores/widget-debug-store";
import type { useHarnessAgentActivity } from "@/stores/harness-agent-activity-store";
import type { useHarnessLiveOutput } from "@/stores/harness-live-output-store";
import type { useToolRunNotes } from "@/stores/tool-notification-store";
import type { useEarlierRepliesNotSent } from "@/stores/history-notice-store";
import type { MrtrElicitationState } from "@/stores/mrtr-elicitation-store";
import type * as AskUser from "@/lib/webmcp/ask-user-store";
import type * as SignIn from "@/lib/auth-challenge-lifecycle";
import type { presentWidgetAuthChallenge } from "@/lib/auth-challenge-chat";
import type { AuthChallengeNoticeEvent } from "@/shared/auth-challenge";
import type { SessionView } from "@/shared/client-session/types";
import type { McpToolResultImageRenderingPolicy } from "@/lib/client-config-v2";
import type { WidgetModelContextUpdate } from "@/lib/widget-model-context";

/** How the surface files a report: what an error tracker indexes. */
export interface TelemetryReport {
  level?: "fatal" | "error" | "warning" | "info";
  /** Searchable labels. */
  tags?: Record<string, string>;
  extra?: Record<string, unknown>;
  /** Groups reports whose stacks are all alike. */
  fingerprint?: string[];
}

/** A caught failure's report; `source` names the call site. */
export type ErrorReport = TelemetryReport & { source: string };

/**
 * Where the page's product events and error reports go, so the page imports
 * neither analytics nor an error tracker. The event names are analytics'
 * own, so a sink that forwards to `track` needs no cast.
 */
export interface TelemetrySink {
  track: (
    event: ClientAnalyticsEventName,
    properties?: Record<string, unknown>,
  ) => void;
  /** A failure the page caught. The surface drops a refusal: it isn't a fault. */
  reportError: (error: unknown, report: ErrorReport) => void;
  /**
   * A failure on a path to the person's own MCP server, which the surface
   * sends only when it may be its own fault rather than that server's.
   */
  reportServerFailure: (error: unknown, report: ErrorReport) => void;
  /** A diagnostic that isn't an error, such as an App's CSP violation. */
  reportMessage: (message: string, report: TelemetryReport) => void;
  /** A problem for the surface's own Logs, such as a plugin it can't run. */
  logIssue: (issue: PluginExtensionIssue) => void;
}

/** The flags the page's parts read. A new read joins here, where it's seen. */
export type ClientPageFlag = Extract<
  ClientFeatureFlagKey,
  "skills-enabled" | "local-computer-enabled"
>;

/** `fetch` for the surface's own API, carrying the person's credentials. */
export type AuthFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/** What the page asks of the person's MCP servers, through its surface. */
export type ClientPageServerRequests = Pick<
  typeof ResourcesApi,
  "listResources" | "readResource"
> &
  Pick<typeof ResourceTemplatesApi, "listResourceTemplates"> &
  Pick<
    typeof PromptsApi,
    "listPrompts" | "listPromptsForServers" | "getPrompt"
  > &
  Pick<typeof ToolsApi, "callTool" | "executeToolApi">;

/** The composer's skills, listed, read and uploaded through the surface. */
export type ClientPageSkillRequests = Pick<
  typeof SkillsApi,
  | "listSkills"
  | "getSkill"
  | "uploadSkillFolder"
  | "listSkillFiles"
  | "readSkillFile"
> &
  Pick<typeof ServerSkillsApi, "listServerSkills" | "getServerSkill">;

/** The person's sign-in and whether they manage a project's members. */
export interface ProjectMemberRole {
  isAuthenticated: boolean;
  authLoading: boolean;
  canManageMembers: boolean;
  roleLoading: boolean;
}

/** The device and host settings a surface emulates for the page's Apps. */
export interface DeviceEmulation {
  /** False where the surface emulates nothing; Apps then ignore the rest. */
  active: boolean;
  cspMode: CspMode;
  locale: string;
  timeZone: string;
  displayMode: DisplayMode;
  capabilities: DeviceCapabilities;
  safeAreaInsets: SafeAreaInsets;
  safeAreaPreset: SafeAreaPreset;
  deviceType: DeviceType;
}

type AppliedCsp = NonNullable<
  WidgetSandboxInfo["appliedPoliciesByMount"]
>[string];

/**
 * Where the page records what each App does, which the surface's debug tools
 * and diagnostics read, and the CSP it recorded for one of an App's mounts.
 */
export type AppDiagnostics = Omit<
  WidgetDebugSink,
  "reportCspViolation" | "clearCspMount"
> & {
  appliedCsp: (
    toolCallId: string,
    mountId: CspMountId,
  ) => AppliedCsp | undefined;
};

/** A sign-in challenge an App's own call met, for the server it names. */
export type AppCallChallenge = Omit<
  Parameters<typeof presentWidgetAuthChallenge>[0],
  "server"
> & { serverId: string | undefined };

/** The local server's multi-round input requests, one answered at a time. */
export type MrtrElicitation = Pick<
  MrtrElicitationState,
  | "rounds"
  | "responding"
  | "collection"
  | "connect"
  | "respond"
  | "setCollection"
>;

/**
 * A chat the surface runs live, for the parts that draw its real transcript
 * and composer: which App draws each tool's result, where an App's context
 * for the model's next turn goes, and the servers the person may still add.
 */
export interface LiveChat {
  /** Each tool's `_meta`, by name: it names the App, if any, that draws a result. */
  toolsMetadata: Record<string, Record<string, unknown>>;
  toolServerMap: ToolsApi.ToolServerMap;
  updateModelContext: (
    toolCallId: string,
    context: WidgetModelContextUpdate["context"],
  ) => void;
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  optionalServers?: {
    servers: Array<{ serverId: string; serverName: string; useOAuth: boolean }>;
    add: (serverId: string) => void;
  };
  /** Whose project and servers the composer's voice input is transcribed for. */
  voiceInput?: {
    context?: { projectId?: string | null; selectedServerIds?: string[] };
    authHeaders?: Record<string, string>;
  };
}

/**
 * What a surface provides its client page. The session says what the user
 * sees and can do; these are how the page reaches the surface around it, and
 * the state the surface's chat session keeps outside its messages until the
 * page reads that from its session. Each surface's adapter supplies them
 * beside its session, so no part of the page imports the app-wide module a
 * service stands for. A field joins when a part of the page needs it.
 *
 * Members named `use…` are hooks: the page calls them while it renders, so
 * a surface's reads subscribe where the page reads them. A surface passes
 * one services object for the page's life, which keeps each hook's order.
 */
export interface ClientPageServices {
  telemetry: TelemetrySink;
  /** Tells the person an action failed, in the surface's own notices. */
  notifyError: (message: string) => void;
  /** Whether `flag` is on for the person; off while the surface can't say. */
  useFeatureFlag: (flag: ClientPageFlag) => boolean;
  /** Requests to the surface's own API, with the person's credentials. */
  authFetch: AuthFetch;
  servers: ClientPageServerRequests;
  skills: ClientPageSkillRequests;
  /** Answers a plugin App operation's form rounds; other replies pass through. */
  driveOwnedPluginMrtr: typeof driveOwnedPluginMrtr;
  /** True while the person signs out, when no dialog should take focus back. */
  isSigningOut: () => boolean;
  /** The person's credit balance, for the composer's voice budget and notices. */
  useCreditBalance: () => CreditBalanceState | undefined;
  /** The person's role in a project, read only while `ask` holds. */
  useProjectMemberRole: (
    projectId: string | null,
    ask: boolean,
  ) => ProjectMemberRole;
  /** The person's MCP servers, by name, as the surface connected them. */
  useServers: () => Readonly<Record<string, ServerWithName>>;
  /** Gives the agent's browser its panel beside this conversation. */
  openBrowser: (conversationId: string) => void;
  useDeviceEmulation: () => DeviceEmulation;
  /** The host context Apps get where no saved client sets one. */
  useHostContext: () => ProjectHostContextDraft;
  useAppDiagnostics: () => AppDiagnostics;
  /** What the page recorded about one App, for its tool card. */
  useAppDebugInfo: (
    toolCallId: string | undefined,
  ) => WidgetDebugInfo | undefined;
  /** What the stream reported about a running call or an earlier reply. */
  live: {
    useHarnessOutput: typeof useHarnessLiveOutput;
    useAgentActivity: typeof useHarnessAgentActivity;
    useToolRunNotes: typeof useToolRunNotes;
    useEarlierRepliesNotSent: typeof useEarlierRepliesNotSent;
  };
  /** Questions the session parked; each outlives the page that shows it. */
  askUser: {
    usePendingQuestion: typeof AskUser.useAskUserPendingQuestion;
    useCallIsOurs: typeof AskUser.useAskUserCallIsOurs;
    answer: typeof AskUser.answerAskUserQuestion;
    wasAnsweredHere: typeof AskUser.wasAnsweredHere;
  };
  /** Servers' sign-in challenges, and the surface's OAuth that answers them. */
  signIn: {
    useChatCards: typeof SignIn.useChatAuthChallengeCards;
    useCards: typeof SignIn.useAuthChallengeCards;
    useNotices: () => Readonly<Record<string, AuthChallengeNoticeEvent>>;
    connect: typeof SignIn.connectAuthChallenge;
    dismiss: typeof SignIn.dismissAuthChallenge;
    usePresentAppChallenge: () => (challenge: AppCallChallenge) => void;
  };
  useMrtrElicitation: () => MrtrElicitation;
  /** Undefined where the transcript is text alone, as on the run page. */
  useLiveChat: () => LiveChat | undefined;
  /**
   * Draws one of the session's open Apps with the surface's App runtime, in
   * the box the side panel gives it. Without it the panel lists the App but
   * can't show it.
   */
  renderApp?: (app: SessionView["apps"]["open"][number]) => ReactNode;
}

/**
 * Where a surface provides no services, as on the run page today, a request
 * refuses and a read knows nothing.
 */
const unavailable = () =>
  Promise.reject(
    new Error(
      "Couldn't reach your servers from this page. Open the chat in the Playground to use them.",
    ),
  );

const NO_ROLE: ProjectMemberRole = {
  isAuthenticated: false,
  authLoading: false,
  canManageMembers: false,
  roleLoading: false,
};

const ignore = () => undefined;
const NO_SERVERS: Readonly<Record<string, ServerWithName>> = {};
const NO_HOST_CONTEXT: ProjectHostContextDraft = {};

/** An unemulated desktop; inactive, so Apps take their host's own values. */
const NO_EMULATION: DeviceEmulation = {
  active: false,
  cspMode: "permissive",
  locale: "en-US",
  timeZone: "UTC",
  displayMode: "inline",
  capabilities: { hover: true, touch: false },
  safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 },
  safeAreaPreset: "none",
  deviceType: "desktop",
};

const NO_DIAGNOSTICS: AppDiagnostics = {
  recordMount: ignore,
  setWidgetDebugInfo: ignore,
  setWidgetState: ignore,
  setWidgetGlobals: ignore,
  setWidgetCsp: ignore,
  setWidgetAppliedCsp: ignore,
  addCspViolation: ignore,
  clearCspViolations: ignore,
  setWidgetModelContext: ignore,
  setWidgetHtml: ignore,
  setSandboxApplied: ignore,
  appendLifecycle: ignore,
  addTrafficLog: ignore,
  appliedCsp: ignore,
};

const NO_ACTIVITY = { activity: undefined, dropped: 0 };
const NO_CARDS: SignIn.AuthChallengeCard[] = [];
const NO_NOTICES: Readonly<Record<string, AuthChallengeNoticeEvent>> = {};

const NO_MRTR: MrtrElicitation = {
  rounds: [],
  responding: false,
  collection: null,
  connect: () => ignore,
  respond: async () => undefined,
  setCollection: ignore,
};

/**
 * A surface that provides nothing records nothing, sends nothing, shows no
 * notice and reads every flag as off.
 */
export const NO_CLIENT_PAGE_SERVICES: ClientPageServices = {
  telemetry: {
    track: () => undefined,
    reportError: () => undefined,
    reportServerFailure: () => undefined,
    reportMessage: () => undefined,
    logIssue: () => undefined,
  },
  notifyError: () => undefined,
  useFeatureFlag: () => false,
  authFetch: unavailable,
  servers: {
    listResources: unavailable,
    readResource: unavailable,
    listResourceTemplates: unavailable,
    listPrompts: unavailable,
    listPromptsForServers: unavailable,
    getPrompt: unavailable,
    callTool: unavailable,
    executeToolApi: unavailable,
  },
  skills: {
    listSkills: unavailable,
    getSkill: unavailable,
    uploadSkillFolder: unavailable,
    listSkillFiles: unavailable,
    readSkillFile: unavailable,
    listServerSkills: unavailable,
    getServerSkill: unavailable,
  },
  // With no form rounds to answer, a reply still waiting on one fails as an
  // unsupported continuation where the page reads it.
  driveOwnedPluginMrtr: async (value) => value,
  isSigningOut: () => false,
  useCreditBalance: () => undefined,
  useProjectMemberRole: () => NO_ROLE,
  useServers: () => NO_SERVERS,
  openBrowser: ignore,
  useDeviceEmulation: () => NO_EMULATION,
  useHostContext: () => NO_HOST_CONTEXT,
  useAppDiagnostics: () => NO_DIAGNOSTICS,
  useAppDebugInfo: ignore,
  live: {
    useHarnessOutput: ignore,
    useAgentActivity: () => NO_ACTIVITY,
    useToolRunNotes: ignore,
    useEarlierRepliesNotSent: () => false,
  },
  // No session parks a question or a sign-in here, so none is pending.
  askUser: {
    usePendingQuestion: () => null,
    useCallIsOurs: () => false,
    answer: () => false,
    wasAnsweredHere: () => false,
  },
  signIn: {
    useChatCards: () => NO_CARDS,
    useCards: () => NO_CARDS,
    useNotices: () => NO_NOTICES,
    connect: async () => ({ kind: "refused" }),
    dismiss: ignore,
    usePresentAppChallenge: () => ignore,
  },
  useMrtrElicitation: () => NO_MRTR,
  useLiveChat: ignore,
};

/** Exported for class components, which read it as their `contextType`. */
export const ClientPageServicesContext = createContext<ClientPageServices>(
  NO_CLIENT_PAGE_SERVICES,
);

/** Gives the parts below it their surface's services. */
export const ClientPageServicesProvider = ClientPageServicesContext.Provider;

export function useClientPageServices(): ClientPageServices {
  return useContext(ClientPageServicesContext);
}
