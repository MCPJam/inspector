import type { ConnectionIntent } from "@/shared/oauth-connections";
import { readOAuthCallbackParams } from "./oauth-callback-inbox";
import {
  isHostedOAuthSurface,
  type HostedOAuthSurface,
} from "@/lib/hosted-oauth-resume";
import {
  readScenarioSession,
  SCENARIO_OAUTH_PENDING_KEY,
  slugify,
} from "@/lib/scenario-session";
import {
  legacyHashBookmarkToPath,
  normalizeReturnTargetPath,
  routePaths,
} from "@/lib/app-navigation";

/** The plugin server a sign-in is for (see `lib/plugins/plugin-sign-in.ts`). */
export interface PluginSignInBinding {
  pluginVersionId: string;
  componentKey: string;
}

export interface HostedOAuthPendingMarker {
  chatAuthContinuationId?: string;
  connectionIntent?: ConnectionIntent;
  pluginSignIn?: PluginSignInBinding;
  initiatingUserId?: string | null;
  surface: HostedOAuthSurface;
  organizationId?: string | null;
  projectId?: string | null;
  serverId?: string | null;
  serverName: string;
  serverUrl: string | null;
  sessionId?: string | null;
  accessScope?: "project_member" | "chat_v2";
  scenarioId?: string | null;
  returnPath: string | null;
  suppressErrorToast?: boolean;
  suppressSuccessToast?: boolean;
  startedAt: number;
}

export interface HostedOAuthCallbackContext extends HostedOAuthPendingMarker {}

export const HOSTED_OAUTH_PENDING_STORAGE_KEY = "mcp-hosted-oauth-pending";
const HOSTED_OAUTH_PENDING_BY_SERVER_KEY = "mcp-hosted-oauth-pending-by-server";

/**
 * The score surface's "an authorization is in flight" sentinel.
 *
 * It MUST be a different key from `HOSTED_OAUTH_PENDING_STORAGE_KEY`: the gate
 * writes the structured marker to that key and then writes the literal string
 * `"true"` to whichever `pendingKey` its caller named. Passing the marker's own
 * key overwrites the marker with `"true"`, `readHostedOAuthPendingMarker` then
 * fails to parse it as an object, clears it, and the whole callback round trip
 * silently dead-ends. Scenario has always used its own sentinel for the same
 * reason; score needs one too.
 */
export const SCORE_OAUTH_PENDING_KEY = "mcp-oauth-score-pending";

const HOSTED_OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;

export function normalizeHostedOAuthServerName(
  serverName?: string | null
): string {
  return serverName?.trim().toLowerCase() ?? "";
}

function normalizeHostedOAuthReturnPath(
  returnTarget?: string | null,
  surface?: HostedOAuthSurface
): string | null {
  const trimmed = returnTarget?.trim() ?? "";
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith("#")) {
    const legacyPath = legacyHashBookmarkToPath(trimmed);
    if (legacyPath) return legacyPath;
    if (surface === "scenario") {
      const fragment = trimmed.replace(/^#\/?/, "");
      return fragment ? `/${fragment}` : null;
    }
  }

  if (
    surface === "scenario" &&
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//")
  ) {
    return trimmed;
  }

  // score.mcpjam.com lives at `/embed/score`, which is not an app-tab segment,
  // so `normalizeReturnTargetPath` would rewrite it to `/servers` and strand
  // the visitor in an app they never asked for — losing the run they had
  // started. Same carve-out as scenario, and just as narrow: a same-origin
  // absolute path only, never a protocol-relative `//host` that would leave
  // the origin entirely.
  if (
    surface === "score" &&
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//")
  ) {
    return trimmed;
  }

  return normalizeReturnTargetPath(trimmed);
}

export function matchesHostedOAuthServerIdentity(
  left: {
    serverName?: string | null;
    serverUrl?: string | null;
  },
  right: {
    serverName?: string | null;
    serverUrl?: string | null;
  }
): boolean {
  if (left.serverUrl && right.serverUrl && left.serverUrl === right.serverUrl) {
    return true;
  }

  const leftName = normalizeHostedOAuthServerName(left.serverName);
  const rightName = normalizeHostedOAuthServerName(right.serverName);
  return !!leftName && !!rightName && leftName === rightName;
}

