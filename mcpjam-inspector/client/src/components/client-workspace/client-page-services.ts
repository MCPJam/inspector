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

/**
 * Records one product event. The event names are analytics' own, so a sink
 * that forwards to `track` needs no cast, and a sink that takes any string
 * fits too.
 */
export type TelemetrySink = (
  event: ClientAnalyticsEventName,
  properties?: Record<string, unknown>,
) => void;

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

/**
 * What a surface provides its client page that isn't session state. The
 * session says what the user sees and can do; these are how the page reaches
 * the surface around it. Each surface's adapter supplies them beside its
 * session, so no part of the page imports the app-wide module a service
 * stands for. A field joins when a part of the page needs it.
 *
 * Members named `use…` are hooks: the page calls them while it renders, so
 * a surface's reads subscribe where the page reads them. A surface passes
 * one services object for the page's life, which keeps each hook's order.
 */
export interface ClientPageServices {
  /** Where the page's product events go. */
  telemetry: TelemetrySink;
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

/** A surface that provides nothing records nothing and sends nothing. */
const NO_SERVICES: ClientPageServices = {
  telemetry: () => undefined,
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
};

const ClientPageServicesContext =
  createContext<ClientPageServices>(NO_SERVICES);

/** Gives the parts below it their surface's services. */
export const ClientPageServicesProvider = ClientPageServicesContext.Provider;

export function useClientPageServices(): ClientPageServices {
  return useContext(ClientPageServicesContext);
}
