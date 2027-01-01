import { createContext, useContext } from "react";
import type { ClientAnalyticsEventName } from "@/shared/analytics-events";
import type * as ResourcesApi from "@/lib/apis/mcp-resources-api";
import type * as ResourceTemplatesApi from "@/lib/apis/mcp-resource-templates-api";
import type * as PromptsApi from "@/lib/apis/mcp-prompts-api";
import type * as ToolsApi from "@/lib/apis/mcp-tools-api";
import type * as SkillsApi from "@/lib/apis/mcp-skills-api";
import type * as ServerSkillsApi from "@/lib/apis/server-skills-api";
import type { driveOwnedPluginMrtr } from "@/lib/apis/owned-plugin-mrtr";
import type { AppTrafficFrame } from "@/lib/app-activity/frame-reader";
import type { BridgeLogEvent } from "@/lib/server-canvas/apps-bridge-observer";
import type { CreditBalanceState } from "@/hooks/useCreditBalance";
import type { ClientFeatureFlagKey } from "@/shared/client-feature-flags";
import type { MrtrElicitationState } from "@/stores/mrtr-elicitation-store";
import type * as AskUser from "@/lib/webmcp/ask-user-store";
import type * as SignIn from "@/lib/auth-challenge-lifecycle";
import type { AuthChallengeNoticeEvent } from "@/shared/auth-challenge";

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

/** A logged App bridge frame, as the widget host writes it to its log. */
type AppTrafficEvent = AppTrafficFrame & BridgeLogEvent;

/** The person's sign-in and whether they manage a project's members. */
export interface ProjectMemberRole {
  isAuthenticated: boolean;
  authLoading: boolean;
  canManageMembers: boolean;
  roleLoading: boolean;
}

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
  /** Hands each App bridge frame the page logs to the surface's observers. */
  useObservedAppTraffic: <Event extends AppTrafficEvent>(
    addLog: (event: Event) => void,
  ) => (event: Event) => void;
  /** The person's credit balance, for the composer's voice budget and notices. */
  useCreditBalance: () => CreditBalanceState | undefined;
  /** The person's role in a project, read only while `ask` holds. */
  useProjectMemberRole: (
    projectId: string | null,
    ask: boolean,
  ) => ProjectMemberRole;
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
  };
  useMrtrElicitation: () => MrtrElicitation;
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
const NO_SERVICES: ClientPageServices = {
  telemetry: {
    track: () => undefined,
    reportError: () => undefined,
    reportServerFailure: () => undefined,
    reportMessage: () => undefined,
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
  useObservedAppTraffic: (addLog) => addLog,
  useCreditBalance: () => undefined,
  useProjectMemberRole: () => NO_ROLE,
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
  },
  useMrtrElicitation: () => NO_MRTR,
};

/** Exported for class components, which read it as their `contextType`. */
export const ClientPageServicesContext =
  createContext<ClientPageServices>(NO_SERVICES);

/** Gives the parts below it their surface's services. */
export const ClientPageServicesProvider = ClientPageServicesContext.Provider;

export function useClientPageServices(): ClientPageServices {
  return useContext(ClientPageServicesContext);
}