function buildHostedOAuthPendingMarker(
  marker: Omit<HostedOAuthPendingMarker, "startedAt">,
): HostedOAuthPendingMarker {
  return {
    ...marker,
    organizationId: marker.organizationId ?? null,
    projectId: marker.projectId ?? null,
    serverId: marker.serverId ?? null,
    serverUrl: marker.serverUrl ?? null,
    sessionId: marker.sessionId ?? null,
    ...(marker.connectionIntent
      ? { connectionIntent: marker.connectionIntent }
      : {}),
    ...(marker.pluginSignIn ? { pluginSignIn: marker.pluginSignIn } : {}),
    accessScope: marker.accessScope ?? undefined,
    scenarioId: marker.scenarioId ?? null,
    returnPath: normalizeHostedOAuthReturnPath(
      marker.returnPath,
      marker.surface,
    ),
    startedAt: Date.now(),
  };
}

function parseHostedOAuthPendingMarker(
  rawValue: unknown,
  now = Date.now(),
): HostedOAuthPendingMarker | null {
  const parsed = rawValue as
    | (Partial<HostedOAuthPendingMarker> & { returnHash?: unknown })
    | null;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !isHostedOAuthSurface(parsed.surface) ||
    typeof parsed.serverName !== "string" ||
    typeof parsed.startedAt !== "number"
  ) {
    return null;
  }

  if (now - parsed.startedAt > HOSTED_OAUTH_PENDING_TTL_MS) {
    return null;
  }

  return {
    surface: parsed.surface,
    ...(parsed.initiatingUserId === null ||
    typeof parsed.initiatingUserId === "string"
      ? { initiatingUserId: parsed.initiatingUserId }
      : {}),
    ...(parsed.connectionIntent?.kind === "add"
      ? { connectionIntent: { kind: "add" as const } }
      : parsed.connectionIntent?.kind === "replace" &&
          typeof parsed.connectionIntent.credentialId === "string"
        ? {
            connectionIntent: {
              kind: "replace" as const,
              credentialId: parsed.connectionIntent.credentialId,
            },
          }
        : {}),
    ...(isPluginSignInBinding(parsed.pluginSignIn)
      ? {
          pluginSignIn: {
            pluginVersionId: parsed.pluginSignIn.pluginVersionId,
            componentKey: parsed.pluginSignIn.componentKey,
          },
        }
      : {}),
    organizationId:
      typeof parsed.organizationId === "string" ? parsed.organizationId : null,
    projectId: typeof parsed.projectId === "string" ? parsed.projectId : null,
    serverId: typeof parsed.serverId === "string" ? parsed.serverId : null,
    serverName: parsed.serverName,
    ...(typeof parsed.chatAuthContinuationId === "string"
      ? { chatAuthContinuationId: parsed.chatAuthContinuationId }
      : {}),
    serverUrl: typeof parsed.serverUrl === "string" ? parsed.serverUrl : null,
    sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
    accessScope:
      parsed.accessScope === "project_member" ||
      parsed.accessScope === "chat_v2"
        ? parsed.accessScope
        : undefined,
    scenarioId:
      typeof parsed.scenarioId === "string" ? parsed.scenarioId : null,
    returnPath: normalizeHostedOAuthReturnPath(
      typeof parsed.returnPath === "string"
        ? parsed.returnPath
        : typeof parsed.returnHash === "string"
          ? parsed.returnHash
          : null,
      parsed.surface,
    ),
    suppressErrorToast: parsed.suppressErrorToast === true,
    suppressSuccessToast: parsed.suppressSuccessToast === true,
    startedAt: parsed.startedAt,
  };
}

