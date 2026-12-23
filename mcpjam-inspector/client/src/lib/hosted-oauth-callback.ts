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
const HOSTED_OAUTH_PENDING_SERVER_PREFIX = "mcp-hosted-oauth-pending:";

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

function hostedOAuthPendingServerKey(serverName: string): string {
  return `${HOSTED_OAUTH_PENDING_SERVER_PREFIX}${serverName}`;
}

function parsePendingMarker(raw: string): HostedOAuthPendingMarker | null {
  const parsed = JSON.parse(raw) as
    | (Partial<HostedOAuthPendingMarker> & { returnHash?: unknown })
    | null;
  return parsed &&
    typeof parsed.startedAt === "number" &&
    Date.now() - parsed.startedAt <= HOSTED_OAUTH_PENDING_TTL_MS
    ? pendingMarkerFields(parsed, parsed.startedAt)
    : null;
}

function readPendingMarker(storageKey: string): HostedOAuthPendingMarker | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const marker = parsePendingMarker(raw);
    if (!marker) localStorage.removeItem(storageKey);
    return marker;
  } catch {
    localStorage.removeItem(storageKey);
    return null;
  }
}

// Allow only callback metadata across redirects, even if a caller passes
// extra fields on the marker, connection intent or plugin binding.
function pendingMarkerFields(
  parsed: Partial<HostedOAuthPendingMarker> & { returnHash?: unknown },
  startedAt: number,
): HostedOAuthPendingMarker | null {
  if (
    !isHostedOAuthSurface(parsed.surface) ||
    typeof parsed.serverName !== "string"
  ) {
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
    startedAt,
  };
}

export function writeHostedOAuthPendingMarker(
  marker: Omit<HostedOAuthPendingMarker, "startedAt">,
): void {
  try {
    const fields = pendingMarkerFields(marker, Date.now());
    if (!fields) return;
    const serialized = JSON.stringify(fields);
    localStorage.setItem(HOSTED_OAUTH_PENDING_STORAGE_KEY, serialized);
    localStorage.setItem(
      hostedOAuthPendingServerKey(marker.serverName),
      serialized,
    );
  } catch (error) {
    console.warn("Could not write hosted OAuth pending marker", error);
  }
}

// Session creation can finish after another server has taken the global
// slot. Update only records that still belong to the original attempt.
export function attachHostedOAuthSession(
  attempt: HostedOAuthPendingMarker,
  sessionId: string,
): boolean {
  let attached = false;
  for (const key of [
    hostedOAuthPendingServerKey(attempt.serverName),
    HOSTED_OAUTH_PENDING_STORAGE_KEY,
  ]) {
    const current = readPendingMarker(key);
    if (
      !current ||
      current.startedAt !== attempt.startedAt ||
      current.serverName !== attempt.serverName ||
      current.projectId !== attempt.projectId ||
      current.serverId !== attempt.serverId ||
      current.sessionId !== attempt.sessionId
    ) {
      continue;
    }
    current.sessionId = sessionId;
    localStorage.setItem(key, JSON.stringify(current));
    attached = true;
  }
  return attached;
}

export function readHostedOAuthPendingMarker(): HostedOAuthPendingMarker | null {
  return readPendingMarker(HOSTED_OAUTH_PENDING_STORAGE_KEY);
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

export function clearHostedOAuthPendingMarker(
  serverName?: string,
  startedAt?: number,
): void {
  if (!serverName) {
    localStorage.removeItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
    const perServerKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(HOSTED_OAUTH_PENDING_SERVER_PREFIX)) {
        perServerKeys.push(key);
      }
    }
    for (const key of perServerKeys) {
      localStorage.removeItem(key);
    }
    return;
  }
  const serverKey = hostedOAuthPendingServerKey(serverName);
  if (startedAt !== undefined) {
    const existing = readPendingMarker(serverKey);
    if (existing && existing.startedAt !== startedAt) {
      return;
    }
  }
  localStorage.removeItem(serverKey);
  const current = readHostedOAuthPendingMarker();
  if (
    !current ||
    (current.serverName === serverName &&
      (startedAt === undefined || current.startedAt === startedAt))
  ) {
    localStorage.removeItem(HOSTED_OAUTH_PENDING_STORAGE_KEY);
  }
}

export function clearHostedOAuthLegacyPendingKeys(): void {
  localStorage.removeItem(SCENARIO_OAUTH_PENDING_KEY);
  localStorage.removeItem(SCORE_OAUTH_PENDING_KEY);
}

export function clearHostedOAuthPendingState(
  serverName?: string,
  startedAt?: number,
): void {
  clearHostedOAuthPendingMarker(serverName, startedAt);
  if (!serverName || !readHostedOAuthPendingMarker()) {
    clearHostedOAuthLegacyPendingKeys();
  }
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
    const statePrefix = "mcp-oauth-issued-state-";
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key?.startsWith(statePrefix)) continue;
      if (localStorage.getItem(key) !== callbackState) continue;
      const matchedServerName = key.slice(statePrefix.length);
      if (!matchedServerName) continue;
      const matchedMarker = readPendingMarker(
        hostedOAuthPendingServerKey(matchedServerName),
      );
      if (matchedMarker) return matchedMarker;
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
