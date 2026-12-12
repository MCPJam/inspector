/**
 * MCP requires https for OAuth URLs: the MCP server's own (OAuth 2.1 §1.5) and
 * the authorization server's. Connect and the OAuth Debugger still sign in to
 * an http server, so this toast is how they say so. It shows once per tab for
 * each kind of URL, so a developer on a local http server is told, not nagged.
 */
import {
  nonHttpsAuthorizationServerUrls,
  nonHttpsResourceServerUrls,
  type OAuthFlowState,
} from "@mcpjam/sdk/browser";
import { toast } from "@/lib/toast";

// One id, so the server toast and the auth server toast never stack: the
// second one replaces the first and names both.
const HTTP_URL_TOAST_ID = "oauth-http-url";
const SHOWN_STORAGE_KEY = "mcpjam:oauth-http-url-toast-v1";

export type HttpUrlGroup = "server" | "authServer";

export interface HttpUrlSources {
  serverUrl?: string;
  resourceMetadataUrl?: string;
  resource?: unknown;
  /**
   * Every metadata URL the flow asks for is built on this address, so it has
   * the same scheme. The redirect target, if any, is not kept.
   */
  authorizationServerUrl?: string;
  authorizationServerMetadata?: Record<string, unknown>;
}

/** Which kinds of OAuth URL use http, read the way the https checks read them. */
export function findHttpUrlGroups(sources: HttpUrlSources): HttpUrlGroup[] {
  const groups: HttpUrlGroup[] = [];
  if (
    sources.serverUrl &&
    nonHttpsResourceServerUrls({
      serverUrl: sources.serverUrl,
      resourceMetadataUrl: sources.resourceMetadataUrl,
      resource: sources.resource,
    }).length > 0
  ) {
    groups.push("server");
  }
  if (
    sources.authorizationServerMetadata &&
    nonHttpsAuthorizationServerUrls(
      sources.authorizationServerMetadata,
      sources.authorizationServerUrl ? [sources.authorizationServerUrl] : [],
    ).length > 0
  ) {
    groups.push("authServer");
  }
  return groups;
}

function readShown(): HttpUrlGroup[] {
  try {
    const parsed: unknown = JSON.parse(
      sessionStorage.getItem(SHOWN_STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter(
          (group): group is HttpUrlGroup =>
            group === "server" || group === "authServer",
        )
      : [];
  } catch {
    return [];
  }
}

function writeShown(groups: HttpUrlGroup[]): void {
  try {
    sessionStorage.setItem(SHOWN_STORAGE_KEY, JSON.stringify(groups));
  } catch {
    // Storage unavailable: the toast may show again, which is only noise.
  }
}

function describe(groups: HttpUrlGroup[]): string {
  if (groups.length === 2) {
    return "The server address and its sign-in server use http. Serve both over https before other people use this server.";
  }
  return groups[0] === "server"
    ? "The server address uses http. Serve it over https before other people use this server."
    : "The server's sign-in server uses http. Serve it over https before other people use this server.";
}

/**
 * Shows the toast for any kind of http URL this tab has not been told about.
 * Returns true when it showed.
 */
export function showHttpUrlToast(sources: HttpUrlSources): boolean {
  const groups = findHttpUrlGroups(sources);
  const shown = readShown();
  if (groups.every((group) => shown.includes(group))) return false;

  writeShown([...new Set([...shown, ...groups])]);
  toast.warning("This server uses http. MCP requires https for OAuth.", {
    id: HTTP_URL_TOAST_ID,
    description: describe(groups),
  });
  return true;
}

/**
 * Connect: read the saved flow once the sign-in is back on this page. Before
 * that, the page leaves for the authorization server and a toast would be lost.
 */
export function showHttpUrlToastForFlow(
  serverUrl: string,
  state:
    | Pick<
        OAuthFlowState,
        | "resourceMetadataUrl"
        | "resourceMetadata"
        | "authorizationServerUrl"
        | "authorizationServerMetadata"
      >
    | undefined,
): boolean {
  return showHttpUrlToast({
    serverUrl,
    resourceMetadataUrl: state?.resourceMetadataUrl,
    resource: state?.resourceMetadata?.resource,
    authorizationServerUrl: state?.authorizationServerUrl,
    authorizationServerMetadata: state?.authorizationServerMetadata as
      | Record<string, unknown>
      | undefined,
  });
}