function readHostedOAuthPendingMarkersByServer(
  now = Date.now(),
): Record<string, HostedOAuthPendingMarker> {
  try {
    const raw = localStorage.getItem(HOSTED_OAUTH_PENDING_BY_SERVER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      localStorage.removeItem(HOSTED_OAUTH_PENDING_BY_SERVER_KEY);
      return {};
    }
    const valid: Record<string, HostedOAuthPendingMarker> = {};
    let changed = false;
    for (const [key, value] of Object.entries(parsed)) {
      const marker = parseHostedOAuthPendingMarker(value, now);
      if (marker) {
        valid[marker.serverName] = marker;
        if (key !== marker.serverName) changed = true;
      } else {
        changed = true;
      }
    }
    if (changed) {
      if (Object.keys(valid).length === 0) {
        localStorage.removeItem(HOSTED_OAUTH_PENDING_BY_SERVER_KEY);
      } else {
        localStorage.setItem(
          HOSTED_OAUTH_PENDING_BY_SERVER_KEY,
          JSON.stringify(valid),
        );
      }
    }
    return valid;
  } catch (error) {
    console.warn("Could not read per-server hosted OAuth pending markers", error);
    return {};
  }
}

export function writeHostedOAuthPendingMarker(
  marker: Omit<HostedOAuthPendingMarker, "startedAt">
): void {
  try {
    const nextMarker = buildHostedOAuthPendingMarker(marker);
    localStorage.setItem(
      HOSTED_OAUTH_PENDING_STORAGE_KEY,
      JSON.stringify(nextMarker),
    );
    const byServer = readHostedOAuthPendingMarkersByServer();
    byServer[nextMarker.serverName] = nextMarker;
    localStorage.setItem(
      HOSTED_OAUTH_PENDING_BY_SERVER_KEY,
      JSON.stringify(byServer),
    );
  } catch (error) {
    console.warn("Could not write hosted OAuth pending marker", error);
  }
}

export function readHostedOAuthPendingMarker(): HostedOAuthPendingMarker | null {
  try {
    const raw = localStorage.getItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
    if (!raw) return null;

    const marker = parseHostedOAuthPendingMarker(JSON.parse(raw));
    if (!marker) {
      localStorage.removeItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
      return null;
    }
    return marker;
  } catch {
    localStorage.removeItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
    return null;
  }
}

function isPluginSignInBinding(value: unknown): value is PluginSignInBinding {
  const binding = value as Partial<PluginSignInBinding> | null | undefined;
  return (
    typeof binding?.pluginVersionId === "string" &&
    binding.pluginVersionId.length > 0 &&
    typeof binding.componentKey === "string" &&
    binding.componentKey.length > 0
  );
}

/**
 * A callback that only stores a credential: a change to a server's
 * connections, or a plugin server's sign-in. It must never add or rewrite a
 * project server, which is what the ordinary completion path does.
 */
export function onlyStoresCredential(
  context: HostedOAuthPendingMarker | null | undefined,
): boolean {
  return !!(context?.connectionIntent || context?.pluginSignIn);
}

export function clearHostedOAuthPendingMarker(serverName?: string): void {
  if (!serverName) {
    localStorage.removeItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
    localStorage.removeItem(HOSTED_OAUTH_PENDING_BY_SERVER_KEY);
    return;
  }
  const byServer = readHostedOAuthPendingMarkersByServer();
  if (serverName in byServer) {
    delete byServer[serverName];
    if (Object.keys(byServer).length === 0) {
      localStorage.removeItem(HOSTED_OAUTH_PENDING_BY_SERVER_KEY);
    } else {
      localStorage.setItem(
        HOSTED_OAUTH_PENDING_BY_SERVER_KEY,
        JSON.stringify(byServer),
      );
    }
  }
  const current = readHostedOAuthPendingMarker();
  if (!current || current.serverName === serverName) {
    localStorage.removeItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
  }
}

export function clearHostedOAuthLegacyPendingKeys(): void {
  localStorage.removeItem(SCENARIO_OAUTH_PENDING_KEY);
  localStorage.removeItem(SCORE_OAUTH_PENDING_KEY);
}

export function clearHostedOAuthPendingState(serverName?: string): void {
  clearHostedOAuthPendingMarker(serverName);
  clearHostedOAuthLegacyPendingKeys();
}

function inferHostedOAuthSurfaceFromSessions(
  serverName: string,
  serverUrl: string | null
): HostedOAuthSurface | null {
  const hasScenarioLegacyPending = !!localStorage.getItem(
    SCENARIO_OAUTH_PENDING_KEY
  );
  if (hasScenarioLegacyPending) {
    return "scenario";
  }

  const scenarioSession = readScenarioSession();
  if (!scenarioSession) {
    return null;
  }

  const scenarioMatch = scenarioSession.payload.servers.some((server) =>
    matchesHostedOAuthServerIdentity(
      {
        serverName: server.serverName,
        serverUrl: server.serverUrl,
      },
      { serverName, serverUrl }
    )
  );

  return scenarioMatch ? "scenario" : null;
}

export function getHostedOAuthCallbackContext(): HostedOAuthCallbackContext | null {
  if (typeof window === "undefined") {
    return null;
  }

  // Scope MCP-OAuth callback detection to /oauth/callback (the MCP redirect_uri
  // from getRedirectUri()). WorkOS sign-in lands on /callback?code=… which
  // would otherwise be misread here and pair with a stale mcp-oauth-pending
  // marker, producing a ghost "Finishing OAuth…" gate after sign-in.
  //
  // The answer is read from the inbox `main.tsx` moved it into, not from
  // `window.location.search` — the address bar holds only `?oauth_pending=1`
  // by now. The inbox applies the same path scope.
  const urlParams = readOAuthCallbackParams();
  if (!urlParams || (!urlParams.get("code") && !urlParams.get("error"))) {
    return null;
  }

  const callbackState = urlParams.get("state");
  if (callbackState) {
    const byServer = readHostedOAuthPendingMarkersByServer();
    for (const marker of Object.values(byServer)) {
      if (
        localStorage.getItem(`mcp-oauth-issued-state-${marker.serverName}`) ===
        callbackState
      ) {
        return marker;
      }
    }
  }

  const pendingMarker = readHostedOAuthPendingMarker();
  if (pendingMarker) {
    return pendingMarker;
  }

  const serverName = // Mirrors OAUTH_PENDING_STORAGE_KEY in lib/oauth/mcp-oauth.ts; the
    // literal avoids a module edge here and is pinned by
    // lib/oauth/__tests__/oauth-callback-recovery.test.ts.
    localStorage.getItem("mcp-oauth-pending")?.trim() ?? "";
  if (!serverName) {
    return null;
  }

  const serverUrl = localStorage.getItem(`mcp-serverUrl-${serverName}`);
  const surface = inferHostedOAuthSurfaceFromSessions(serverName, serverUrl);
  if (!surface) {
    return null;
  }

  // Storage key name is retained for in-flight migration compatibility; new
  // values are normalized path targets, not hash routes.
  const storedReturnTarget = localStorage.getItem("mcp-oauth-return-hash");

  return {
    surface,
    organizationId: null,
    projectId: null,
    serverId: null,
    serverName,
    serverUrl,
    sessionId: null,
    accessScope: undefined,
    scenarioId: null,
    returnPath: normalizeHostedOAuthReturnPath(storedReturnTarget, surface),
    startedAt: Date.now(),
  };
}

export function resolveHostedOAuthReturnPath(
  context: Pick<HostedOAuthCallbackContext, "surface" | "returnPath">
): string {
  if (context.returnPath) {
    return (
      normalizeHostedOAuthReturnPath(context.returnPath, context.surface) ??
      routePaths.servers
    );
  }

  if (context.surface === "scenario") {
    const scenarioSession = readScenarioSession();
    // No session to return to: land on the User Testing surface rather than a
    // code name the visitor would read in their address bar.
    return scenarioSession
      ? `/${slugify(scenarioSession.payload.name)}`
      : routePaths.userTesting;
  }

  // A score visitor never asked to see the app. If the return path went
  // missing, send them back to the runner rather than to `/servers`, which
  // would drop them into a product they have not signed into.
  if (context.surface === "score") {
    return routePaths.embedScore;
  }

  return routePaths.servers;
}
