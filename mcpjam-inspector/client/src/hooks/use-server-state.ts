import { credentialFailureMessage } from "@/lib/credential-refusal";
import { authorizationFlowDigest } from "@/lib/oauth/flow-digest";
import {
  cancelPendingChatScopeStepUpForCallback,
  isStaleChatAuthCallback,
} from "@/lib/scope-step-up-pending";
import {
  serverCheckQueue,
  isServerCheckQueueError,
} from "@/lib/server-check-queue";
import { startDesktopOperation } from "@/lib/desktop-diagnostics";
import { checkProjectOAuthAccess } from "@/lib/oauth/project-oauth-access";
import { buildElectronMcpCallbackUrl } from "@/lib/electron-mcp-callback";
import {
  consumeOAuthCallbackParams,
  readOAuthCallbackAttempt,
  readOAuthCallbackParams,
} from "@/lib/oauth-callback-inbox";
import { readPendingChatScopeStepUp } from "@/lib/scope-step-up-pending";
import type { ConnectionIntent } from "@/shared/oauth-connections";
import {
  notifyOAuthConnectionsChanged,
  OAUTH_CONNECTIONS_CHANGED,
  listOAuthConnections,
} from "@/lib/apis/web/oauth-connections";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type Dispatch,
} from "react";
import { useConvex } from "convex/react";
import { toast } from "@/lib/toast";
import type {
  HttpServerConfig,
  MCPServerConfig,
  NormalizedError,
} from "@mcpjam/sdk/browser";
import {
  describeAsSlug,
  isKnownProtocolVersion,
  isStatelessProtocolVersion,
  readXaaEnterprisePolicy,
} from "@mcpjam/sdk/browser";
import { normalizeRegistrationMode } from "@/shared/xaa.js";
import type {
  AgentServerInfo,
  AppAction,
  AppState,
  ServerWithName,
  Project,
} from "@/state/app-types";
import {
  testConnection,
  deleteServer,
  listServers,
  reconnectServer,
  getInitializationInfo,
} from "@/state/mcp-api";
import {
  ensureAuthorizedForReconnect,
  type OAuthResult,
} from "@/state/oauth-orchestrator";
import {
  MOCK_SIGN_IN_FLOW,
  mockSignInAgainTarget,
  mockSignInTarget,
} from "@/state/mock-sign-in";
import {
  resolveOAuthProtocolSelection,
  type ServerFormData,
} from "@/shared/types.js";
import { toMCPConfig } from "@/state/server-helpers";
import {
  completeHostedOAuthCallback,
  handleOAuthCallback,
  clearOAuthData,
  clearPendingOAuthAttempt,
  initiateOAuth,
  readStoredOAuthConfig,
  OAUTH_PENDING_STORAGE_KEY,
} from "@/lib/oauth/mcp-oauth";
import {
  cancelSignIn,
  findPendingSignInByState,
  finishSignIn,
  getPendingSignIn,
  registerSignInProject,
  withSignIn,
  type SignInClaim,
} from "@/lib/oauth/sign-in-claims";
import {
  notifySignInPending,
  signInPendingMessage,
} from "@/lib/oauth/sign-in-pending-notice";
import { OAUTH_AUTHORIZATION_CANCELLED_MESSAGE } from "@/lib/hosted-oauth-resume";
import { mayExchangeTokensOnBackend } from "@/lib/oauth/token-exchange-route";
import {
  buildOAuthRequest,
  selectStoredResourceUrl,
  type BuiltOAuthRequest,
} from "@/lib/oauth/oauth-request";
import {
  importHostedOAuthTokens,
  normalizeImportHostedOAuthTokens,
} from "@/lib/apis/hosted-oauth-import-tokens-api";
import type { OAuthTrace } from "@/lib/oauth/oauth-trace";
import {
  autoOAuthEscalation,
  type AutoEscalationIdentity,
} from "@/lib/oauth/auto-oauth-escalation";
import {
  clearHostedOAuthPendingState,
  getHostedOAuthCallbackContext,
  onlyStoresCredential,
  readHostedOAuthPendingMarker,
  resolveHostedOAuthReturnPath,
  writeHostedOAuthPendingMarker,
} from "@/lib/hosted-oauth-callback";
import { cancelPendingDirectScopeStepUpReplayForCallback } from "@/lib/scope-step-up-replay";
import { registerScopeStepUpHostBridge } from "@/lib/scope-step-up";
import { markOnboardingSignInCompleted } from "@/lib/plugin-onboarding-intent";
import {
  noteSignInCallbackFailed,
  registerAuthChallengeHostProfile,
  settleSignInCallback,
} from "@/lib/auth-challenge-lifecycle";
import { connectionIntentForBinding } from "@/lib/scope-step-up-credential";
import { HOSTED_MODE } from "@/lib/config";
import {
  connectOutcomeTracker,
  type QueuedReconnectTiming,
  ServerMappingMissingError,
  resolveConnectFailureNormalized,
} from "@/lib/connect-outcome-telemetry";
import {
  projectScopedDispatch,
  useIsProjectStillOpen,
} from "@/state/project-scoped-dispatch";
import {
  FIRST_RUN_OAUTH_CANCELLED_EVENT,
  getFirstRunOAuthReturnServerName,
} from "@/lib/first-run-oauth-return";
import { isPrivateNetworkUrl } from "@/shared/private-address";
import { resolveXaaIdentitySaveFields } from "@/lib/xaa/identity";
import { validateServerFormData } from "@/lib/server-form-validation";
import {
  injectHostedServerMapping,
  tryGetHostedServerDisplayName,
  tryResolveProjectServer,
} from "@/lib/apis/web/context";
import type { OAuthTestProfile } from "@/lib/oauth/profile";
import { authFetch } from "@/lib/session-token";
import {
  useCurrentLocationParts,
  captureCurrentReturnPath,
  isDebugOAuthCallbackPath,
  navigateApp,
  normalizeReturnTargetPath,
  routePaths,
} from "@/lib/app-navigation";
import { useProjectClientConfigSyncPending } from "./use-project-client-config-sync-pending";
import { useUIPlaygroundStore } from "@/stores/ui-playground-store";
import { useServerMutations, type RemoteServer } from "./useProjects";
import { useServerConnectionOperations } from "./use-server-connection-operations";
import { indexProjectServersByName } from "@/lib/project-servers-by-name";
import { writeCliSignInReturnPath } from "@/lib/cli-signin-return-path";
import {
  CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE,
  PROJECT_NOT_PROVISIONED_ERROR_MESSAGE,
  getEffectiveProjectConnectionDefaults,
  mergeProjectConnectionHeaders,
} from "@/lib/client-config";
import { resolveEffectiveClientCapabilities } from "@/lib/effective-client";
import {
  type HostConfigDtoV2,
  type McpProtocolVersion,
} from "@/lib/client-config-v2";
import { resolveServerConnectionSettings } from "@/lib/client-connection-resolve";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { standardEventProps } from "@/lib/PosthogUtils";
import { track } from "@/lib/analytics";
import {
  isProtocolVersionPinFailure,
  reconnectPastUnsupportedHostPin,
} from "@/lib/protocol-version-pin";
import { toastServerConnectionFailure } from "@/lib/server-error-toast";
import { buildHostFocusTabPath } from "@/components/hosts/host-verify-deep-link";
import { usePreviewedHostId } from "@/hooks/use-previewed-client-id";
import type { ConnectionDefaults } from "@/shared/connection-defaults";

export interface HostedServerWriteTarget {
  projectId: string;
  serverId: string;
  publishedPluginId?: string | null;
}

function extractRequestHeaders(
  requestInit: RequestInit | undefined,
): Record<string, string> | undefined {
  const headers = requestInit?.headers;
  if (!headers || typeof headers !== "object") {
    return undefined;
  }

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }

  if (Array.isArray(headers)) {
    return Object.fromEntries(
      headers.filter(
        (entry): entry is [string, string] =>
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          typeof entry[1] === "string",
      ),
    );
  }

  return Object.fromEntries(
    Object.entries(headers).filter(([, value]) => typeof value === "string"),
  ) as Record<string, string>;
}

function hasBearerAuthorizationHeader(
  headers?: Record<string, string>,
): boolean {
  if (!headers) {
    return false;
  }

  return Object.entries(headers).some(
    ([key, value]) =>
      key.trim().toLowerCase() === "authorization" &&
      value.trim().toLowerCase().startsWith("bearer "),
  );
}

function getRedactedConfigFlag(
  config: unknown,
  flag: "hasBearerToken",
): boolean {
  return (
    !!config &&
    typeof config === "object" &&
    (config as Record<string, unknown>)[flag] === true
  );
}

function getServerBearerTokenState(
  server: ServerWithName | undefined,
): boolean | undefined {
  if (!server) {
    return undefined;
  }

  const config = server.config as {
    requestInit?: RequestInit;
    hasBearerToken?: true;
  };
  if (
    getRedactedConfigFlag(config, "hasBearerToken") ||
    hasBearerAuthorizationHeader(extractRequestHeaders(config.requestInit))
  ) {
    return true;
  }

  return server.hasBearerToken;
}

function omitAuthorizationHeader(
  headers?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) {
    return undefined;
  }

  const sanitized = Object.fromEntries(
    Object.entries(headers).filter(
      ([key, value]) =>
        key.toLowerCase() !== "authorization" && typeof value === "string",
    ),
  );

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function mergeOAuthCallbackServerConfig(
  existingConfig: MCPServerConfig | undefined,
  callbackConfig: HttpServerConfig,
): HttpServerConfig {
  const existingHttpConfig =
    existingConfig && "url" in existingConfig ? existingConfig : undefined;
  const mergedHeaders = {
    ...(omitAuthorizationHeader(
      extractRequestHeaders(existingHttpConfig?.requestInit),
    ) ?? {}),
    ...(omitAuthorizationHeader(
      extractRequestHeaders(callbackConfig.requestInit),
    ) ?? {}),
  };
  const nextRequestInit =
    existingHttpConfig?.requestInit || callbackConfig.requestInit
      ? {
          ...(existingHttpConfig?.requestInit ?? {}),
          ...(callbackConfig.requestInit ?? {}),
        }
      : undefined;
  if (nextRequestInit) {
    if (Object.keys(mergedHeaders).length > 0) {
      nextRequestInit.headers = mergedHeaders;
    } else {
      delete nextRequestInit.headers;
    }
  }

  return {
    ...(existingHttpConfig ?? {}),
    ...callbackConfig,
    ...(nextRequestInit ? { requestInit: nextRequestInit } : {}),
    timeout: callbackConfig.timeout ?? existingHttpConfig?.timeout,
    capabilities:
      callbackConfig.capabilities ?? existingHttpConfig?.capabilities,
    clientCapabilities:
      callbackConfig.clientCapabilities ??
      existingHttpConfig?.clientCapabilities ??
      callbackConfig.capabilities ??
      existingHttpConfig?.capabilities,
  } as HttpServerConfig;
}

function stripAuthorizationFromHttpConfig(
  config: HttpServerConfig,
): HttpServerConfig {
  const headers = omitAuthorizationHeader(
    extractRequestHeaders(config.requestInit),
  );
  const requestInit = config.requestInit
    ? {
        ...config.requestInit,
      }
    : undefined;
  if (requestInit) {
    if (headers) {
      requestInit.headers = headers;
    } else {
      delete requestInit.headers;
    }
  }
  return {
    ...config,
    ...(requestInit ? { requestInit } : {}),
  };
}

/**
 * Saves OAuth-related configuration to localStorage for reconnection purposes.
 * This persists server URL, scopes, headers, and non-secret client metadata.
 */
function saveOAuthConfigToLocalStorage(formData: ServerFormData): void {
  if (HOSTED_MODE) {
    return;
  }

  if (formData.type !== "http" || !formData.useOAuth || !formData.url) {
    return;
  }

  localStorage.setItem(`mcp-serverUrl-${formData.name}`, formData.url);

  const oauthConfig: Record<string, unknown> = {};
  const existingOAuthConfig = readStoredOAuthConfig(formData.name);
  const protocolMode = formData.oauthProtocolMode ?? "auto";
  const registrationMode =
    formData.registrationMode ??
    (formData.clientId || formData.clientSecret ? "preregistered" : "auto");

  oauthConfig.protocolMode = protocolMode;
  oauthConfig.registrationMode = registrationMode;
  if (protocolMode !== "auto") {
    oauthConfig.protocolVersion = protocolMode;
  }
  if (formData.oauthScopes && formData.oauthScopes.length > 0) {
    oauthConfig.scopes = formData.oauthScopes;
  }
  const hasExplicitHeaderPatch = Object.prototype.hasOwnProperty.call(
    formData.secretPatch ?? {},
    "headers",
  );
  const customHeaders = hasExplicitHeaderPatch
    ? (formData.secretPatch?.headers ?? {})
    : {
        ...(existingOAuthConfig.customHeaders ?? {}),
        ...(formData.headers ?? {}),
      };
  if (Object.keys(customHeaders).length > 0) {
    oauthConfig.customHeaders = customHeaders;
  }
  if (formData.registryServerId) {
    oauthConfig.registryServerId = formData.registryServerId;
  }
  if (registrationMode !== "auto") {
    oauthConfig.registrationStrategy = registrationMode;
  }
  if (existingOAuthConfig.resourceUrl) {
    oauthConfig.resourceUrl = existingOAuthConfig.resourceUrl;
  }
  if (Object.keys(oauthConfig).length > 0) {
    localStorage.setItem(
      `mcp-oauth-config-${formData.name}`,
      JSON.stringify(oauthConfig),
    );
  }

  if (formData.clientId) {
    const clientInfo: Record<string, string> = {};
    if (formData.clientId) {
      clientInfo.client_id = formData.clientId;
    }
    localStorage.setItem(
      `mcp-client-${formData.name}`,
      JSON.stringify(clientInfo),
    );
  } else {
    localStorage.removeItem(`mcp-client-${formData.name}`);
  }
}

export { buildElectronMcpCallbackUrl } from "@/lib/electron-mcp-callback";

const OAUTH_CONNECTION_RETRY_DELAY_MS = 1500;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function readStoredClientCredentials(serverName: string): {
  clientId?: string;
  clientSecret?: string;
} {
  try {
    const raw = localStorage.getItem(`mcp-client-${serverName}`);
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "client_secret" in parsed) {
      const sanitized = Object.fromEntries(
        Object.entries(parsed).filter(([key]) => key !== "client_secret"),
      );
      localStorage.setItem(
        `mcp-client-${serverName}`,
        JSON.stringify(sanitized),
      );
    }
    return {
      clientId:
        typeof parsed?.client_id === "string" && parsed.client_id.trim() !== ""
          ? parsed.client_id
          : undefined,
    };
  } catch {
    return {};
  }
}

function parseOAuthScopes(scopes?: string): string[] | undefined {
  const parsed = scopes
    ?.split(/[,\s]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  return parsed && parsed.length > 0 ? parsed : undefined;
}

function profileHeadersToRecord(
  headers?: Array<{ key: string; value: string }>,
): Record<string, string> | undefined {
  const entries = headers
    ?.map(({ key, value }) => [key.trim(), value] as const)
    .filter(([key, value]) => key && value);

  return entries && entries.length > 0
    ? Object.fromEntries(entries)
    : undefined;
}

function buildResolvedOAuthProfile(input: {
  serverName: string;
  serverUrl: string;
  existingProfile?: OAuthTestProfile;
  storedOAuthConfig: ReturnType<typeof readStoredOAuthConfig>;
  storedClientCredentials: ReturnType<typeof readStoredClientCredentials>;
  oauthResourceUrl?: string;
}): OAuthTestProfile | undefined {
  const existingProfile = input.existingProfile;
  const storedOAuthConfig = input.storedOAuthConfig;
  const storedClientCredentials = input.storedClientCredentials;

  const protocolVersion =
    existingProfile?.protocolVersion ??
    storedOAuthConfig.protocolVersion ??
    (storedOAuthConfig.protocolMode && storedOAuthConfig.protocolMode !== "auto"
      ? storedOAuthConfig.protocolMode
      : undefined);
  const registrationStrategy =
    existingProfile?.registrationStrategy ??
    storedOAuthConfig.registrationStrategy ??
    (storedOAuthConfig.registrationMode &&
    storedOAuthConfig.registrationMode !== "auto"
      ? storedOAuthConfig.registrationMode
      : undefined);

  if (!protocolVersion || !registrationStrategy) {
    return existingProfile;
  }

  const customHeaders = existingProfile?.customHeaders?.length
    ? existingProfile.customHeaders
    : Object.entries(storedOAuthConfig.customHeaders ?? {}).map(
        ([key, value]) => ({
          key,
          value,
        }),
      );

  return {
    serverUrl: input.serverUrl,
    resourceUrl:
      input.oauthResourceUrl ??
      existingProfile?.resourceUrl ??
      storedOAuthConfig.resourceUrl ??
      "",
    clientId:
      existingProfile?.clientId ?? storedClientCredentials.clientId ?? "",
    clientSecret: "",
    scopes:
      existingProfile?.scopes ?? storedOAuthConfig.scopes?.join(",") ?? "",
    customHeaders,
    protocolVersion,
    registrationStrategy,
  };
}

function buildOAuthProfileFromFormData(
  formData: ServerFormData,
  existingProfile?: OAuthTestProfile,
): OAuthTestProfile | undefined {
  // XAA reuses this profile as the carrier for its resource-AS client id /
  // scopes / resource url, so it is built for XAA too (not just OAuth).
  if (
    formData.type !== "http" ||
    !(formData.useOAuth || formData.useXaa) ||
    !formData.url
  ) {
    return undefined;
  }

  const { protocolVersion } = resolveOAuthProtocolSelection({
    mode: formData.oauthProtocolMode,
    legacyProtocolVersion: existingProfile?.protocolVersion,
    wireProtocolVersion: formData.mcpProtocolVersionOverride,
  });
  const registrationStrategy =
    formData.registrationMode && formData.registrationMode !== "auto"
      ? formData.registrationMode
      : ((formData.clearClientSecret
          ? "dcr"
          : existingProfile?.registrationStrategy) ??
        (formData.clientId || formData.clientSecret || formData.hasClientSecret
          ? "preregistered"
          : "dcr"));
  const customHeaders = Object.entries(formData.headers ?? {})
    .filter(([key, value]) => key.trim() && value)
    .map(([key, value]) => ({ key, value }));

  return {
    serverUrl: formData.url,
    resourceUrl: existingProfile?.resourceUrl ?? "",
    clientId: formData.clientId ?? existingProfile?.clientId ?? "",
    clientSecret: "",
    scopes: formData.oauthScopes?.join(",") ?? existingProfile?.scopes ?? "",
    customHeaders,
    protocolVersion,
    registrationStrategy,
  };
}

function restorePathAfterOAuthCallback(
  currentPathname: string,
  savedTarget: string,
): string {
  const basePath =
    currentPathname === "/oauth/callback"
      ? routePaths.servers
      : currentPathname;
  return savedTarget
    ? normalizeReturnTargetPath(savedTarget, basePath)
    : basePath;
}

function requiresFreshOAuthAuthorization(error: unknown): boolean {
  const errorMessage =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";

  if (!errorMessage) {
    return false;
  }

  const normalized = errorMessage.toLowerCase();
  return (
    normalized.includes("requires oauth authentication") ||
    normalized.includes("no hosted oauth credential found") ||
    normalized.includes(
      "stored hosted oauth credential is missing refresh_token",
    ) ||
    (normalized.includes("authentication failed") &&
      normalized.includes("invalid_token"))
  );
}

/**
 * Structured-first detection of "this connect needs an interactive OAuth
 * flow". The connect surfaces tag a live 401 from a discover attempt
 * (non-XAA auto, no stored token) with `oauthRequired: true` — top-level on
 * the local envelope (respondWithLocalRouteError spreads details), threaded
 * through `safeValidateHostedServer` on the hosted one. The string heuristic
 * stays as the fallback for pre-tagging server responses and thrown errors.
 */
function connectFailureRequiresOAuth(
  result: { error?: string; oauthRequired?: unknown } | null | undefined,
): boolean {
  if (result?.oauthRequired === true) return true;
  return requiresFreshOAuthAuthorization(result?.error);
}

export function shouldRetryOAuthConnectionFailure(
  errorMessage?: string,
): boolean {
  if (!errorMessage) {
    return false;
  }

  const normalized = errorMessage.toLowerCase();
  if (
    normalized.includes("authentication failed") ||
    normalized.includes("invalid_client") ||
    normalized.includes("unauthorized_client")
  ) {
    return false;
  }

  return (
    normalized.includes("request timed out") ||
    normalized.includes("streamable http error") ||
    (normalized.includes("non-200 status code") && normalized.includes("404"))
  );
}

interface LoggerLike {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
  debug: (message: string, meta?: Record<string, unknown>) => void;
}

interface RegistryOAuthConfigResponse {
  clientId?: string;
  scopes?: string[];
}

interface ResolvedOAuthInitiationInputs {
  clientId?: string;
  clientSecret?: string;
  hasClientSecret: boolean;
  registryServerId?: string;
  scopes?: string[];
  useRegistryOAuthProxy: boolean;
}

interface UseServerStateParams {
  appState: AppState;
  dispatch: Dispatch<AppAction>;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** True when a signed-in WorkOS user is present (not guest Convex-only auth). */
  hasSignedInUser: boolean;
  currentUserId: string | null;
  oauthProjectIds?: ReadonlySet<string>;
  isAuthLoading: boolean;
  isLoadingProjects: boolean;
  activeOrganizationId?: string;
  /**
   * Re-applies an organization as the user's explicit selection. Called when
   * an OAuth callback settles, with the organization the flow was pinned to,
   * so the post-callback UI returns to the org the user connected from
   * (routes like /servers carry no org of their own).
   */
  restoreActiveOrganizationId?: (organizationId: string) => void;
  effectiveProjects: Record<string, Project>;
  effectiveActiveProjectId: string;
  activeProjectServersFlat: RemoteServer[] | undefined;
  /**
   * The active project default hostConfig's mcpProfile envelope, when
   * one is set. Supplied by `use-app-state` via the
   * `hostConfigsV2.getProjectDefault` query. `undefined` means "use SDK
   * defaults" — preserves historical wire behavior on /api/mcp/connect
   * for users who haven't opted into mcpProfile. Forwarded by every
   * resolver-path connect site into ConnectionDefaults so the SDK pins
   * clientInfo / supportedProtocolVersions accordingly.
   */
  activeMcpProfile?: import("@/lib/client-config-v2").HostConfigMcpProfileV1;
  /**
   * When a named host is active (e.g. selected in ChatTabV2 or HostBuilderView
   * preview), its connectionDefaults replace the project-level connection
   * defaults in `withProjectConnectionDefaults`. Per-server overrides are
   * applied when the call site also supplies the `serverId`.
   */
  activeHostConfig?: HostConfigDtoV2;
  /**
   * The selected client's id. Unlike `activeHostConfig.id`, which names one
   * saved revision of the config, it stays the same when the client is edited.
   */
  activeHostId?: string;
  requestSignIn?: (returnPath?: string) => void | Promise<void>;
  logger: LoggerLike;
}

export type PersistRuntimeServerResult =
  | "noop"
  | "pending"
  | "persisted"
  | "skipped_existing_name"
  | "skipped_project_servers_unresolved"
  | "failed";

const PROJECT_SERVERS_SNAPSHOT_WAIT_MS = 10_000;
/** Must stay below Vitest's default 30s test timeout so callers can finish after a full wait + margin. */
const PROJECT_SERVER_ECHO_WAIT_MS = 25_000;
const PROJECT_SERVERS_POLL_MS = 100;
const SERVER_PROJECT_ORG_MISMATCH_ERROR_MESSAGE =
  "Cannot save server: the selected project is not in the active organization. Refresh and try again.";
const OAUTH_PROJECT_BINDING_ERROR_MESSAGE =
  "Could not load the saved OAuth settings. Reopen the project and try again.";

function remoteServerBelongsToProject(
  server: RemoteServer,
  projectId: string | null | undefined,
): boolean {
  if (!projectId) return false;
  const rowProjectId = (server as { projectId?: string }).projectId;
  return !rowProjectId || rowProjectId === projectId;
}

export interface ServerUpdateResult {
  ok: boolean;
  serverName: string;
}

export type EnsureServerConnectionStatus =
  | "connected"
  | "failed"
  | "missing"
  | "reauth"
  // A newer connect/reconnect op for the same server started while this one
  // was in flight (stale op token). The connection isn't failing — it's just
  // still in progress under the newer op, which now owns the outcome. Callers
  // should treat this as "leave it alone", NOT as a reconnect failure, so it
  // never surfaces a spurious "Failed to reconnect" toast.
  | "superseded";

export interface EnsureServerConnectionResult {
  status: EnsureServerConnectionStatus;
  error?: string;
  credentialFailure?: string;
}

interface ConnectOptions {
  suppressErrorToast?: boolean;
  suppressSuccessToast?: boolean;
  // Exact row to save to, for a rename: the new name is not in the
  // project-server snapshot yet, and a name lookup would fall through
  // to create-if-missing, which returns the row without the edit.
  hostedWriteTarget?: HostedServerWriteTarget;
  onConfigSaved?: () => void;
  requestOAuthAuthorization?: (
    serverName: string,
  ) => Promise<
    | boolean
    | Pick<
        ServerFormData,
        | "authMethod"
        | "oauthProtocolMode"
        | "registrationMode"
        | "oauthScopes"
        | "clientId"
        | "clientSecret"
        | "clearClientSecret"
        | "oauthAllowPathScopedIssuer"
      >
  >;
  signIn?: SignInClaim;
}

const superseded = new DOMException("Superseded reconnect", "AbortError");
interface QueuedReconnect extends QueuedReconnectTiming {
  pending?: Promise<EnsureServerConnectionResult>;
  token?: number;
  controller: AbortController;
}

interface ReconnectServerInternalOptions {
  queueSignal?: AbortSignal;
  forceOAuthFlow?: boolean;
  connectionIntent?: ConnectionIntent;
  allowInteractiveOAuthFlow?: boolean;
  select?: boolean;
  suppressErrors?: boolean;
  suppressSuccessToast?: boolean;
  negotiateUnsupportedHostPin?: boolean;
  /** Finds the account a forced sign-in replaces, once the server is claimed. */
  resolveConnectionIntent?: () => Promise<ConnectionIntent | undefined>;
  signIn?: SignInClaim;
}

type StatelessProtocolConnectAttempt =
  | "direct"
  | "forced_oauth"
  | "synced_oauth_credentials"
  | "authorized_reconnect"
  | "protocol_revalidation";

type StatelessProtocolConnectMetadata = ReturnType<
  typeof standardEventProps
> & {
  mcp_protocol_version: McpProtocolVersion;
  protocol_pin_source: "server_override" | "host_default" | "unknown";
  connection_transport: string;
  auth_mode: "oauth" | "bearer" | "none" | "unknown";
  hosted_mode: boolean;
  has_project_context: boolean;
  has_host_config: boolean;
  has_mcp_profile: boolean;
  has_timeout_ms: boolean;
  connection_defaults_header_count: number;
  client_capability_count: number;
  has_client_info: boolean;
  supported_protocol_version_count: number;
  reconnect_attempt: StatelessProtocolConnectAttempt;
  reconnect_attempt_index: number;
  reconnect_select: boolean;
  reconnect_suppressed_errors: boolean;
  allow_interactive_oauth_flow: boolean;
  had_synced_oauth_retry: boolean;
};

type StatelessProtocolConnectTelemetry = {
  attempt?: StatelessProtocolConnectAttempt;
  attemptIndex?: number;
  select?: boolean;
  suppressErrors?: boolean;
  allowInteractiveOAuthFlow?: boolean;
  hadSyncedOAuthRetry?: boolean;
  capture?: (metadata: StatelessProtocolConnectMetadata) => void;
};

function getConnectionTransport(serverConfig: MCPServerConfig): string {
  const configuredType = (serverConfig as { type?: unknown }).type;
  if (typeof configuredType === "string" && configuredType.trim() !== "") {
    return configuredType;
  }
  if ("url" in serverConfig) return "http";
  if ("command" in serverConfig) return "stdio";
  return "unknown";
}

/**
 * The single source of truth for a connection's effective wire protocol
 * version. Every server-specific signal beats the broad host default; the
 * host default is a blanket setting used only when nothing server-specific
 * applies. Used by both the connect resolver and the connected-server
 * revalidation effect so the "which version" answer can't drift between
 * "what we connect with" and "when we re-test".
 *
 * Precedence: explicit per-server override → explicit pin on the config being
 * connected → explicit pin on the canonical stored `server.config` (recovers
 * the pin when a caller passes a rebuilt URL-only config) → a legacy record's
 * concrete OAuth profile → host default, unless the server turned that default
 * down (`unsupportedHostProtocolPin`). A canonical Auto record never turns its
 * last resolved profile back into a wire pin.
 */
export function resolveEffectiveWireProtocolVersion(input: {
  serverConfig: MCPServerConfig | undefined;
  server: ServerWithName | undefined;
  serverOverride: McpProtocolVersion | undefined;
  hostPin: McpProtocolVersion | undefined;
}): McpProtocolVersion | undefined {
  const { serverConfig, server, serverOverride, hostPin } = input;
  const readConfigPin = (
    config: MCPServerConfig | undefined,
  ): McpProtocolVersion | undefined => {
    const raw =
      config && "mcpProtocolVersion" in config
        ? config.mcpProtocolVersion
        : undefined;
    return typeof raw === "string" && isKnownProtocolVersion(raw)
      ? raw
      : undefined;
  };
  const configPin = readConfigPin(serverConfig);
  // Fall back to the canonical stored config so a probe/reconnect that was
  // handed a slim URL-only config (which drops the pin) still recovers the
  // wire era the server was saved with.
  const canonicalConfigPin = readConfigPin(server?.config);
  const canonicalOauthMode = server?.oauthProtocolMode;
  const oauthProfilePin: McpProtocolVersion | undefined =
    server?.useOAuth === true &&
    server.oauthFlowProfile?.protocolVersion === "2026-07-28" &&
    (canonicalOauthMode === undefined || canonicalOauthMode === "2026-07-28")
      ? "2026-07-28"
      : undefined;
  return (
    serverOverride ??
    configPin ??
    canonicalConfigPin ??
    oauthProfilePin ??
    (hostPin === server?.unsupportedHostProtocolPin ? undefined : hostPin)
  );
}

function countRecordKeys(value: unknown): number {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.keys(value).length
    : 0;
}

export interface EnsureServersReadyResult {
  readyServerNames: string[];
  missingServerNames: string[];
  failedServerNames: string[];
  failedServerErrors?: Record<string, string>;
  reauthServerNames: string[];
}

/**
 * The ONLY channel by which secrets travel from form data to persistence.
 *
 * `syncServerToConvex` writes `env` / `headers` exclusively from what this
 * returns, and reads key PRESENCE as intent (absent = leave alone, `{}` =
 * clear, value = replace). Plain `formData.env` / `formData.headers` never
 * reach it — they configure the in-memory connection only — which is the trap
 * every import-shaped producer has to know about; see `ServerFormData.secretPatch`.
 *
 * Extracted and exported so that contract is unit-testable in one place rather
 * than re-derived inline by each caller.
 */
export function buildSecretSyncOptions(formData: ServerFormData): {
  clientSecret?: string;
  clearClientSecret?: boolean;
  clearXaaConfig?: boolean;
  env?: Record<string, string>;
  headers?: Record<string, string>;
} {
  return {
    ...(formData.clientSecret ? { clientSecret: formData.clientSecret } : {}),
    ...(formData.clearClientSecret ? { clearClientSecret: true } : {}),
    // One-shot XAA-config reset (modal moved the server off XAA).
    ...(formData.clearXaaConfig ? { clearXaaConfig: true } : {}),
    ...(formData.secretPatch?.env !== undefined
      ? { env: formData.secretPatch.env }
      : {}),
    ...(formData.secretPatch?.headers !== undefined
      ? { headers: formData.secretPatch.headers }
      : {}),
  };
}

/**
 * What a `syncServerToConvex` call did. A bare `string | undefined` could not
 * separate "nothing was written" from "written, here is the id", so callers
 * that only checked truthiness reported success for a save that never happened.
 *
 * `not-saved` deliberately covers every pre-existing way the sync declines to
 * return an id — no authenticated actor, no project, or a failed write —
 * because callers already treat those alike. Only
 * `workspace-name-taken` is new: the name belongs to another project in this
 * workspace, no retry will clear it, and the user has to rename.
 */
type ServerSyncResult =
  | { ok: true; projectId: string; serverId: string }
  | { ok: false; reason: "not-saved" }
  | { ok: false; reason: "workspace-name-taken"; takenByProjectId?: string };

const SERVER_NOT_SAVED: ServerSyncResult = { ok: false, reason: "not-saved" };

export function useServerState({
  appState,
  dispatch: rawDispatch,
  isLoading,
  isAuthenticated,
  hasSignedInUser,
  currentUserId = null,
  oauthProjectIds,
  isAuthLoading,
  isLoadingProjects,
  activeOrganizationId,
  restoreActiveOrganizationId,
  effectiveProjects,
  effectiveActiveProjectId,
  activeProjectServersFlat,
  activeMcpProfile,
  activeHostConfig,
  activeHostId,
  requestSignIn,
  logger,
}: UseServerStateParams) {
  const localProjectId = isAuthenticated ? undefined : appState.activeProjectId;
  const isOpenProjectKnown =
    !isAuthLoading && (!isAuthenticated || !isLoadingProjects);
  const isProjectStillOpen = useIsProjectStillOpen(
    isOpenProjectKnown ? effectiveActiveProjectId : null,
  );
  const dispatch = useMemo(
    () =>
      connectOutcomeTracker.wrapDispatch(
        projectScopedDispatch(rawDispatch, isProjectStillOpen),
      ),
    [rawDispatch, isProjectStillOpen],
  );
  const callbackLocation = useCurrentLocationParts();
  // Every pending callback page has the same URL, so the callback effect keys
  // on the inbox's attempt id too: a second answer deposited onto the same
  // `/oauth/callback?oauth_pending=1` (a second desktop callback) runs it.
  const oauthCallbackAttempt = readOAuthCallbackAttempt();
  const oauthAccessRef = useRef({
    loading: isAuthLoading,
    userId: currentUserId,
    projectIds: oauthProjectIds,
  });
  oauthAccessRef.current = {
    loading: isAuthLoading,
    userId: currentUserId,
    projectIds: oauthProjectIds,
  };
  const isUserReady = useDbUserReady();
  const convex = useConvex();
  const {
    createServerIfMissing: convexCreateServerIfMissing,
    updateServer: convexUpdateServer,
    createServerWithClientSecret: convexCreateServerWithClientSecret,
    updateServerWithClientSecret: convexUpdateServerWithClientSecret,
    deleteServer: convexDeleteServer,
  } = useServerMutations();

  // Which client the toast's "Change protocol version" should open. Held in a
  // ref because the connect callback is memoized on a long dependency list and
  // this is read only at click time — adding it as a dep would rebuild that
  // callback on every host preview switch for a value nothing else uses.
  const [previewedHostIdForToast] = usePreviewedHostId(
    effectiveActiveProjectId ?? null,
  );
  const previewedHostIdRef = useRef(previewedHostIdForToast);
  previewedHostIdRef.current = previewedHostIdForToast;

  const hasSignedInUserRef = useRef(hasSignedInUser);
  hasSignedInUserRef.current = hasSignedInUser;
  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;
  const isUserReadyRef = useRef(isUserReady);
  isUserReadyRef.current = isUserReady;
  const isAuthLoadingRef = useRef(isAuthLoading);
  isAuthLoadingRef.current = isAuthLoading;
  const isLoadingProjectsRef = useRef(isLoadingProjects);
  isLoadingProjectsRef.current = isLoadingProjects;
  const effectiveActiveProjectIdRef = useRef(effectiveActiveProjectId);
  effectiveActiveProjectIdRef.current = effectiveActiveProjectId;
  const activeOrganizationIdRef = useRef(activeOrganizationId);
  activeOrganizationIdRef.current = activeOrganizationId;
  const effectiveProjectsRef = useRef(effectiveProjects);
  effectiveProjectsRef.current = effectiveProjects;
  const appStateServersRef = useRef(appState.servers);
  appStateServersRef.current = appState.servers;
  const activeProjectServersFlatRef = useRef(activeProjectServersFlat);
  activeProjectServersFlatRef.current = activeProjectServersFlat;
  const persistRuntimeDedupeKeysRef = useRef<Set<string>>(new Set());
  // handleRemoveServer is declared further down the hook, so the rename branch
  // in saveServerConfigWithoutConnecting reaches it through a ref rather than a
  // dependency (a dep array entry would evaluate before the const initializes).
  const handleRemoveServerRef = useRef<
    | ((
        serverName: string,
        options?: { removeFromCloud?: boolean },
      ) => Promise<void>)
    | null
  >(null);

  async function sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  const oauthCallbackHandledRef = useRef(new Set<string>());
  const checkWasConnectedRef = useRef(new Map<string, boolean>());
  const {
    getOpToken,
    nextOpToken: advanceOpToken,
    isStaleOp,
    watchForOps,
    requestAutoOAuthAuthorization,
    publishDisconnect,
  } = useServerConnectionOperations(
    effectiveProjects[effectiveActiveProjectId]?.sharedProjectId ??
      effectiveActiveProjectId,
    activeProjectServersFlat,
    previewedHostIdForToast,
    checkWasConnectedRef,
    dispatch,
    appStateServersRef,
  );
  // Preemption invalidates an attempt token but keeps the job eligible to resume.
  const ownersRef = useRef(new Map<string, QueuedReconnect>());
  const nextOpToken = useCallback(
    (name: string, job?: QueuedReconnect) => {
      if (!job) ownersRef.current.delete(name);
      return advanceOpToken(name);
    },
    [advanceOpToken],
  );
  const signInProjectId =
    effectiveProjects[effectiveActiveProjectId]?.sharedProjectId ??
    effectiveActiveProjectId;
  const signInProjectIdRef = useRef(signInProjectId);
  signInProjectIdRef.current = signInProjectId;
  const signInServer = useCallback(
    (serverName: string) => ({
      serverName,
      projectId: signInProjectIdRef.current,
    }),
    [],
  );
  // The op token each project's server was removed at. A connect holding that
  // token deletes the row its in-flight save creates, which the removal missed.
  // A later connect for it clears that: both saves land on one row.
  const removedAtOpTokenRef = useRef(new Map<string, number>());

  const failPendingOAuthConnection = useCallback(
    (
      errorMessage: string,
      oauthTrace?: OAuthTrace,
      keepsConnection = false,
      signInReason: "callback" | "access_denied" = "callback",
    ) => {
      const pendingServerName = localStorage.getItem(OAUTH_PENDING_STORAGE_KEY);
      if (pendingServerName && !keepsConnection) {
        dispatch({
          type: "CONNECT_FAILURE",
          failureStep: "sign_in",
          signInReason,
          name: pendingServerName,
          error: errorMessage,
          normalized: resolveConnectFailureNormalized(undefined, errorMessage),
          oauthTrace,
        });
      }

      clearHostedOAuthPendingState();
      localStorage.removeItem("mcp-oauth-return-hash");
      localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);

      return pendingServerName;
    },
    [dispatch],
  );
  const recoverProjectOAuth = useCallback(
    (
      context: NonNullable<ReturnType<typeof getHostedOAuthCallbackContext>>,
      access: ReturnType<typeof checkProjectOAuthAccess>,
      state: string | null,
    ) => {
      const message =
        access === "membership"
          ? "You no longer have access to this project. Ask a project owner for access, then reconnect."
          : access === "identity"
            ? "Your sign-in changed during authorization. Sign in with the original account, then reconnect."
            : "This authorization needs to be restarted. Return to the server and reconnect.";
      failPendingOAuthConnection(message);
      clearPendingOAuthAttempt(context.serverName, state);
      if (context.organizationId)
        restoreActiveOrganizationId?.(context.organizationId);
      navigateApp(resolveHostedOAuthReturnPath(context), { replace: true });
      toast.error(
        message,
        access === "identity" && requestSignIn
          ? {
              action: {
                label: "Sign in",
                onClick: () => {
                  void requestSignIn(resolveHostedOAuthReturnPath(context));
                },
              },
            }
          : undefined,
      );
      logger.warn("OAuth callback access rejected", {
        failureStage: "project-access",
        identityMatch:
          context.initiatingUserId === undefined
            ? null
            : context.initiatingUserId === oauthAccessRef.current.userId,
        reason: access,
        deliveryMode: window.isElectron ? "ipc" : "browser",
        appVersion: __APP_VERSION__,
      });
    },
    [
      failPendingOAuthConnection,
      restoreActiveOrganizationId,
      requestSignIn,
      logger,
    ],
  );
  const updateServerOAuthTrace = useCallback(
    (serverName: string, oauthTrace: OAuthTrace) => {
      dispatch({
        type: "SET_SERVER_OAUTH_TRACE",
        name: serverName,
        oauthTrace,
      });
    },
    [dispatch],
  );

  // Pin the project/server across the redirect, before the active project
  // can fall back on remount. A backend OAuth session is used for hosted
  // connections and for local connections using a saved client secret.
  const prepareHostedProjectOAuthRedirect = useCallback(
    (params: {
      serverId?: string | null;
      chatAuthContinuationId?: string;
      connectionIntent?: ConnectionIntent;
      serverName: string;
      serverUrl?: string | null;
      suppressErrorToast?: boolean;
      suppressSuccessToast?: boolean;
    }): boolean => {
      if (
        !isAuthenticated ||
        !effectiveActiveProjectId ||
        effectiveActiveProjectIdRef.current !== effectiveActiveProjectId ||
        !params.serverId ||
        !params.serverUrl
      ) {
        return false;
      }

      const stepUp = params.chatAuthContinuationId
        ? readPendingChatScopeStepUp({
            continuationId: params.chatAuthContinuationId,
          })
        : undefined;
      const stepUpForThisServer =
        stepUp &&
        (stepUp.event.serverId === params.serverId ||
          stepUp.event.serverName === params.serverName)
          ? stepUp
          : undefined;
      // A pending step-up decides how its sign-in attaches its credential
      // (see `scope-step-up-credential`): reauthorize the user's own
      // credential in place, but never replace a shared or another user's
      // one. A marker without a recorded binding keeps the older default.
      const connectionIntent =
        params.connectionIntent ??
        (stepUpForThisServer?.credentialBinding
          ? connectionIntentForBinding(stepUpForThisServer.credentialBinding)
          : stepUpForThisServer?.event.connectionId
            ? {
                kind: "replace" as const,
                credentialId: stepUpForThisServer.event.connectionId,
              }
            : undefined);
      const returnPath = captureCurrentReturnPath();
      const organizationId =
        effectiveProjects[effectiveActiveProjectId]?.organizationId ?? null;
      clearHostedOAuthPendingState(params.serverName);
      writeHostedOAuthPendingMarker({
        surface: "project",
        ...(params.chatAuthContinuationId
          ? { chatAuthContinuationId: params.chatAuthContinuationId }
          : {}),
        initiatingUserId: currentUserId,
        ...(connectionIntent ? { connectionIntent } : {}),
        organizationId,
        projectId: effectiveActiveProjectId,
        serverId: params.serverId,
        serverName: params.serverName,
        serverUrl: params.serverUrl,
        accessScope: "project_member",
        returnPath,
        suppressErrorToast: params.suppressErrorToast,
        suppressSuccessToast: params.suppressSuccessToast,
      });
      if (returnPath) {
        localStorage.setItem("mcp-oauth-return-hash", returnPath);
      }
      return true;
    },
    [
      effectiveActiveProjectId,
      effectiveProjects,
      isAuthenticated,
      currentUserId,
    ],
  );

  // The step-up lifecycle is module-level code; it reaches the project state
  // a hosted redirect needs through this bridge (see `scope-step-up`).
  const resolveScopeStepUpTarget = useCallback((name: string) => {
    const projectId = effectiveActiveProjectIdRef.current;
    if (!projectId) return undefined;
    const [row, duplicate] = (activeProjectServersFlatRef.current ?? []).filter(
      (server) => server.projectId === projectId && server.name === name,
    );
    if (!row || duplicate) return undefined;
    return { projectId, serverId: row._id };
  }, []);
  useEffect(
    () =>
      registerScopeStepUpHostBridge({
        resolveCredentialBinding: async (server, connectionId) => {
          if (!connectionId) return { kind: "none" };
          if (!mayExchangeTokensOnBackend(server))
            return { kind: "owned", credentialId: connectionId };
          const target = resolveScopeStepUpTarget(server.name);
          if (!target) {
            return { kind: "shared", credentialId: connectionId };
          }
          // Only a credential listed as the user's own (not the project's
          // shared one) is reauthorized in place.
          const rows = await listOAuthConnections(
            target.projectId,
            target.serverId,
          );
          return !rows.shared &&
            rows.connections.some(
              (connection) =>
                connection.connectionId === connectionId &&
                connection.access !== "shared" &&
                connection.access !== "project",
            )
            ? { kind: "owned", credentialId: connectionId }
            : { kind: "shared", credentialId: connectionId };
        },
        hasExistingGrant: async (server) => {
          if (!mayExchangeTokensOnBackend(server)) return false;
          const target = resolveScopeStepUpTarget(server.name);
          if (!target) return false;
          const rows = await listOAuthConnections(
            target.projectId,
            target.serverId,
          );
          return rows.shared || rows.connections.length > 0;
        },
        prepareRedirect: (server, connectionIntent, continuationId) => {
          if (!mayExchangeTokensOnBackend(server)) return;
          if (effectiveActiveProjectIdRef.current !== effectiveActiveProjectId) {
            throw new Error(
              "The project changed before sign-in. Try again from the original project.",
            );
          }
          const pending = continuationId
            ? readPendingChatScopeStepUp({ continuationId })
            : undefined;
          if (
            continuationId &&
            (!pending ||
              (pending.projectId &&
                pending.projectId !== effectiveActiveProjectIdRef.current))
          ) {
            throw new Error(
              "The chat project changed before sign-in. Please return to the chat and try again.",
            );
          }
          const serverUrl = (server.config as { url?: unknown })?.url;
          const prepared = prepareHostedProjectOAuthRedirect({
            chatAuthContinuationId: continuationId,
            serverId: resolveScopeStepUpTarget(server.name)?.serverId,
            serverName: server.name,
            serverUrl:
              typeof serverUrl === "string"
                ? serverUrl
                : serverUrl instanceof URL
                  ? serverUrl.toString()
                  : undefined,
            ...(connectionIntent ? { connectionIntent } : {}),
          });
          if (!prepared)
            throw new Error(
              continuationId
                ? "The chat sign-in could not be saved. Please try again."
                : OAUTH_PROJECT_BINDING_ERROR_MESSAGE,
            );
        },
      }),
    [
      effectiveActiveProjectId,
      prepareHostedProjectOAuthRedirect,
      resolveScopeStepUpTarget,
    ],
  );

  // Mid-session sign-in decides per call, from the host the user is
  // emulating right now (the same active host chat reads).
  const activeMcpProfileRef = useRef(activeMcpProfile);
  activeMcpProfileRef.current = activeMcpProfile;
  useEffect(() => {
    registerSignInProject(() => signInProjectIdRef.current);
    const release = registerAuthChallengeHostProfile(() => activeMcpProfileRef.current);
    return () => {
      release();
      const owned = ownersRef.current;
      ownersRef.current = new Map();
      for (const job of owned.values()) job.controller.abort(superseded);
    };
  }, []);

  const activeProject = useMemo(() => {
    const project = effectiveProjects[effectiveActiveProjectId];
    if (!project) {
      return undefined;
    }

    const serversWithRuntime: Record<string, ServerWithName> = {};
    for (const [name, server] of Object.entries(project.servers)) {
      const runtimeState = appState.servers[name];
      const runtimeHasBearerToken = getServerBearerTokenState(runtimeState);
      const projectHasBearerToken = getServerBearerTokenState(server);
      // Env now lives on the Convex server doc and is returned by the
      // resolver inside `server.config.env`; no localStorage read needed.
      serversWithRuntime[name] = {
        ...server,
        config: server.config,
        connectionStatus: runtimeState?.connectionStatus || "disconnected",
        // Why the last attempt failed. Convex server rows do not store it, so
        // omitting it here left a hosted card reading "Failed" with an empty
        // error area and an empty Overview: the toast was the only copy of the
        // reason, and it vanished with the toast (BB-48). Sourced from runtime
        // state ONLY — exactly like `connectionStatus` above — so a reload that
        // drops the runtime drops the reason with it instead of showing a stale
        // one next to a "disconnected" status.
        lastError: runtimeState?.lastError,
        lastNormalizedError: runtimeState?.lastNormalizedError,
        lastOAuthTrace: runtimeState?.lastOAuthTrace,
        oauthTokens: runtimeState?.oauthTokens,
        initializationInfo: runtimeState?.initializationInfo,
        lastConnectionTime:
          runtimeState?.lastConnectionTime || server.lastConnectionTime,
        retryCount: runtimeState?.retryCount || 0,
        hasClientSecret:
          runtimeState?.hasClientSecret ?? server.hasClientSecret,
        hasEnv: runtimeState?.hasEnv ?? server.hasEnv,
        hasHeaders: runtimeState?.hasHeaders ?? server.hasHeaders,
        hasBearerToken: runtimeHasBearerToken ?? projectHasBearerToken,
      };
    }

    if (!isAuthenticated) {
      // Surface runtime-only servers only without authentication. For
      // Convex-backed projects the server list must come from the Convex
      // project-server queries, otherwise runtime state can leak across
      // logout, guest handoff, or organization switches.
      for (const [name, runtime] of Object.entries(appState.servers)) {
        if (serversWithRuntime[name]) continue;
        if (
          runtime.connectionStatus !== "connected" &&
          runtime.connectionStatus !== "connecting"
        ) {
          continue;
        }
        serversWithRuntime[name] = runtime;
      }
    }

    return { ...project, servers: serversWithRuntime };
  }, [
    effectiveProjects,
    effectiveActiveProjectId,
    appState.servers,
    isAuthenticated,
  ]);

  const effectiveServers = useMemo(() => {
    return activeProject?.servers || {};
  }, [activeProject]);

  const connectedOrConnectingServerConfigs = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(effectiveServers).filter(
          ([, server]) =>
            server.connectionStatus === "connected" ||
            server.connectionStatus === "connecting",
        ),
      ),
    [effectiveServers],
  );

  // What chat-input's "Servers" popover (and any other "show me everything
  // we can talk to" surface) should iterate. In Convex-backed projects this
  // must be the project catalog only: runtime-only entries are global app
  // state and can otherwise bleed across organization/project switches.
  // Without authentication, merge connected/connecting runtime entries
  // because there is no scoped Convex project-server catalog to wait for.
  const displayServerConfigs = useMemo(() => {
    const result: Record<string, ServerWithName> = { ...effectiveServers };
    if (isAuthenticated) {
      return result;
    }
    for (const [name, runtime] of Object.entries(appState.servers)) {
      if (result[name]) continue;
      if (
        runtime.connectionStatus !== "connected" &&
        runtime.connectionStatus !== "connecting"
      ) {
        continue;
      }
      result[name] = runtime;
    }
    return result;
  }, [effectiveServers, appState.servers, isAuthenticated]);

  const latestEffectiveServersRef = useRef(effectiveServers);

  // Child effects can request readiness before this hook's passive effects.
  // Publish the rendered snapshot now so that first attempt sees its servers.
  latestEffectiveServersRef.current = effectiveServers;

  const isClientConfigSyncPending = useProjectClientConfigSyncPending(
    effectiveActiveProjectId,
  );

  const projectConnectionDefaults = useMemo(
    () => getEffectiveProjectConnectionDefaults(activeProject?.clientConfig),
    [activeProject?.clientConfig],
  );

  const withProjectConnectionDefaults = useCallback(
    (serverConfig: MCPServerConfig, serverId?: string): MCPServerConfig => {
      // Capability precedence: per-server explicit override → active host
      // (always the single source for the global tab scope) → project
      // clientConfig shadow (transient, only when activeHostConfig hasn't
      // hydrated yet). The host is the only authoritative source once
      // provisioned — `projects.clientConfig` is a backend-maintained
      // shadow-mirror of the project default host.
      const effectiveClientCapabilities = activeHostConfig
        ? resolveEffectiveClientCapabilities({
            host: activeHostConfig,
            serverConfig,
            localFormSupport: !HOSTED_MODE,
          })
        : resolveEffectiveClientCapabilities({
            host: activeProject?.clientConfig
              ? ({
                  clientCapabilities:
                    activeProject.clientConfig.clientCapabilities,
                } as Pick<HostConfigDtoV2, "clientCapabilities">)
              : null,
            serverConfig,
            localFormSupport: !HOSTED_MODE,
          });

      // Hoisted above the transport split: the per-server override applies to
      // stdio too. Its only field that means anything off HTTP is the timeout,
      // but that one does apply — a slow stdio server needs the same escape
      // hatch as a slow HTTP one.
      const perServerOverride =
        serverId && activeHostConfig
          ? activeHostConfig.serverConnectionOverrides?.[serverId]
          : undefined;

      let nextRequestInit = serverConfig.requestInit;
      if ("url" in serverConfig) {
        let mergedHeaders: Record<string, string>;
        let effectiveTimeout: number;

        if (activeHostConfig) {
          // Use host-level connection defaults + optional per-server override
          const serverBase = {
            headers: extractRequestHeaders(serverConfig.requestInit),
            timeout: serverConfig.timeout,
          };
          const resolved = resolveServerConnectionSettings(
            serverBase,
            activeHostConfig.connectionDefaults,
            perServerOverride,
          );
          mergedHeaders = resolved.headers;
          effectiveTimeout = resolved.timeout;
        } else {
          mergedHeaders = mergeProjectConnectionHeaders(
            projectConnectionDefaults.headers,
            extractRequestHeaders(serverConfig.requestInit),
          );
          effectiveTimeout =
            serverConfig.timeout ?? projectConnectionDefaults.requestTimeout;
        }

        if (Object.keys(mergedHeaders).length > 0) {
          nextRequestInit = {
            ...(serverConfig.requestInit ?? {}),
            headers: mergedHeaders,
          };
        }

        return {
          ...serverConfig,
          ...(nextRequestInit ? { requestInit: nextRequestInit } : {}),
          timeout: effectiveTimeout,
          capabilities: effectiveClientCapabilities,
          clientCapabilities: effectiveClientCapabilities,
        } as MCPServerConfig;
      }

      // stdio. Same precedence rule as the HTTP branch above, via the same
      // helper — an inline copy of the ladder is what let the two transports
      // drift apart in the first place (issue #3671).
      return {
        ...serverConfig,
        timeout: activeHostConfig
          ? resolveServerConnectionSettings(
              { timeout: serverConfig.timeout },
              activeHostConfig.connectionDefaults,
              perServerOverride,
            ).timeout
          : (serverConfig.timeout ?? projectConnectionDefaults.requestTimeout),
        capabilities: effectiveClientCapabilities,
        clientCapabilities: effectiveClientCapabilities,
      } as MCPServerConfig;
    },
    [activeProject?.clientConfig, projectConnectionDefaults, activeHostConfig],
  );

  const mergeWithProjectHeaders = useCallback(
    (headers?: Record<string, string>) => {
      const merged = mergeProjectConnectionHeaders(
        projectConnectionDefaults.headers,
        omitAuthorizationHeader(headers),
      );
      return Object.keys(merged).length > 0 ? merged : undefined;
    },
    [projectConnectionDefaults.headers],
  );

  const assertClientConfigSynced = useCallback(() => {
    if (!isClientConfigSyncPending) {
      return;
    }

    throw new Error(CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE);
  }, [isClientConfigSyncPending]);

  const notifyIfClientConfigSyncPending = useCallback(() => {
    if (!isClientConfigSyncPending) {
      return false;
    }

    toast.error(CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE);
    return true;
  }, [isClientConfigSyncPending]);

  const isProjectProvisioned = useMemo(
    () => Boolean(activeProject?.sharedProjectId),
    [activeProject?.sharedProjectId],
  );

  const getProjectNotProvisionedError = useCallback(() => {
    if (isProjectProvisioned) {
      return null;
    }
    if (!isAuthenticatedRef.current) {
      return null;
    }
    return PROJECT_NOT_PROVISIONED_ERROR_MESSAGE;
  }, [isProjectProvisioned]);

  const notifyIfProjectNotProvisioned = useCallback(() => {
    const errorMessage = getProjectNotProvisionedError();
    if (!errorMessage) {
      return false;
    }

    toast.error(errorMessage);
    return true;
  }, [getProjectNotProvisionedError]);

  // Extract runtime overlay applied by `withProjectConnectionDefaults` so the
  // resolver path can reproduce them server-side. Without this, the resolver
  // sees only the Convex-stored per-server config and loses project-level
  // header overlays / timeout / capabilities. HTTP servers' Authorization is
  // omitted here — OAuth bearer is reattached server-side from the Convex
  // token store.
  const buildResolverConnectionDefaults = useCallback(
    (
      serverConfig: MCPServerConfig,
      // Optional mcpProfile (hostConfig.mcpProfile) that the caller has
      // already resolved from a scenario/project context. When provided,
      // its `initialize.clientInfo` and first
      // `initialize.supportedProtocolVersions` entry flow onto the
      // ConnectionDefaults wire shape. Undefined preserves historical
      // behavior — connect runs without an mcpProfile pin and the SDK
      // falls back to its hardcoded defaults.
      mcpProfile?: import("@/lib/client-config-v2").HostConfigMcpProfileV1,
      // Server identifier used to look up per-server protocol-version
      // pins on `activeHostConfig.serverConnectionOverrides`. When
      // supplied, `resolveEffectiveMcpProtocolVersion(serverOverride,
      // hostDefault)` runs so a per-server dropdown choice actually
      // reaches the connect payload — without this argument, the host
      // default wins and per-server overrides are silently dropped (the
      // bug PR #2257 review flagged).
      serverId?: string,
      // Server name, used only to derive the sessionless 2026 wire era from
      // the server's saved OAuth profile when nothing higher-precedence pins
      // it. Every connect/probe/reconnect path funnels through this resolver,
      // so deriving here covers them all in one place.
      serverName?: string,
      // Authoritative pending server entry (a form save in flight). When
      // supplied it REPLACES the stored app-state lookup for the config/profile
      // fallbacks, so a form that downgrades 2026→2025 (an intentionally
      // unpinned config) does not resurrect the stale stored 2026 pin/profile.
      // Reconnects omit it and fall back to the stored entry as before.
      authoritativeServerEntry?: ServerWithName,
    ) => {
      const defaults: ConnectionDefaults = {};
      if ("url" in serverConfig) {
        const headers = omitAuthorizationHeader(
          extractRequestHeaders(serverConfig.requestInit),
        );
        if (headers && Object.keys(headers).length > 0) {
          defaults.headers = headers;
        }
      }
      if (typeof serverConfig.timeout === "number") {
        defaults.timeoutMs = serverConfig.timeout;
      }
      const caps = serverConfig.clientCapabilities as
        Record<string, unknown> | undefined;
      if (caps && typeof caps === "object") defaults.clientCapabilities = caps;
      const ci = mcpProfile?.initialize?.clientInfo;
      if (ci && typeof ci === "object" && !Array.isArray(ci)) {
        defaults.clientInfo = ci;
      }
      const versions = mcpProfile?.initialize?.supportedProtocolVersions;
      if (Array.isArray(versions) && versions.length > 0) {
        // Forward the full accept-list. First entry is what the SDK
        // proposes in `initialize.params.protocolVersion`; later entries
        // are accepted if the server negotiates one of them. Collapsing
        // to `[versions[0]]` was the prior shape and silently caused
        // "server speaks a later listed version → connect fails," which
        // defeats the point of letting users pin a multi-version list.
        defaults.supportedProtocolVersions = versions.filter(
          (v): v is string => typeof v === "string" && v.trim() !== "",
        );
      }
      // Effective pinned MCP protocol version: per-server override
      // (from `activeHostConfig.serverConnectionOverrides[serverId]
      // .mcpProtocolVersionOverride`) wins, otherwise the host default
      // from `mcpProfile.mcpProtocolVersion`, otherwise undefined
      // (preserves "SDK chooses" semantics). Membership-gate each
      // candidate via `isKnownProtocolVersion` so a typo on either
      // layer doesn't slip past to the SDK's open-routing predicate.
      const rawServerOverride =
        serverId && activeHostConfig
          ? activeHostConfig.serverConnectionOverrides?.[serverId]
              ?.mcpProtocolVersionOverride
          : undefined;
      const serverOverride: McpProtocolVersion | undefined =
        typeof rawServerOverride === "string" &&
        isKnownProtocolVersion(rawServerOverride)
          ? rawServerOverride
          : undefined;
      const rawHostPin = mcpProfile?.mcpProtocolVersion;
      const hostPin: McpProtocolVersion | undefined =
        typeof rawHostPin === "string" && isKnownProtocolVersion(rawHostPin)
          ? rawHostPin
          : undefined;
      const resolvedProtocolVersion = resolveEffectiveWireProtocolVersion({
        serverConfig,
        // An in-flight authoritative form save wins over the stale stored
        // entry, so a 2026→2025 downgrade doesn't recover the old pin/profile.
        server:
          authoritativeServerEntry ??
          (serverName ? appStateServersRef.current[serverName] : undefined),
        serverOverride,
        hostPin,
      });
      if (resolvedProtocolVersion !== undefined) {
        defaults.mcpProtocolVersion = resolvedProtocolVersion;
      }
      // SEP-2243 `Mcp-Param-*` mirroring. Host-level only — conformance is a
      // property of the simulated CLIENT, so there is no per-server override
      // to resolve against. Only `"omit"` reaches the wire; `"mirror"` and an
      // absent field are the same instruction and leave the field off.
      if (mcpProfile?.toolParamHeaderMirroring === "omit") {
        defaults.mirrorToolParamHeaders = false;
      }
      // Sibling client-conformance knobs, same host-level/only-the-
      // non-default-value discipline as the mirroring knob above.
      if (mcpProfile?.paginationTraversal === "firstPageOnly") {
        defaults.firstPageOnly = true;
      }
      if (mcpProfile?.mrtrSupport === "none") {
        defaults.supportsMrtr = false;
      }
      // Nested record rather than an enum, but the same rule: only an
      // explicit `false` leaf travels.
      if (mcpProfile?.toolListChanged?.listens === false) {
        defaults.suppressListenChannel = true;
      }
      if (mcpProfile?.toolListChanged?.refetches === false) {
        defaults.dropToolListChanged = true;
      }
      // Tool cancellation: forward the degraded leaves and let the SDK pick
      // which one applies once the connection has negotiated. Resolving here
      // cannot work for an unpinned host — the era does not exist yet.
      const cancellationLeaves = Object.fromEntries(
        (["legacy", "modern"] as const)
          .filter((key) => mcpProfile?.toolCallCancellation?.[key] === false)
          .map((key) => [key, false]),
      );
      if (Object.keys(cancellationLeaves).length > 0) {
        defaults.toolCallCancellation = cancellationLeaves;
      }
      // Enterprise-managed authorization policy from the active host's
      // mcpProfile. Sent only when validly ON; an `invalid` stored policy
      // fails the connect client-side with an actionable message instead of
      // silently connecting unenforced (fail-closed — the server re-gates).
      const policyState = readXaaEnterprisePolicy(mcpProfile);
      if (policyState.kind === "on") {
        defaults.xaaPolicy = policyState.policy;
      } else if (policyState.kind === "invalid") {
        throw new Error(
          `This host has an unsupported enterprise-managed authorization policy (${policyState.reason}). Fix it on the host's MCP Protocol tab, or turn the policy off.`,
        );
      }
      return Object.keys(defaults).length > 0 ? defaults : undefined;
    },
    [activeHostConfig],
  );

  const buildStatelessProtocolConnectMetadata = useCallback(
    (
      serverName: string,
      serverConfig: MCPServerConfig,
      serverId: string,
      connectionDefaults: ConnectionDefaults | undefined,
      effectiveProtocolVersion: McpProtocolVersion,
      telemetry?: StatelessProtocolConnectTelemetry,
    ): StatelessProtocolConnectMetadata => {
      const server =
        latestEffectiveServersRef.current[serverName] ??
        appStateServersRef.current[serverName];
      const usesOAuth = server?.useOAuth === true;
      const hasBearerToken = getServerBearerTokenState(server) === true;
      const rawServerOverride =
        activeHostConfig?.serverConnectionOverrides?.[serverId]
          ?.mcpProtocolVersionOverride;
      const serverOverride =
        typeof rawServerOverride === "string" &&
        isKnownProtocolVersion(rawServerOverride)
          ? rawServerOverride
          : undefined;
      const rawHostPin = activeMcpProfile?.mcpProtocolVersion;
      const hostPin =
        typeof rawHostPin === "string" && isKnownProtocolVersion(rawHostPin)
          ? rawHostPin
          : undefined;
      const protocolPinSource =
        serverOverride === effectiveProtocolVersion
          ? "server_override"
          : hostPin === effectiveProtocolVersion
            ? "host_default"
            : "unknown";

      return {
        ...standardEventProps("use_server_state"),
        mcp_protocol_version: effectiveProtocolVersion,
        protocol_pin_source: protocolPinSource,
        connection_transport: getConnectionTransport(serverConfig),
        auth_mode: usesOAuth ? "oauth" : hasBearerToken ? "bearer" : "none",
        hosted_mode: HOSTED_MODE,
        has_project_context: true,
        has_host_config: Boolean(activeHostConfig),
        has_mcp_profile: Boolean(activeMcpProfile),
        has_timeout_ms: typeof connectionDefaults?.timeoutMs === "number",
        connection_defaults_header_count: countRecordKeys(
          connectionDefaults?.headers,
        ),
        client_capability_count: countRecordKeys(
          connectionDefaults?.clientCapabilities,
        ),
        has_client_info: Boolean(connectionDefaults?.clientInfo),
        supported_protocol_version_count:
          connectionDefaults?.supportedProtocolVersions?.length ?? 0,
        reconnect_attempt: telemetry?.attempt ?? "direct",
        reconnect_attempt_index: telemetry?.attemptIndex ?? 1,
        reconnect_select: telemetry?.select ?? true,
        reconnect_suppressed_errors: telemetry?.suppressErrors ?? false,
        allow_interactive_oauth_flow:
          telemetry?.allowInteractiveOAuthFlow ?? false,
        had_synced_oauth_retry: telemetry?.hadSyncedOAuthRetry ?? false,
      };
    },
    [activeHostConfig, activeMcpProfile],
  );

  const guardedTestConnection = useCallback(
    async (
      serverConfig: MCPServerConfig,
      serverName: string,
      // The authoritative pending server entry when this probe is part of a
      // form save (handleConnect). Threaded into the resolver so wire-era
      // resolution reads the new config/profile, not the stale stored one.
      authoritativeServerEntry?: ServerWithName,
      syncedTarget?: { projectId: string; serverId: string },
    ) => {
      assertClientConfigSynced();
      // Local and hosted connections both require a Convex project/server id.
      // A brand-new save passes its just-created target directly so this probe
      // does not race the reactive API-context mapping; older rows resolve
      // through the normal name-to-id context.
      const resolved = syncedTarget ?? tryResolveProjectServer(serverName);
      if (resolved) {
        // A form save or probe is the user's own action: manual on the check
        // queue, so a stdio command approval can ask.
        serverCheckQueue.markManual(resolved.projectId, serverName);
        // Re-resolve WITH the Convex serverId. Callers already applied
        // `withProjectConnectionDefaults`, but they only know the display
        // name, so the `serverConnectionOverrides[serverId]` layer was skipped
        // and a per-server timeout override landed only on the NEXT connect.
        // `guardedReconnectServer` re-resolves the same way for the same
        // reason — which is why reconnects honored it and first connects did
        // not. Applying it here makes the two paths agree.
        const configWithDefaults = withProjectConnectionDefaults(
          serverConfig,
          resolved.serverId,
        );
        return testConnection(configWithDefaults, resolved.serverId, {
          projectId: resolved.projectId,
          serverName,
          // Forward the active mcpProfile so the resolver path pins
          // clientInfo / supportedProtocolVersions on this connect.
          // Undefined preserves SDK defaults — no behavior change for
          // users without an mcpProfile.
          connectionDefaults: buildResolverConnectionDefaults(
            configWithDefaults,
            activeMcpProfile,
            resolved.serverId,
            serverName,
            authoritativeServerEntry,
          ),
        });
      }
      throw new ServerMappingMissingError(PROJECT_NOT_PROVISIONED_ERROR_MESSAGE);
    },
    [
      assertClientConfigSynced,
      buildResolverConnectionDefaults,
      withProjectConnectionDefaults,
      activeMcpProfile,
    ],
  );

  // Last wire version the re-validation effect saw per connected server.
  // Declared here so the unpinned fallback can record what it negotiated.
  const lastAppliedProtocolVersionRef = useRef<
    Map<string, McpProtocolVersion | undefined>
  >(new Map());

  const guardedReconnectServer = useCallback(
    async (
      serverName: string,
      serverConfig: MCPServerConfig,
      telemetry?: StatelessProtocolConnectTelemetry,
      queueSignal?: AbortSignal,
      negotiateUnsupportedHostPin?: boolean,
      target?: { projectId: string; serverId: string },
      isCurrent?: () => boolean,
    ) => {
      assertClientConfigSynced();
      const resolved = target ?? tryResolveProjectServer(serverName);
      if (resolved) {
        const configWithDefaults = withProjectConnectionDefaults(
          serverConfig,
          resolved.serverId,
        );
        // The 2026 wire era (from the server's saved OAuth profile) is derived
        // inside `buildResolverConnectionDefaults` via `serverName`, so it
        // covers this reconnect path and the connect/probe paths uniformly.
        const connectionDefaults = buildResolverConnectionDefaults(
          configWithDefaults,
          activeMcpProfile,
          resolved.serverId,
          serverName,
        );
        const effectiveProtocolVersion = connectionDefaults?.mcpProtocolVersion;
        const result = await reconnectServer(
          resolved.serverId,
          configWithDefaults,
          {
            projectId: resolved.projectId,
            serverName,
            connectionDefaults,
            queueSignal,
          },
        );
        const storedServer = appStateServersRef.current[serverName];
        const defaultsWithoutPin = (pin: McpProtocolVersion) =>
          buildResolverConnectionDefaults(
            configWithDefaults,
            activeMcpProfile,
            resolved.serverId,
            serverName,
            { ...storedServer, unsupportedHostProtocolPin: pin },
          );
        // A superseded op must neither retry unpinned nor record the refusal:
        // the marker would outlive the pin edit that superseded it.
        const negotiated =
          negotiateUnsupportedHostPin && storedServer && (isCurrent?.() ?? true)
            ? await reconnectPastUnsupportedHostPin(result, {
                hostPin: activeMcpProfile?.mcpProtocolVersion,
                pinnedVersion: effectiveProtocolVersion,
                defaultsWithoutPin,
                reconnect: (defaults) =>
                  reconnectServer(resolved.serverId, configWithDefaults, {
                    projectId: resolved.projectId,
                    serverName,
                    connectionDefaults: defaults,
                    queueSignal,
                  }),
              })
            : undefined;
        if (negotiated) {
          if (isCurrent?.() ?? true) {
            const { pin } = negotiated;
            // The marker changes the server entry, so the re-validation effect
            // re-resolves without the refused pin. Record the version this
            // connection negotiated, or the effect re-tests a recovered server.
            lastAppliedProtocolVersionRef.current.set(
              serverName,
              defaultsWithoutPin(pin)?.mcpProtocolVersion,
            );
            dispatch({
              type: "PROTOCOL_PIN_UNSUPPORTED",
              name: serverName,
              pin,
            });
            logger.warn("Server does not offer the client's protocol version", {
              serverName,
              error: result?.error,
            });
          }
          return negotiated.result;
        }
        // The version this connection was made with. A connect can run before
        // the lead client's profile loads, so the revalidation effect has to
        // compare against what was sent, not seed from the pin it sees later.
        if (result?.success && (isCurrent?.() ?? true)) {
          lastAppliedProtocolVersionRef.current.set(
            serverName,
            effectiveProtocolVersion,
          );
        }
        if (
          result?.success &&
          effectiveProtocolVersion &&
          isStatelessProtocolVersion(effectiveProtocolVersion)
        ) {
          const metadata = buildStatelessProtocolConnectMetadata(
            serverName,
            configWithDefaults,
            resolved.serverId,
            connectionDefaults,
            effectiveProtocolVersion,
            telemetry,
          );
          if (telemetry?.capture) {
            telemetry.capture(metadata);
          } else {
            track("stateless_protocol_connect", metadata);
          }
        }
        return result;
      }
      throw new ServerMappingMissingError(PROJECT_NOT_PROVISIONED_ERROR_MESSAGE);
    },
    [
      assertClientConfigSynced,
      buildResolverConnectionDefaults,
      activeMcpProfile,
      withProjectConnectionDefaults,
      buildStatelessProtocolConnectMetadata,
      dispatch,
      logger,
    ],
  );

  useEffect(() => {
    if (HOSTED_MODE) return;
    const refreshAccounts = () => {
      for (const [name, server] of Object.entries(appStateServersRef.current)) {
        if (server.useOAuth && server.connectionStatus === "connected") {
          void guardedReconnectServer(name, server.config).catch((error) =>
            logger.warn("Could not refresh account connections", {
              serverName: name,
              error,
            }),
          );
        }
      }
    };
    window.addEventListener(OAUTH_CONNECTIONS_CHANGED, refreshAccounts);
    return () =>
      window.removeEventListener(OAUTH_CONNECTIONS_CHANGED, refreshAccounts);
  }, [guardedReconnectServer]);

  // Shared with the forms that feed this save path (XAAServerModal, ...) so a
  // form can never pass a config the save path would reject and lose the
  // user's input. See lib/server-form-validation.
  const validateForm = validateServerFormData;

  const setSelectedMultipleServersToAllServers = useCallback(() => {
    const connectedNames = Object.entries(appState.servers)
      .filter(([, s]) => s.connectionStatus === "connected")
      .map(([name]) => name);
    dispatch({ type: "SET_MULTI_SELECTED", names: connectedNames });
  }, [appState.servers, dispatch]);

  const syncServerToConvex = useCallback(
    async (
      serverName: string,
      serverEntry: ServerWithName,
      secretOptions?: {
        clientSecret?: string;
        clearClientSecret?: boolean;
        // One-shot command (like clearClientSecret): resets the sticky XAA
        // identity config server-side. Rides the call, never app state — a
        // persisted flag would re-fire on every future sync.
        clearXaaConfig?: boolean;
        env?: Record<string, string>;
        headers?: Record<string, string>;
      },
      // Explicit write target for flows that pinned their project/server
      // before a redirect (hosted OAuth). The ambient active project can
      // legitimately change while such a flow is in flight — post-callback
      // remounts resolve the fallback organization until hydration settles —
      // so a pinned target must win over the refs or the write lands in
      // whatever project happens to be active.
      target?: {
        projectId: string;
        serverId?: string | null;
        exactServerId?: boolean;
        publishedPluginId?: string | null;
      },
    ): Promise<ServerSyncResult> => {
      const latestIsAuthenticated = isAuthenticatedRef.current;
      const latestProjectId =
        target?.projectId ?? effectiveActiveProjectIdRef.current;
      if (
        !latestIsAuthenticated ||
        !latestProjectId ||
        latestProjectId === "none"
      ) {
        return SERVER_NOT_SAVED;
      }

      // The ambient org/project coherence guard only applies to ambient
      // writes: a pinned target is allowed to differ from the active
      // organization (that is the point of pinning).
      const latestActiveOrganizationId = activeOrganizationIdRef.current;
      if (!target && latestActiveOrganizationId) {
        const latestProject = effectiveProjectsRef.current[latestProjectId];
        const latestProjectOrganizationId = latestProject?.organizationId;
        if (latestProjectOrganizationId !== latestActiveOrganizationId) {
          logger.warn(
            "Refusing to sync server because active project does not belong to active organization",
            {
              serverName,
              projectId: latestProjectId,
              projectOrganizationId: latestProjectOrganizationId ?? null,
              activeOrganizationId: latestActiveOrganizationId,
            },
          );
          throw new Error(SERVER_PROJECT_ORG_MISMATCH_ERROR_MESSAGE);
        }
      }

      const flatSnapshot =
        activeProjectServersFlatRef.current ?? activeProjectServersFlat;

      // Preserve the exact typed value — only whether there's a real
      // replacement is trim-based (whitespace-only counts as none).
      // Trimming the value that's actually sent would silently change a
      // secret that legitimately has leading/trailing whitespace.
      const clientSecret = secretOptions?.clientSecret;
      const hasClientSecretValue = Boolean(clientSecret?.trim());
      const clearClientSecret = secretOptions?.clearClientSecret === true;
      const clearXaaConfig = secretOptions?.clearXaaConfig === true;
      const config = serverEntry.config as any;
      const headers = extractRequestHeaders(config?.requestInit);
      const hasEnvSecretPatch = Object.prototype.hasOwnProperty.call(
        secretOptions ?? {},
        "env",
      );
      const hasHeadersSecretPatch = Object.prototype.hasOwnProperty.call(
        secretOptions ?? {},
        "headers",
      );
      if (hasClientSecretValue && clearClientSecret) {
        throw new Error(
          "Cannot replace and clear the OAuth client secret in the same save.",
        );
      }
      const hasSecretOperation = Boolean(
        hasClientSecretValue ||
        clearClientSecret ||
        hasEnvSecretPatch ||
        hasHeadersSecretPatch ||
        (!secretOptions && config?.env !== undefined) ||
        (!secretOptions && headers !== undefined),
      );

      // Resolve "does a server with this name already exist?" from the local
      // snapshot when possible, then fall back to a one-shot Convex query.
      // A loaded snapshot can still be stale, so a miss there is not proof
      // that this is a new server. When no row is visible after the query, the
      // no-secret write path still uses the backend create-if-missing mutation
      // so the final decision is atomic.
      //
      // `owned` is a row this project may write. `workspaceTwin` is a live row
      // with the same name owned by ANOTHER project in the same workspace:
      // `servers:getProjectServers` returns those (the list is workspace-wide,
      // by design) but `remoteServerBelongsToProject` reads them as absent.
      // That only breaks the secret path, whose create resolves a WORKSPACE
      // name clash back to the row that already holds the name and returns its
      // id with this payload never applied. `createServerWithClientSecret`
      // throws on the clash only under `failOnNameConflict`, which the v1 REST
      // route passes and this client does not. `servers:createServerIfMissing`
      // matches per PROJECT, so the no-secret path still creates our own row
      // and is left to run.
      //
      // `forceFresh` skips only the snapshot short-circuit, for the retry after
      // a failed write: the snapshot it is handed is the one that was live when
      // the mutation was issued, so trusting it would re-resolve the same row
      // and re-issue the write that just failed. The snapshot is still passed —
      // the not-yet-ready and query-error paths below have nothing else to find
      // a workspace twin in.
      const resolveExistingServer = async (
        snapshot: RemoteServer[] | undefined,
        { forceFresh = false }: { forceFresh?: boolean } = {},
      ): Promise<{ owned?: RemoteServer; workspaceTwin?: RemoteServer }> => {
        // A pinned serverId is authoritative: the row was created before the
        // OAuth redirect and the hosted session validated it. Match by id
        // first; fall back to name-within-pinned-project in case the row was
        // deleted and recreated mid-flow.
        const matches = (s: RemoteServer) =>
          target?.serverId
            ? s._id === target.serverId
            : s.name === serverName &&
              remoteServerBelongsToProject(s, latestProjectId);
        // A pinned id names one exact row, so "some other project has this
        // name" says nothing about it.
        const findWorkspaceTwin = (rows: RemoteServer[] | undefined) =>
          target?.serverId
            ? undefined
            : rows?.find(
                (s) =>
                  s.name === serverName &&
                  !remoteServerBelongsToProject(s, latestProjectId),
              );
        if (!forceFresh) {
          const local = snapshot?.find(matches);
          if (local) return { owned: local };
        }
        if (!isUserReadyRef.current) {
          return { workspaceTwin: findWorkspaceTwin(snapshot) };
        }
        try {
          const fresh = (await convex.query(
            "servers:getProjectServers" as any,
            { projectId: latestProjectId } as any,
          )) as RemoteServer[] | undefined;
          const owned =
            fresh?.find(matches) ??
            // Project-scoped, as the comment on `matches` says: the list is
            // workspace-wide, so an unscoped name match here would let a
            // pinned-but-stale id land the write on a sibling project's row.
            (target?.serverId
              ? fresh?.find(
                  (s) =>
                    s.name === serverName &&
                    remoteServerBelongsToProject(s, latestProjectId),
                )
              : undefined);
          return owned
            ? { owned }
            : { workspaceTwin: findWorkspaceTwin(fresh) };
        } catch (queryError) {
          // The snapshot is all that is left, and a twin in it can now abort
          // the save — so the failure has to be visible, or a transient Convex
          // error reads as "this name is taken" with nothing to point at.
          logger.warn("Could not re-read project servers before saving", {
            serverName,
            projectId: latestProjectId,
            error:
              queryError instanceof Error
                ? queryError.message
                : "Unknown error",
          });
          return { workspaceTwin: findWorkspaceTwin(snapshot) };
        }
      };

      // The name is taken by another project in this workspace, and on the
      // secret path the create can only hand that row back unwritten. Never
      // return its id: callers bind whatever id they get to this project's
      // server — the hosted send mapping and the pinned OAuth redirect target —
      // and `servers:updateServer` authorizes by workspace role, so a later
      // pinned re-sync would write this payload onto the sibling project's
      // server. Report the collision and fail the save instead.
      const workspaceTwinConflict = (twin: RemoteServer): ServerSyncResult => {
        logger.warn(
          "Server name already belongs to another project in this workspace",
          {
            serverName,
            projectId: latestProjectId,
            existingServerId: twin._id,
            existingProjectId: twin.projectId,
          },
        );
        return {
          ok: false,
          reason: "workspace-name-taken",
          takenByProjectId: twin.projectId,
        };
      };

      // The twin guard above can only fire on a twin the resolve could see. A
      // stale query — or a sibling project that won the name between the
      // resolve and the create — leaves the secret-path create to resolve the
      // clash itself, and it does that by handing back the id of the row that
      // already holds the name with this payload never applied. That reads as
      // a successful create. Confirm the row we were handed is this project's
      // before reporting a save that never touched it.
      const confirmSecretCreateIsOurs = async (
        newServerId: string,
      ): Promise<ServerSyncResult> => {
        const ok: ServerSyncResult = {
          ok: true,
          projectId: latestProjectId,
          serverId: newServerId,
        };
        if (!isUserReadyRef.current) return ok;
        let rows: RemoteServer[] | undefined;
        try {
          rows = (await convex.query(
            "servers:getProjectServers" as any,
            {
              projectId: latestProjectId,
            } as any,
          )) as RemoteServer[] | undefined;
        } catch (verifyError) {
          // Nothing to check against. Failing a save that most likely landed
          // is worse than the race it would close, so accept the id and leave
          // the reason the check was skipped in the log.
          logger.warn("Could not verify the created server's project", {
            serverName,
            projectId: latestProjectId,
            serverId: newServerId,
            error:
              verifyError instanceof Error
                ? verifyError.message
                : "Unknown error",
          });
          return ok;
        }
        // A row missing from the read-back is our own create not yet visible,
        // not someone else's server.
        const created = rows?.find((s) => s._id === newServerId);
        return created &&
          !remoteServerBelongsToProject(created, latestProjectId)
          ? workspaceTwinConflict(created)
          : ok;
      };

      // Existing-server edits from a hosted UI carry the exact authorized row
      // id. Do not consult a possibly stale name snapshot for those writes:
      // updating a different/recreated row would silently bind the edit to the
      // wrong server.
      const exactServerId =
        target?.exactServerId && target.serverId ? target.serverId : undefined;
      const existing = exactServerId
        ? {}
        : await resolveExistingServer(flatSnapshot);
      const existingServer = existing.owned;

      const transportType = config?.command ? "stdio" : "http";
      const url =
        config?.url instanceof URL ? config.url.href : config?.url || undefined;
      const envForPayload = secretOptions
        ? hasEnvSecretPatch
          ? secretOptions.env
          : undefined
        : config?.env;
      const headersForPayload = secretOptions
        ? hasHeadersSecretPatch
          ? secretOptions.headers
          : undefined
        : headers;
      const hasBearerTokenForPayload =
        headersForPayload !== undefined
          ? hasBearerAuthorizationHeader(headersForPayload)
          : getServerBearerTokenState(serverEntry);
      const storedOAuthConfig = readStoredOAuthConfig(serverName);

      const payload = {
        name: serverName,
        enabled: serverEntry.enabled ?? false,
        transportType,
        command: config?.command,
        args: config?.args,
        ...(envForPayload !== undefined ? { env: envForPayload } : {}),
        url,
        ...(headersForPayload !== undefined
          ? { headers: headersForPayload }
          : {}),
        ...(hasBearerTokenForPayload !== undefined
          ? { hasBearerToken: hasBearerTokenForPayload }
          : {}),
        timeout: config?.timeout,
        clientCapabilities: config?.clientCapabilities,
        useOAuth: serverEntry.useOAuth,
        oauthScopes: serverEntry.oauthFlowProfile?.scopes
          ? serverEntry.oauthFlowProfile.scopes.split(",").filter(Boolean)
          : undefined,
        clientId: serverEntry.oauthFlowProfile?.clientId,
        oauthResourceUrl:
          serverEntry.oauthFlowProfile?.resourceUrl ||
          storedOAuthConfig.resourceUrl,
        // Persist the debugger test-profile choices so the catalog
        // round-trip doesn't silently reset them to DCR / 2025-11-25.
        oauthProtocolMode: serverEntry.oauthProtocolMode,
        oauthProtocolVersion: serverEntry.oauthFlowProfile?.protocolVersion,
        oauthRegistrationStrategy:
          serverEntry.oauthFlowProfile?.registrationStrategy,
        ...(serverEntry.xaaAuthzIssuer !== undefined
          ? { xaaAuthzIssuer: serverEntry.xaaAuthzIssuer }
          : {}),
        ...(serverEntry.xaaAllowPathScopedIssuer !== undefined
          ? { xaaAllowPathScopedIssuer: serverEntry.xaaAllowPathScopedIssuer }
          : {}),
        ...(serverEntry.oauthAllowPathScopedIssuer !== undefined
          ? {
              oauthAllowPathScopedIssuer:
                serverEntry.oauthAllowPathScopedIssuer,
            }
          : {}),
        ...(serverEntry.useXaa !== undefined
          ? { useXaa: serverEntry.useXaa }
          : {}),
        ...(serverEntry.authServerMode !== undefined
          ? { authServerMode: serverEntry.authServerMode }
          : {}),
        ...(serverEntry.xaaSubject !== undefined
          ? { xaaSubject: serverEntry.xaaSubject }
          : {}),
        ...(serverEntry.xaaEmail !== undefined
          ? { xaaEmail: serverEntry.xaaEmail }
          : {}),
        ...(serverEntry.xaaIdentityAssertionFormat !== undefined
          ? {
              xaaIdentityAssertionFormat:
                serverEntry.xaaIdentityAssertionFormat,
            }
          : {}),
        ...(serverEntry.xaaClientAuth !== undefined
          ? { xaaClientAuth: serverEntry.xaaClientAuth }
          : {}),
        ...(serverEntry.registrationMode !== undefined
          ? { registrationMode: serverEntry.registrationMode }
          : {}),
        ...(serverEntry.authMethod !== undefined
          ? { authMethod: serverEntry.authMethod }
          : {}),
      } as const;

      try {
        const serverIdToUpdate = exactServerId ?? existingServer?._id;
        if (serverIdToUpdate) {
          const updatePayload = {
            serverId: serverIdToUpdate,
            ...payload,
            ...(target?.publishedPluginId !== undefined
              ? {
                  projectId: latestProjectId,
                  publishedPluginId: target.publishedPluginId,
                }
              : {}),
            ...(hasClientSecretValue ? { clientSecret } : {}),
            ...(clearClientSecret ? { clearClientSecret: true } : {}),
            ...(clearXaaConfig ? { clearXaaConfig: true } : {}),
          };
          if (hasSecretOperation) {
            await convexUpdateServerWithClientSecret(updatePayload);
          } else {
            await convexUpdateServer(updatePayload);
          }
          return {
            ok: true,
            projectId: latestProjectId,
            serverId: serverIdToUpdate,
          };
        }

        if (existing.workspaceTwin && hasSecretOperation) {
          return workspaceTwinConflict(existing.workspaceTwin);
        }

        const createPayload = {
          projectId: latestProjectId,
          ...payload,
          ...(hasClientSecretValue ? { clientSecret } : {}),
        };
        const newId = hasSecretOperation
          ? await convexCreateServerWithClientSecret(createPayload)
          : await convexCreateServerIfMissing(createPayload);
        if (!newId) return SERVER_NOT_SAVED;
        return hasSecretOperation
          ? await confirmSecretCreateIsOurs(newId as string)
          : {
              ok: true,
              projectId: latestProjectId,
              serverId: newId as string,
            };
      } catch (primaryError) {
        const primaryErrorMessage =
          primaryError instanceof Error
            ? primaryError.message
            : "Unknown error";
        // An exact-id edit is known to target an existing row. Falling back to
        // create-if-missing can return that row's id without applying the
        // update, which makes the UI report success before Convex rehydrates
        // the old configuration. Fail closed instead.
        if (exactServerId) {
          logger.error("Failed to update exact hosted server", {
            serverName,
            serverId: exactServerId,
            error: primaryErrorMessage,
          });
          return SERVER_NOT_SAVED;
        }
        // Best-effort fallback for stale query snapshots: re-resolve the name
        // and let the second attempt pick its own write. Both failures come
        // down to the same doubt — the row this pass resolved may not be the
        // one that exists now — so neither may skip the re-resolve and jump
        // straight to a create.
        try {
          const flatRetry =
            activeProjectServersFlatRef.current ?? activeProjectServersFlat;
          const retry = await resolveExistingServer(flatRetry, {
            forceFresh: true,
          });
          const retryExisting = retry.owned;
          if (retryExisting) {
            const updatePayload = {
              serverId: retryExisting._id,
              ...payload,
              ...(hasClientSecretValue ? { clientSecret } : {}),
              ...(clearClientSecret ? { clearClientSecret: true } : {}),
              ...(clearXaaConfig ? { clearXaaConfig: true } : {}),
            };
            if (hasSecretOperation) {
              await convexUpdateServerWithClientSecret(updatePayload);
            } else {
              await convexUpdateServer(updatePayload);
            }
            return {
              ok: true,
              projectId: latestProjectId,
              serverId: retryExisting._id,
            };
          }
          // A twin can surface here even when the first resolve missed it: a
          // sibling project may have won the name concurrently, or — the
          // ordinary case for a stale snapshot — our own row is gone and a
          // sibling's row has held the name all along. Either way a second
          // create would only resolve back to it.
          if (retry.workspaceTwin && hasSecretOperation) {
            return workspaceTwinConflict(retry.workspaceTwin);
          }
          const createPayload = {
            projectId: latestProjectId,
            ...payload,
            ...(hasClientSecretValue ? { clientSecret } : {}),
          };
          const newId = hasSecretOperation
            ? await convexCreateServerWithClientSecret(createPayload)
            : await convexCreateServerIfMissing(createPayload);
          if (!newId) return SERVER_NOT_SAVED;
          return hasSecretOperation
            ? await confirmSecretCreateIsOurs(newId as string)
            : {
                ok: true,
                projectId: latestProjectId,
                serverId: newId as string,
              };
        } catch (fallbackError) {
          logger.error("Failed to sync server to Convex", {
            serverName,
            primaryError: primaryErrorMessage,
            fallbackError:
              fallbackError instanceof Error
                ? fallbackError.message
                : "Unknown error",
          });
          return SERVER_NOT_SAVED;
        }
      }
    },
    [
      activeProjectServersFlat,
      convex,
      convexCreateServerIfMissing,
      convexUpdateServer,
      convexCreateServerWithClientSecret,
      convexUpdateServerWithClientSecret,
      logger,
    ],
  );

  const persistRuntimeServerToProjectIfNeeded = useCallback(
    async (
      serverName: string,
      runtimeServerOverride?: ServerWithName,
    ): Promise<PersistRuntimeServerResult> => {
      if (HOSTED_MODE) {
        return "noop";
      }
      const resolveRuntime = (): ServerWithName | undefined =>
        runtimeServerOverride ?? appStateServersRef.current[serverName];

      let runtime = resolveRuntime();
      if (!runtime) {
        return "noop";
      }
      if (runtime.connectionStatus !== "connected") {
        return "noop";
      }

      const initialProjectKey =
        effectiveActiveProjectIdRef.current ?? effectiveActiveProjectId;
      const frozenProjectId =
        initialProjectKey && initialProjectKey !== "none"
          ? initialProjectKey
          : null;
      let dedupeKey = `${frozenProjectId ?? "pending"}:${serverName}`;

      if (persistRuntimeDedupeKeysRef.current.has(dedupeKey)) {
        return "pending";
      }

      persistRuntimeDedupeKeysRef.current.add(dedupeKey);

      const clearDedupeKey = () => {
        persistRuntimeDedupeKeysRef.current.delete(dedupeKey);
      };

      const rekeyDedupe = (resolvedProjectId: string): boolean => {
        const nextKey = `${resolvedProjectId}:${serverName}`;
        if (nextKey === dedupeKey) {
          return true;
        }
        if (persistRuntimeDedupeKeysRef.current.has(nextKey)) {
          persistRuntimeDedupeKeysRef.current.delete(dedupeKey);
          return false;
        }
        persistRuntimeDedupeKeysRef.current.delete(dedupeKey);
        persistRuntimeDedupeKeysRef.current.add(nextKey);
        dedupeKey = nextKey;
        return true;
      };

      let projectId: string | null = null;
      try {
        const readyStarted = Date.now();
        while (Date.now() - readyStarted < PROJECT_SERVERS_SNAPSHOT_WAIT_MS) {
          if (isAuthLoadingRef.current || isLoadingProjectsRef.current) {
            await sleep(PROJECT_SERVERS_POLL_MS);
            continue;
          }

          if (!hasSignedInUserRef.current || !isAuthenticatedRef.current) {
            clearDedupeKey();
            return "noop";
          }

          const latestProjectId = effectiveActiveProjectIdRef.current;
          if (latestProjectId && latestProjectId !== "none") {
            if (frozenProjectId && latestProjectId !== frozenProjectId) {
              clearDedupeKey();
              return "noop";
            }
            if (!rekeyDedupe(latestProjectId)) {
              return "pending";
            }
            projectId = latestProjectId;
            break;
          }

          await sleep(PROJECT_SERVERS_POLL_MS);
        }

        if (!projectId) {
          if (!hasSignedInUserRef.current || !isAuthenticatedRef.current) {
            clearDedupeKey();
            return "noop";
          }
          logger.warn(
            "persistRuntimeServerToProjectIfNeeded: auth/project state did not become ready in time; skipping Convex write",
            { serverName },
          );
          clearDedupeKey();
          return "skipped_project_servers_unresolved";
        }

        const startedWait = Date.now();
        while (Date.now() - startedWait < PROJECT_SERVERS_SNAPSHOT_WAIT_MS) {
          const flat = activeProjectServersFlatRef.current;
          if (flat !== undefined) {
            break;
          }
          await sleep(PROJECT_SERVERS_POLL_MS);
        }

        const flatAfterWait = activeProjectServersFlatRef.current;
        if (flatAfterWait === undefined) {
          logger.warn(
            "persistRuntimeServerToProjectIfNeeded: project server snapshot still unresolved; skipping Convex write",
            { serverName, projectId },
          );
          clearDedupeKey();
          return "skipped_project_servers_unresolved";
        }

        if (
          effectiveActiveProjectIdRef.current &&
          effectiveActiveProjectIdRef.current !== projectId
        ) {
          clearDedupeKey();
          return "noop";
        }

        const liveRuntime = appStateServersRef.current[serverName];
        if (!liveRuntime || liveRuntime.connectionStatus !== "connected") {
          clearDedupeKey();
          return "noop";
        }
        runtime = liveRuntime;

        if (
          flatAfterWait.some(
            (s) =>
              s.name === serverName &&
              remoteServerBelongsToProject(s, projectId),
          )
        ) {
          logger.warn(
            "persistRuntimeServerToProjectIfNeeded: runtime server not persisted because a saved server with the same name already exists",
            { serverName, projectId },
          );
          clearDedupeKey();
          return "skipped_existing_name";
        }

        let convexResult: ServerSyncResult;
        try {
          convexResult = await syncServerToConvex(serverName, runtime);
        } catch (syncError) {
          logger.error(
            "persistRuntimeServerToProjectIfNeeded: syncServerToConvex threw",
            {
              serverName,
              projectId,
              phase: "syncServerToConvex",
              error:
                syncError instanceof Error
                  ? syncError.message
                  : "Unknown error",
            },
          );
          clearDedupeKey();
          return "failed";
        }

        if (!convexResult.ok) {
          logger.error(
            "persistRuntimeServerToProjectIfNeeded: syncServerToConvex returned no server id",
            {
              serverName,
              projectId,
              phase: "after_syncServerToConvex",
              reason: convexResult.reason,
            },
          );
          clearDedupeKey();
          return "failed";
        }

        const echoStarted = Date.now();
        let echoed = false;
        while (Date.now() - echoStarted < PROJECT_SERVER_ECHO_WAIT_MS) {
          const flatEcho = activeProjectServersFlatRef.current;
          if (
            flatEcho?.some(
              (s) =>
                s.name === serverName &&
                remoteServerBelongsToProject(s, projectId),
            )
          ) {
            echoed = true;
            break;
          }
          await sleep(PROJECT_SERVERS_POLL_MS);
        }

        if (!echoed) {
          logger.warn(
            "persistRuntimeServerToProjectIfNeeded: timed out waiting for project server echo after persist",
            { serverName, projectId },
          );
        }

        clearDedupeKey();
        return "persisted";
      } catch (unexpected) {
        logger.error(
          "persistRuntimeServerToProjectIfNeeded: unexpected error",
          {
            serverName,
            projectId,
            error:
              unexpected instanceof Error
                ? unexpected.message
                : "Unknown error",
          },
        );
        clearDedupeKey();
        return "failed";
      }
    },
    [effectiveActiveProjectId, syncServerToConvex, logger],
  );

  /**
   * Resolve selected runtime server names → persisted Convex server ids for a
   * HOSTED send, persisting any ad-hoc/App server that isn't saved yet. The
   * hosted harness proxy + `authorize-batch` operate on real `Id<'servers'>`, so
   * a display name like "Excalidraw (App)" must become a Convex id before the
   * send (otherwise the mint endpoint 422s and the turn fails closed). Mirrors
   * the manual-connect persist path (`syncServerToConvex` → inject mapping).
   * THROWS if a name can't be resolved/persisted — the caller must fail the send
   * closed rather than send a name.
   */
  const ensureHostedServerIdsForNames = useCallback(
    async (
      serverNames: string[],
    ): Promise<Array<{ serverName: string; serverId: string }>> => {
      const out: Array<{ serverName: string; serverId: string }> = [];
      for (const serverName of serverNames) {
        const resolved = tryResolveProjectServer(serverName);
        if (resolved?.serverId) {
          out.push({ serverName, serverId: resolved.serverId });
          continue;
        }
        const entry = appStateServersRef.current[serverName];
        if (!entry) {
          throw new Error(
            `Cannot start: server "${serverName}" is not connected, so it can't be saved to the project.`,
          );
        }
        const synced = await syncServerToConvex(serverName, entry);
        if (!synced.ok) {
          throw new Error(
            synced.reason === "workspace-name-taken"
              ? `Cannot start: a server named "${serverName}" already exists in this workspace. Choose a different name.`
              : `Cannot start: failed to save server "${serverName}" to the project.`,
          );
        }
        injectHostedServerMapping(serverName, synced.serverId, synced.projectId);
        out.push({ serverName, serverId: synced.serverId });
      }
      return out;
    },
    [syncServerToConvex],
  );

  const removeServerFromConvex = useCallback(
    async (serverName: string, serverId: string | undefined) => {
      if (!serverId) {
        logger.warn("Server not found in Convex for deletion", { serverName });
        return;
      }

      try {
        await convexDeleteServer({ serverId, projectId: signInProjectId });
      } catch (error) {
        logger.error("Failed to remove server from Convex", {
          serverName,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    },
    [convexDeleteServer, logger, signInProjectId],
  );

  /**
   * Resolve the active project's Convex row for an in-place edit. The server
   * snapshot includes sibling projects, which can have servers with the same
   * name. Updating by id preserves stored secrets, OAuth tokens and app views.
   */
  const resolveProjectServerWriteTarget = useCallback(
    (originalServerName: string): HostedServerWriteTarget | undefined => {
      if (
        !isAuthenticated ||
        !effectiveActiveProjectId ||
        effectiveActiveProjectId === "none"
      ) {
        return undefined;
      }
      const projectId =
        effectiveProjects[effectiveActiveProjectId]?.sharedProjectId ??
        effectiveActiveProjectId;
      const rows =
        activeProjectServersFlatRef.current ?? activeProjectServersFlat;
      const row = indexProjectServersByName(rows ?? [], projectId).get(
        originalServerName,
      );
      if (!row || !remoteServerBelongsToProject(row, projectId)) return undefined;
      return { projectId, serverId: row._id };
    },
    [
      isAuthenticated,
      effectiveActiveProjectId,
      effectiveProjects,
      activeProjectServersFlat,
    ],
  );

  const persistServerToLocalProject = useCallback(
    (
      serverName: string,
      serverEntry: ServerWithName,
      options?: { originalServerName?: string },
    ) => {
      const targetProjectId =
        effectiveActiveProjectId !== "none"
          ? effectiveActiveProjectId
          : appState.activeProjectId;

      if (!targetProjectId || targetProjectId === "none") {
        return;
      }

      const project =
        effectiveProjects[targetProjectId] ??
        appState.projects[targetProjectId];
      if (!project) {
        return;
      }

      const nextServers = { ...project.servers };
      if (
        options?.originalServerName &&
        options.originalServerName !== serverName
      ) {
        delete nextServers[options.originalServerName];
      }
      nextServers[serverName] = serverEntry;

      dispatch({
        type: "UPDATE_PROJECT",
        projectId: targetProjectId,
        updates: { servers: nextServers },
      });
    },
    [
      effectiveActiveProjectId,
      effectiveProjects,
      appState.activeProjectId,
      appState.projects,
      dispatch,
    ],
  );

  const fetchAndStoreInitInfo = useCallback(
    async (serverName: string) => {
      try {
        const token = getOpToken(serverName);
        const result = await getInitializationInfo(serverName);
        if (isStaleOp(serverName, token)) return;
        if (result.success && result.initInfo) {
          dispatch({
            type: "SET_INITIALIZATION_INFO",
            name: serverName,
            initInfo: result.initInfo,
          });
        }
      } catch (error) {
        console.debug("Failed to fetch initialization info", {
          serverName,
          error,
        });
      }
    },
    [dispatch, getOpToken, isStaleOp],
  );

  /**
   * Stores init info from an inline connection result, or falls back to
   * fetching it via a separate request. Callers can fire-and-forget (no await)
   * or await depending on whether they need it resolved before continuing.
   */
  const storeInitInfo = useCallback(
    async (
      serverName: string,
      initInfo: Record<string, unknown> | null | undefined,
    ) => {
      if (initInfo) {
        dispatch({
          type: "SET_INITIALIZATION_INFO",
          name: serverName,
          initInfo,
        });
      } else {
        await fetchAndStoreInitInfo(serverName);
      }
    },
    [dispatch, fetchAndStoreInitInfo],
  );

  // Re-validate already-connected servers when the resolved effective
  // `mcpProtocolVersion` for them changes — either because the host-level
  // default flipped or a per-server override moved. The pinned wire mode
  // is part of every subsequent request payload (via
  // `buildResolverConnectionDefaults`), so a server that no longer speaks
  // the pinned version will fail every call after the switch; without this
  // re-test the durable "Connected" pill keeps lying until the user manually
  // toggles the server.
  //
  // Behavior:
  // - On the first observation of a connected server, seed the last-applied
  //   map without re-testing (so steady-state mounts don't trigger probes).
  // - On a subsequent observation where the resolved version differs, kick
  //   off `guardedReconnectServer` (which threads the new pin through
  //   `buildResolverConnectionDefaults` / `withProjectConnectionDefaults`).
  //   Dispatch `CONNECT_SUCCESS` or `CONNECT_FAILURE` based on the result so
  //   the toggle reflects reality.
  // - Race protection via the existing `nextOpToken` / `isStaleOp` pattern,
  //   so a user-initiated disconnect or another pin change supersedes an
  //   in-flight re-test.
  // - Drop entries for servers no longer in "connected" status so a manual
  //   reconnect re-seeds against the live pin rather than against whatever
  //   was last seen.
  const lastRevalidatedHostIdRef = useRef<string | undefined>(undefined);
  const lastRevalidatedHostPinRef = useRef<McpProtocolVersion | undefined>(
    undefined,
  );
  const lastRevalidatedHostLoadedRef = useRef(false);
  // Servers still connecting when the client's pin was edited. The re-test
  // after the connect lands has to report a refusal of that pin.
  const pendingHostPinEditsRef = useRef(new Set<string>());
  const lastRevalidatedOverrideRef = useRef(
    new Map<string, McpProtocolVersion | undefined>(),
  );
  useEffect(() => {
    const rawHostPin = activeMcpProfile?.mcpProtocolVersion;
    const hostPin: McpProtocolVersion | undefined =
      typeof rawHostPin === "string" && isKnownProtocolVersion(rawHostPin)
        ? rawHostPin
        : undefined;
    // Anything but a pin edit may negotiate past the pin: a client switch, or
    // the lead client's profile arriving after its server connected.
    const clientSwitched = lastRevalidatedHostIdRef.current !== activeHostId;
    lastRevalidatedHostIdRef.current = activeHostId;
    // The project default client has no host id, so its config loading is
    // told apart from an edit by the config appearing.
    const hostLoaded = activeHostConfig != null;
    const hostArrived = hostLoaded && !lastRevalidatedHostLoadedRef.current;
    lastRevalidatedHostLoadedRef.current = hostLoaded;
    // A pin edit is a new selection, so a pin the server turned down earlier
    // no longer exempts it: picking that pin again must report the refusal.
    const pinEdited =
      !clientSwitched &&
      !hostArrived &&
      lastRevalidatedHostPinRef.current !== hostPin;
    lastRevalidatedHostPinRef.current = hostPin;
    // An edit belongs to the client it was made on.
    if (clientSwitched) pendingHostPinEditsRef.current.clear();
    if (pinEdited) {
      for (const [name, server] of Object.entries(appState.servers)) {
        if (server.unsupportedHostProtocolPin) {
          dispatch({ type: "PROTOCOL_PIN_UNSUPPORTED", name, pin: undefined });
        }
      }
    }

    const observed = new Set<string>();
    const overrideObserved = new Set<string>();
    for (const [name, server] of Object.entries(appState.servers)) {
      const connected = server.connectionStatus === "connected";
      if (!connected && server.connectionStatus !== "connecting") continue;

      const resolved = tryResolveProjectServer(name);
      const serverId = resolved?.serverId;
      const rawOverride =
        serverId && activeHostConfig
          ? activeHostConfig.serverConnectionOverrides?.[serverId]
              ?.mcpProtocolVersionOverride
          : undefined;
      const serverOverride: McpProtocolVersion | undefined =
        typeof rawOverride === "string" && isKnownProtocolVersion(rawOverride)
          ? rawOverride
          : undefined;
      // A per-server override edit is a pin edit too, so a refusal of the pin
      // it resolves to is reported rather than negotiated past.
      const overrideEdited =
        !clientSwitched &&
        !hostArrived &&
        lastRevalidatedOverrideRef.current.has(name) &&
        lastRevalidatedOverrideRef.current.get(name) !== serverOverride;
      overrideObserved.add(name);
      if (!connected && pinEdited) pendingHostPinEditsRef.current.add(name);
      // An override edited mid-connect stays unconsumed, so the re-test after
      // the connect lands still knows about it.
      if (!connected && overrideEdited) continue;
      // The edit also drops a recorded refusal. Consume it on the next pass,
      // once the cleared entry is what the reconnect resolves against.
      if (overrideEdited && server.unsupportedHostProtocolPin) {
        observed.add(name);
        dispatch({ type: "PROTOCOL_PIN_UNSUPPORTED", name, pin: undefined });
        continue;
      }
      lastRevalidatedOverrideRef.current.set(name, serverOverride);
      if (!connected) continue;
      const pendingPinEdit = pendingHostPinEditsRef.current.delete(name);
      observed.add(name);
      // Same precedence as the connect resolver (shared helper) so the
      // "did the effective version change?" decision matches what we would
      // actually connect with — including the config pin and the 2026 era
      // implied by the server's OAuth profile, not just override/host default.
      const effective = resolveEffectiveWireProtocolVersion({
        serverConfig: server.config,
        server,
        serverOverride,
        hostPin,
      });

      const seenBefore = lastAppliedProtocolVersionRef.current.has(name);
      const previous = lastAppliedProtocolVersionRef.current.get(name);
      lastAppliedProtocolVersionRef.current.set(name, effective);

      // Initial observation seeds without probing.
      if (!seenBefore) continue;
      if (previous === effective) continue;

      // Resolved pin changed for a connected server. Re-test asynchronously;
      // dispatch CONNECT_FAILURE if the server can't speak the new wire mode
      // (e.g. legacy 2025 server with the host now pinned to a draft).
      const serverConfig = server.config;
      const useOAuth = server.useOAuth ?? false;
      const token = nextOpToken(name);
      void (async () => {
        try {
          const result = await guardedReconnectServer(
            name,
            serverConfig,
            { attempt: "protocol_revalidation" },
            undefined,
            !pinEdited && !pendingPinEdit && !overrideEdited,
            undefined,
            () => !isStaleOp(name, token),
          );
          if (isStaleOp(name, token)) return;
          if (result?.success) {
            dispatch({
              type: "CONNECT_SUCCESS",
              name,
              config: serverConfig,
              tokens: undefined,
              useOAuth,
            });
            if (result.initInfo) {
              await storeInitInfo(name, result.initInfo).catch(() => {});
            }
            return;
          }
          const errorMessage =
            (typeof result?.error === "string" && result.error.length > 0
              ? result.error
              : undefined) ??
            `Server does not speak the pinned MCP protocol version (${
              effective ?? "default"
            })`;
          // Thread backend-attached normalized so the reducer doesn't
          // re-derive a less-specific slug from just the message string.
          const reTestNormalized = (result as { normalized?: unknown })
            ?.normalized;
          dispatch({
            type: "CONNECT_FAILURE",
            name,
            error: errorMessage,
            ...(reTestNormalized && typeof reTestNormalized === "object"
              ? { normalized: reTestNormalized as NormalizedError }
              : {}),
          });
        } catch (error) {
          if (isStaleOp(name, token)) return;
          const errorMessage =
            error instanceof Error
              ? error.message
              : "Connection re-test failed after protocol version change";
          dispatch({
            type: "CONNECT_FAILURE",
            name,
            error: errorMessage,
            normalized: resolveConnectFailureNormalized(error, errorMessage),
          });
        }
      })();
    }

    // Drop entries for servers no longer in "connected" status so the next
    // manual connect re-seeds against the current pin.
    for (const name of Array.from(
      lastAppliedProtocolVersionRef.current.keys(),
    )) {
      if (!observed.has(name)) {
        lastAppliedProtocolVersionRef.current.delete(name);
      }
    }
    for (const name of Array.from(lastRevalidatedOverrideRef.current.keys())) {
      if (!overrideObserved.has(name)) {
        lastRevalidatedOverrideRef.current.delete(name);
      }
    }
    for (const name of Array.from(pendingHostPinEditsRef.current)) {
      if (!overrideObserved.has(name)) {
        pendingHostPinEditsRef.current.delete(name);
      }
    }
  }, [
    appState.servers,
    activeMcpProfile?.mcpProtocolVersion,
    activeHostConfig,
    activeHostId,
    dispatch,
    guardedReconnectServer,
    isStaleOp,
    nextOpToken,
    storeInitInfo,
  ]);

  const testConnectionAfterOAuth = useCallback(
    async (
      serverConfig: MCPServerConfig,
      serverName: string,
      target?: { projectId: string; serverId: string },
    ) => {
      try {
        const firstResult = await guardedTestConnection(
          serverConfig,
          serverName,
          undefined,
          target,
        );
        if (
          firstResult.success ||
          !shouldRetryOAuthConnectionFailure(firstResult.error)
        ) {
          return firstResult;
        }

        logger.warn(
          "Retrying OAuth connection after transient transport error",
          {
            serverName,
            error: firstResult.error,
          },
        );
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown connection error";
        if (!shouldRetryOAuthConnectionFailure(errorMessage)) {
          throw error;
        }

        logger.warn("Retrying OAuth connection after transport exception", {
          serverName,
          error: errorMessage,
        });
      }

      await delay(OAUTH_CONNECTION_RETRY_DELAY_MS);
      return guardedTestConnection(serverConfig, serverName, undefined, target);
    },
    [guardedTestConnection, logger],
  );

  const resolveOAuthInitiationInputs = useCallback(
    async (
      formData: ServerFormData,
    ): Promise<ResolvedOAuthInitiationInputs> => {
      let registryOAuthConfig: RegistryOAuthConfigResponse | null = null;

      if (formData.registryServerId) {
        try {
          registryOAuthConfig = (await convex.query(
            "registryServers:getRegistryServerOAuthConfig" as any,
            { registryServerId: formData.registryServerId } as any,
          )) as RegistryOAuthConfigResponse | null;
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : "Unknown error";
          throw new Error(
            `Failed to resolve registry OAuth config: ${errorMessage}`,
          );
        }
      }

      const clientId =
        typeof registryOAuthConfig?.clientId === "string" &&
        registryOAuthConfig.clientId.trim() !== ""
          ? registryOAuthConfig.clientId
          : formData.clientId;
      const scopes =
        Array.isArray(registryOAuthConfig?.scopes) &&
        registryOAuthConfig.scopes.every(
          (scope): scope is string => typeof scope === "string",
        )
          ? registryOAuthConfig.scopes
          : formData.oauthScopes;

      return {
        clientId,
        clientSecret: formData.clientSecret,
        hasClientSecret: Boolean(
          formData.clientSecret || formData.hasClientSecret,
        ),
        registryServerId: formData.registryServerId,
        scopes,
        useRegistryOAuthProxy: Boolean(clientId && formData.registryServerId),
      };
    },
    [convex],
  );

  const handleOAuthCallbackComplete = useCallback(
    async (
      code: string,
      state: string | null,
      iss: string | null,
      hostedCallbackContext: ReturnType<typeof getHostedOAuthCallbackContext>,
      isCancelled: () => boolean = () => false,
    ) => {
      const finishDiagnostic = startDesktopOperation("oauth_callback");
      const pendingServerName =
        hostedCallbackContext?.serverName ??
        findPendingSignInByState(state)?.serverName ??
        localStorage.getItem(OAUTH_PENDING_STORAGE_KEY);
      const isServerSideProjectCallback =
        isAuthenticated &&
        hostedCallbackContext?.surface === "project" &&
        (HOSTED_MODE || Boolean(hostedCallbackContext.sessionId));
      const localSessionTarget =
        !HOSTED_MODE &&
        isServerSideProjectCallback &&
        hostedCallbackContext.projectId &&
        hostedCallbackContext.serverId
          ? {
              projectId: hostedCallbackContext.projectId,
              serverId: hostedCallbackContext.serverId,
            }
          : undefined;
      const suppressErrorToast =
        hostedCallbackContext?.suppressErrorToast === true;
      const suppressSuccessToast =
        hostedCallbackContext?.suppressSuccessToast === true;
      const handleLiveOAuthTrace = (oauthTrace: OAuthTrace) => {
        const traceServerName =
          oauthTrace.serverName ??
          hostedCallbackContext?.serverName ??
          pendingServerName ??
          null;
        if (traceServerName) {
          updateServerOAuthTrace(traceServerName, oauthTrace);
        }
      };

      const assertProjectAccess = () => {
        if (isCancelled()) throw new Error("OAuth callback was canceled.");
        if (hostedCallbackContext?.surface !== "project") return;
        if (
          checkProjectOAuthAccess(
            hostedCallbackContext,
            oauthAccessRef.current,
          ) !== "allow"
        ) {
          throw new Error(
            "Your session or project access changed. Return to the server and reconnect.",
          );
        }
      };
      try {
        if (
          hostedCallbackContext?.chatAuthContinuationId &&
          isStaleChatAuthCallback(
            hostedCallbackContext.chatAuthContinuationId,
            await authorizationFlowDigest(state),
          )
        ) {
          finishDiagnostic(true);
          logger.info("Ignored stale chat OAuth callback");
          if (
            pendingServerName &&
            localStorage.getItem(
              `mcp-oauth-issued-state-${pendingServerName}`,
            ) === state
          ) {
            const message =
              "This sign-in is no longer waiting. Return to the chat and try again.";
            failPendingOAuthConnection(message);
            if (!suppressErrorToast) toast.error(message);
          }
          return;
        }
        assertProjectAccess();
        // Dispatch "connecting" before the token exchange so SYNC_AGENT_STATUS
        // (which fires concurrently) cannot set the server back to
        // "disconnected" while it is in flight. It follows the stale-callback
        // check on purpose: an ignored callback must not leave the server
        // "connecting". Only a chat callback awaits a digest before that check.
        const connectingName =
          hostedCallbackContext?.serverName ?? pendingServerName;
        const callbackServer = connectingName
          ? effectiveServers[connectingName]
          : undefined;
        if (connectingName && callbackServer)
          dispatch({
            type: "CONNECT_REQUEST",
            name: connectingName,
            config: callbackServer.config,
            select: true,
          });
        const result = isServerSideProjectCallback
          ? await completeHostedOAuthCallback(hostedCallbackContext, code, {
              callbackState: state,
              callbackIss: iss,
              assertProjectAccess,
              onTraceUpdate: handleLiveOAuthTrace,
            })
          : await handleOAuthCallback(code, {
              onTraceUpdate: handleLiveOAuthTrace,
              callbackState: state,
              callbackIss: iss,
              assertProjectAccess,
              serverName: connectingName,
            });

        if (isCancelled()) return;

        finishDiagnostic(result.success);

        if (!result.success && hostedCallbackContext?.surface === "project") {
          const access = checkProjectOAuthAccess(
            hostedCallbackContext,
            oauthAccessRef.current,
          );
          if (access !== "allow") {
            recoverProjectOAuth(hostedCallbackContext, access, state);
            return;
          }
        }
        if (!result.success)
          logger.warn("OAuth completion rejected", {
            requestId: result.requestId,
            failureStage: result.failureStage ?? "hosted-completion",
            identityMatch:
              !hostedCallbackContext ||
              hostedCallbackContext.initiatingUserId ===
                oauthAccessRef.current.userId,
            deliveryMode: window.isElectron ? "ipc" : "browser",
            appVersion: __APP_VERSION__,
          });
        localStorage.removeItem("mcp-oauth-return-hash");
        const completedServerName =
          result.serverName ??
          hostedCallbackContext?.serverName ??
          pendingServerName ??
          undefined;
        if (hostedCallbackContext) {
          // Local-mode project flows write the marker too; clear it here.
          clearHostedOAuthPendingState(completedServerName);
        }
        if (
          result.success &&
          (!completedServerName ||
            localStorage.getItem(OAUTH_PENDING_STORAGE_KEY) ===
              completedServerName)
        ) {
          localStorage.removeItem(OAUTH_PENDING_STORAGE_KEY);
        }

        if (!result.success && onlyStoresCredential(hostedCallbackContext)) {
          if (!suppressErrorToast) {
            toast.error(result.error ?? "Could not connect the account");
          }
          return;
        }
        if (result.success && onlyStoresCredential(hostedCallbackContext)) {
          markOnboardingSignInCompleted(hostedCallbackContext?.pluginSignIn);
          const settledServerName =
            result.serverName ?? hostedCallbackContext?.serverName;
          // Reconnect in hosted mode too, and publish the outcome. The callback
          // marked the server "connecting" before the exchange, and the
          // redirect left it disconnected: without this, a call waiting on a
          // per-login sign-in finds no live connection and fails as "could
          // not retry". A failed reconnect still lets the waiting call settle.
          const existing = settledServerName
            ? (appStateServersRef.current[settledServerName] ??
              latestEffectiveServersRef.current[settledServerName])
            : undefined;
          if (settledServerName && existing) {
            try {
              const reconnected = await guardedReconnectServer(
                settledServerName,
                existing.config,
                undefined,
                undefined,
                undefined,
                localSessionTarget,
              );
              if (isCancelled()) return;
              if (reconnected?.success) {
                dispatch({
                  type: "CONNECT_SUCCESS",
                  name: settledServerName,
                  config: existing.config,
                  tokens: undefined,
                  useOAuth: true,
                });
                if (reconnected.initInfo)
                  storeInitInfo(settledServerName, reconnected.initInfo).catch(
                    (err) =>
                      logger.warn("Failed to fetch init info", {
                        serverName: settledServerName,
                        err,
                      }),
                  );
              } else {
                const reconnectNormalized = (
                  reconnected as { normalized?: unknown } | undefined
                )?.normalized;
                dispatch({
                  type: "CONNECT_FAILURE",
                  name: settledServerName,
                  error:
                    (typeof reconnected?.error === "string" &&
                    reconnected.error.length > 0
                      ? reconnected.error
                      : undefined) ??
                    "The server could not reconnect after sign-in. Reconnect it to try again.",
                  ...(reconnectNormalized &&
                  typeof reconnectNormalized === "object"
                    ? { normalized: reconnectNormalized as NormalizedError }
                    : {}),
                });
              }
            } catch (error) {
              if (isCancelled()) return;
              const errorMessage =
                error instanceof Error
                  ? error.message
                  : "The server could not reconnect after sign-in. Reconnect it to try again.";
              dispatch({
                type: "CONNECT_FAILURE",
                name: settledServerName,
                error: errorMessage,
                normalized: resolveConnectFailureNormalized(error, errorMessage),
              });
            }
          }
          // A step-up or sign-in that was waiting on this connection settles
          // here too. This branch used to return first, so a saved call never
          // resumed after a hosted connection-intent callback.
          if (settledServerName) {
            const notRetried = await settleSignInCallback(settledServerName, {
              state,
              credentialId: result.credentialId,
              continuationId: hostedCallbackContext?.chatAuthContinuationId,
            });
            if (notRetried) toast.info(notRetried);
          }
          if (!isServerSideProjectCallback) notifyOAuthConnectionsChanged();
          if (!suppressSuccessToast) toast.success("Account connected");
          return;
        }
        if (result.success && result.serverConfig && result.serverName) {
          const serverName = result.serverName;
          // Prefer the runtime entry over the project catalog: it holds the
          // user's freshly-saved OAuth config (clientId/secret/scopes/issuer),
          // which the catalog round-trip can lag or drop. Rebuilding from the
          // catalog here — then syncing back — is what reset the config after a
          // reconnect that needed re-auth.
          const existingServer =
            appStateServersRef.current[serverName] ??
            latestEffectiveServersRef.current[serverName];
          const mergedServerConfig = mergeOAuthCallbackServerConfig(
            existingServer?.config,
            result.serverConfig,
          );
          const storedOAuthConfig = readStoredOAuthConfig(serverName);
          const storedClientCredentials =
            readStoredClientCredentials(serverName);
          const resolvedOAuthProfile = buildResolvedOAuthProfile({
            serverName,
            serverUrl: String(mergedServerConfig.url),
            existingProfile: existingServer?.oauthFlowProfile,
            storedOAuthConfig,
            storedClientCredentials,
            oauthResourceUrl: result.oauthResourceUrl,
          });
          const oauthServerEntry: ServerWithName = {
            ...(existingServer ?? {}),
            name: serverName,
            config: mergedServerConfig,
            lastConnectionTime:
              existingServer?.lastConnectionTime ?? new Date(),
            connectionStatus:
              existingServer?.connectionStatus ?? "disconnected",
            retryCount: existingServer?.retryCount ?? 0,
            enabled: existingServer?.enabled ?? true,
            oauthTokens: existingServer?.oauthTokens,
            oauthFlowProfile: resolvedOAuthProfile,
            hasClientSecret: existingServer?.hasClientSecret,
            xaaAuthzIssuer: existingServer?.xaaAuthzIssuer,
            xaaAllowPathScopedIssuer: existingServer?.xaaAllowPathScopedIssuer,
            oauthAllowPathScopedIssuer:
              existingServer?.oauthAllowPathScopedIssuer,
            initializationInfo: existingServer?.initializationInfo,
            useOAuth: true,
            oauthProtocolMode:
              existingServer?.oauthProtocolMode ??
              storedOAuthConfig.protocolMode ??
              resolvedOAuthProfile?.protocolVersion ??
              "2025-11-25",
            lastOAuthTrace: result.oauthTrace,
          };

          dispatch({
            type: "UPSERT_SERVER",
            name: serverName,
            server: oauthServerEntry,
          });
          if (!isAuthenticated) {
            persistServerToLocalProject(serverName, oauthServerEntry);
          } else if (!localSessionTarget) {
            // Sync against the project/server the OAuth flow was pinned to
            // when the redirect started, not the ambient active project. The
            // active organization can resolve to the fallback org (first
            // owned org) during the post-callback remount, and syncing by
            // name against that org's project used to create an
            // unauthenticated duplicate of the server there. The pin applies
            // to hosted AND legacy (local-mode) completions — both funnel
            // into this same Convex sync.
            const pinnedTarget = hostedCallbackContext?.projectId
              ? {
                  projectId: hostedCallbackContext.projectId,
                  serverId: hostedCallbackContext.serverId ?? null,
                }
              : undefined;
            // Fire-and-forget, so a refusal has to be inspected: it resolves
            // rather than rejecting, and the OAuth profile silently never
            // reaches Convex. Warn on both, and tell the user about the one
            // they can act on — a taken name will refuse every retry.
            syncServerToConvex(
              serverName,
              oauthServerEntry,
              undefined,
              pinnedTarget,
            )
              .then((synced) => {
                if (synced.ok) return;
                logger.warn("OAuth profile was not saved to Convex", {
                  serverName,
                  reason: synced.reason,
                });
                if (
                  synced.reason === "workspace-name-taken" &&
                  !suppressErrorToast
                ) {
                  toast.error(
                    `Signed in, but "${serverName}" could not be saved: that name already belongs to another project in this workspace.`,
                  );
                }
              })
              .catch((error) =>
                logger.warn("Failed to sync OAuth profile to Convex", {
                  serverName,
                  error,
                }),
              );
          } else {
            // This sign-in changed the member's credential, not the project
            // server. A member who can use the server may not be able to edit it.
            notifyOAuthConnectionsChanged();
          }

          // A conformance problem that did not block the OAuth flow (today: an
          // RFC 9207 `iss` mismatch on a version that does not mandate the
          // check). Surfaced here, on the successful OAuth completion, rather
          // than alongside the connection result: the MCP connection test that
          // follows can fail for entirely unrelated reasons, and the mismatch
          // must not disappear behind that error. The trace step alone lives in
          // the OAuth logs panel, which nobody is looking at while connecting.
          if (result.warning) {
            logger.warn("OAuth conformance warning", {
              serverName,
              warning: result.warning,
            });
            toast.warning(result.warning);
          }

          dispatch({
            type: "CONNECT_REQUEST",
            name: serverName,
            config: mergedServerConfig,
            select: true,
          });

          try {
            const connectionResult = await testConnectionAfterOAuth(
              withProjectConnectionDefaults(mergedServerConfig),
              serverName,
              localSessionTarget,
            );
            if (isCancelled()) return;
            if (connectionResult.success) {
              dispatch({
                type: "CONNECT_SUCCESS",
                name: serverName,
                config: mergedServerConfig,
                tokens: undefined,
                useOAuth: true,
                oauthTrace: result.oauthTrace,
              });
              logger.info("OAuth connection successful", { serverName });
              const notRetried = await settleSignInCallback(serverName, {
                state,
                credentialId: result.credentialId,
                continuationId: hostedCallbackContext?.chatAuthContinuationId,
              });
              if (notRetried) toast.info(notRetried);
              if (!suppressSuccessToast) {
                toast.success(
                  `OAuth connection successful! Connected to ${serverName}.`,
                );
              }
              storeInitInfo(serverName, connectionResult.initInfo).catch(
                (err) =>
                  logger.warn("Failed to fetch init info", {
                    serverName,
                    err,
                  }),
              );
            } else {
              cancelPendingChatScopeStepUpForCallback(
                serverName,
                connectionResult.error ||
                  "The server could not reconnect after authorization.",
                await authorizationFlowDigest(state),
                hostedCallbackContext?.chatAuthContinuationId,
              );
              cancelPendingDirectScopeStepUpReplayForCallback(
                serverName,
                await authorizationFlowDigest(state),
              );
              noteSignInCallbackFailed(serverName);
              dispatch({
                type: "CONNECT_FAILURE",
                name: serverName,
                error:
                  connectionResult.error ||
                  "Connection test failed after OAuth",
                normalized: (connectionResult as { normalized?: unknown })
                  .normalized as any,
                oauthTrace: result.oauthTrace,
              });
              logger.error("OAuth connection test failed", {
                serverName,
                error: connectionResult.error,
              });
              if (!suppressErrorToast) {
                toast.error(
                  `OAuth succeeded but connection test failed: ${connectionResult.error}`,
                );
              }
            }
          } catch (connectionError) {
            if (isCancelled()) return;
            cancelPendingChatScopeStepUpForCallback(
              serverName,
              "The server could not reconnect after authorization.",
              await authorizationFlowDigest(state),
              hostedCallbackContext?.chatAuthContinuationId,
            );
            cancelPendingDirectScopeStepUpReplayForCallback(
              serverName,
              await authorizationFlowDigest(state),
            );
            noteSignInCallbackFailed(serverName);
            const errorMessage =
              connectionError instanceof Error
                ? connectionError.message
                : "Unknown connection error";
            dispatch({
              type: "CONNECT_FAILURE",
              name: serverName,
              error: errorMessage,
              normalized: resolveConnectFailureNormalized(
                connectionError,
                errorMessage,
              ),
              oauthTrace: result.oauthTrace,
            });
            logger.error("OAuth connection test error", {
              serverName,
              error: errorMessage,
            });
            if (!suppressErrorToast) {
              toast.error(
                `OAuth succeeded but connection test failed: ${errorMessage}`,
              );
            }
          }
        } else {
          throw {
            message: result.error || "OAuth callback failed",
            oauthTrace: result.oauthTrace,
          };
        }
      } catch (error) {
        if (isCancelled()) return;
        const errorMessage =
          error instanceof Error
            ? error.message
            : typeof error === "object" &&
                error !== null &&
                "message" in error &&
                typeof (error as { message?: unknown }).message === "string"
              ? (error as { message: string }).message
              : "Unknown error";
        if (!suppressErrorToast) {
          toast.error(`Error completing OAuth flow: ${errorMessage}`);
        }
        finishDiagnostic(false, error);
        logger.error("OAuth callback failed", { error: errorMessage });
        const oauthTrace =
          typeof error === "object" && error !== null && "oauthTrace" in error
            ? (error as { oauthTrace?: OAuthTrace }).oauthTrace
            : undefined;
        const failedServerName =
          failPendingOAuthConnection(errorMessage, oauthTrace) ??
          pendingServerName;
        if (failedServerName) {
          cancelPendingChatScopeStepUpForCallback(
            failedServerName,
            errorMessage,
            await authorizationFlowDigest(state),
            hostedCallbackContext?.chatAuthContinuationId,
          );
          cancelPendingDirectScopeStepUpReplayForCallback(
            failedServerName,
            await authorizationFlowDigest(state),
          );
          noteSignInCallbackFailed(failedServerName);
          logger.warn("Marked pending OAuth connection as failed", {
            serverName: failedServerName,
            error: errorMessage,
          });
        }
      }
    },
    [
      dispatch,
      failPendingOAuthConnection,
      recoverProjectOAuth,
      isAuthenticated,
      logger,
      persistServerToLocalProject,
      storeInitInfo,
      testConnectionAfterOAuth,
      guardedTestConnection,
      syncServerToConvex,
      updateServerOAuthTrace,
      withProjectConnectionDefaults,
      effectiveServers,
    ],
  );

  useEffect(() => {
    if (isDebugOAuthCallbackPath(window.location.pathname)) {
      return;
    }

    if (isLoading) return;
    if (isAuthLoading) return;

    // The callback's answer, from the inbox `main.tsx` moved it into before
    // telemetry started (the address bar holds only `?oauth_pending=1`). Read,
    // not consumed: this effect re-runs on every dependency change and the
    // attempt key below is what dedupes it. Consumed at the two exits that
    // leave the callback route.
    const urlParams = readOAuthCallbackParams() ?? new URLSearchParams();
    const callbackAttempt = readOAuthCallbackAttempt();
    const code = urlParams.get("code");
    const state = urlParams.get("state");
    const error = urlParams.get("error");
    // 2R-iss: RFC 9207 issuer identification from the callback URL.
    const iss = urlParams.get("iss");
    const errorDescription = urlParams.get("error_description");
    const electronCallbackUrl = buildElectronMcpCallbackUrl();
    // Read in local mode too: the pending marker pins the org/project/server
    // the flow started from, and the post-callback sync needs that pin
    // regardless of whether completion runs hosted (backend session) or
    // legacy (client-side token exchange).
    const hostedOAuthCallbackContext = getHostedOAuthCallbackContext();
    if (electronCallbackUrl) {
      return;
    }
    const isHostedProjectCallback =
      hostedOAuthCallbackContext?.surface === "project";
    const attempt = `${state}:${code ?? error}`;
    const pendingSignIn = findPendingSignInByState(state);
    const pendingServer =
      hostedOAuthCallbackContext?.serverName ??
      pendingSignIn?.serverName ??
      localStorage.getItem(OAUTH_PENDING_STORAGE_KEY);
    const issuedState = pendingServer
      ? localStorage.getItem(`mcp-oauth-issued-state-${pendingServer}`)
      : null;
    if (oauthCallbackHandledRef.current.has(attempt)) return;
    if (isHostedProjectCallback && (code || error)) {
      const access = checkProjectOAuthAccess(
        hostedOAuthCallbackContext,
        oauthAccessRef.current,
      );
      if (access === "wait") return;
      if (access !== "allow") {
        // A delayed result must not discard a newer authorization attempt.
        if (issuedState && issuedState !== state) return;
        oauthCallbackHandledRef.current.add(attempt);
        finishSignIn(state)();
        recoverProjectOAuth(hostedOAuthCallbackContext, access, state);
        return;
      }
    }
    if (isAuthenticated && (isLoadingProjects || !effectiveActiveProjectId)) {
      return;
    }
    if (code) {
      if (hostedOAuthCallbackContext && !isHostedProjectCallback) {
        return; // Handled by App.tsx hosted OAuth interception
      }
      if (oauthCallbackHandledRef.current.has(attempt)) {
        return;
      }

      // Prefer the hostedOAuthCallbackContext server name (already validated),
      // then the state-matched sign-in claim, then the legacy localStorage key.
      const earlyPendingName =
        hostedOAuthCallbackContext?.serverName ??
        pendingSignIn?.serverName ??
        localStorage.getItem(OAUTH_PENDING_STORAGE_KEY);

      // A `?code=` in the URL is NOT proof the callback is ours. This effect
      // runs on every route, so any other OAuth-shaped return lands here too —
      // notably the GitHub App bind at `/settings/integrations/github/callback`,
      // which this handler used to claim, fail, toast "No pending OAuth flow
      // found", and then navigate away from, stripping GitHub's `code`/`state`
      // out of the URL before the route that owned them could read them.
      //
      // The guard is DERIVED, not a path denylist: both completion paths read
      // exactly this pending marker and throw "No pending OAuth flow found"
      // when it is absent (`mcp-oauth.ts` — `handleOAuthCallback` and
      // `completeHostedOAuthCallback`). So with no marker there is no MCP flow
      // to complete and claiming the callback could only ever have failed. A
      // path list would have to grow by hand for every future OAuth route and
      // would silently break the one nobody remembered to add.
      //
      // Deliberate consequence: a genuinely orphaned MCP callback (marker lost
      // to a cleared localStorage or another tab) no longer raises a toast. It
      // was unrecoverable either way, the message named nothing the user could
      // act on, and leaving the URL intact is more honest than navigating away
      // from a callback we cannot attribute.
      if (!earlyPendingName) {
        return;
      }

      oauthCallbackHandledRef.current.add(attempt);

      // Captured before completion: handleOAuthCallbackComplete clears the
      // return-hash key as part of its cleanup.
      const savedHash = localStorage.getItem("mcp-oauth-return-hash") || "";
      const isFirstRunCallback =
        getFirstRunOAuthReturnServerName() === earlyPendingName;
      let wasCancelled = false;
      const markCancelled = () => {
        wasCancelled = true;
      };
      if (isFirstRunCallback) {
        window.addEventListener(FIRST_RUN_OAUTH_CANCELLED_EVENT, markCancelled);
      }
      const restoreCallbackUrl = () => {
        // A newer answer arrived on the same page while this one settled (or
        // the page has left the callback): it is not this exchange's to
        // consume or navigate away from.
        if (readOAuthCallbackAttempt() !== callbackAttempt) return;
        // The exchange has settled either way, so the answer is spent (or
        // abandoned, on a cancel): it must not outlive the flow.
        consumeOAuthCallbackParams(callbackAttempt);
        if (wasCancelled) return;
        // The pending marker pinned the organization the flow started in.
        // Re-apply it as the explicit selection before navigating: most
        // routes (e.g. /servers) carry no org, so restoring the path alone
        // would render it under whatever org the fallback resolution picks
        // once the marker is cleared.
        const markerOrganizationId = hostedOAuthCallbackContext?.organizationId;
        if (markerOrganizationId) {
          restoreActiveOrganizationId?.(markerOrganizationId);
        }
        // Navigate through the app router, not raw history.replaceState —
        // the router never observes replaceState, so route-derived state
        // (org-scoped routes, active tab) would go stale. The marker's
        // returnPath is the exact location the user connected from.
        const returnTarget = hostedOAuthCallbackContext?.returnPath
          ? resolveHostedOAuthReturnPath(hostedOAuthCallbackContext)
          : restorePathAfterOAuthCallback(window.location.pathname, savedHash);
        navigateApp(returnTarget, { replace: true });
      };

      // Consume the answer and leave the callback route only after completion
      // settles. The pending-marker org pin (use-app-state) is scoped to "a
      // callback answer is pending" (the inbox, formerly `?code=` in the URL);
      // ending that eagerly killed the pin mid-completion, so the active
      // org/project flipped to the fallback organization while the token
      // exchange was still in flight.
      const releaseSignIn = finishSignIn(state, {
        serverName: earlyPendingName,
        projectId: hostedOAuthCallbackContext?.projectId,
        serverId: hostedOAuthCallbackContext?.serverId,
        keepsConnection: onlyStoresCredential(hostedOAuthCallbackContext),
      });
      void handleOAuthCallbackComplete(
        code,
        state,
        iss,
        isHostedProjectCallback ? hostedOAuthCallbackContext : null,
        () => wasCancelled,
      ).finally(() => {
        releaseSignIn();
        if (isFirstRunCallback) {
          window.removeEventListener(
            FIRST_RUN_OAUTH_CANCELLED_EVENT,
            markCancelled,
          );
        }
        restoreCallbackUrl();
      });
    } else if (error) {
      if (hostedOAuthCallbackContext && !isHostedProjectCallback) {
        return; // Handled by App.tsx hosted OAuth interception
      }
      const errorMessage = errorDescription
        ? `${error}: ${errorDescription}`
        : error;
      const savedHash = localStorage.getItem("mcp-oauth-return-hash") || "";

      oauthCallbackHandledRef.current.add(attempt);
      finishSignIn(
        state,
        pendingServer
          ? {
              serverName: pendingServer,
              projectId: hostedOAuthCallbackContext?.projectId,
              serverId: hostedOAuthCallbackContext?.serverId,
            }
          : undefined,
      )();
      // Denied/failed authorizations return the user to where they started
      // too: same org restore + router-aware navigation as the success path.
      const leaveFailedCallback = () => {
        const markerOrganizationId = hostedOAuthCallbackContext?.organizationId;
        if (markerOrganizationId) {
          restoreActiveOrganizationId?.(markerOrganizationId);
        }
        const returnTarget = hostedOAuthCallbackContext?.returnPath
          ? resolveHostedOAuthReturnPath(hostedOAuthCallbackContext)
          : restorePathAfterOAuthCallback(window.location.pathname, savedHash);
        consumeOAuthCallbackParams(callbackAttempt);
        navigateApp(returnTarget, { replace: true });
      };
      void authorizationFlowDigest(state)
        .then((digest) => {
          if (
            isStaleChatAuthCallback(
              hostedOAuthCallbackContext?.chatAuthContinuationId,
              digest,
            )
          ) {
            leaveFailedCallback();
            return;
          }
          if (hostedOAuthCallbackContext?.suppressErrorToast !== true) {
            toast.error(`OAuth authorization failed: ${errorMessage}`);
          }
          const failedServerName = failPendingOAuthConnection(
            errorMessage,
            undefined,
            // Denying another account says nothing about the one in use.
            Boolean(hostedOAuthCallbackContext?.connectionIntent),
            error === "access_denied" ? "access_denied" : "callback",
          );
          cancelPendingChatScopeStepUpForCallback(
            failedServerName ?? undefined,
            errorMessage,
            digest,
            hostedOAuthCallbackContext?.chatAuthContinuationId,
          );
          cancelPendingDirectScopeStepUpReplayForCallback(
            failedServerName ?? undefined,
            digest,
          );
          if (failedServerName) noteSignInCallbackFailed(failedServerName);
          logger.warn("OAuth authorization failed before callback completion", {
            serverName: failedServerName,
            error,
            errorDescription,
          });
          leaveFailedCallback();
        })
        .catch((error: unknown) => {
          logger.warn("Could not settle the failed sign-in callback", {
            error,
          });
          toast.error("Could not finish sign-in. Please try again.");
          // Settling failed, but the user still leaves the callback URL.
          leaveFailedCallback();
        });
    }
  }, [
    recoverProjectOAuth,
    callbackLocation.pathname,
    callbackLocation.search,
    oauthCallbackAttempt,
    currentUserId,
    oauthProjectIds,
    requestSignIn,
    isLoading,
    isAuthLoading,
    isAuthenticated,
    isLoadingProjects,
    effectiveActiveProjectId,
    failPendingOAuthConnection,
    handleOAuthCallbackComplete,
    restoreActiveOrganizationId,
    logger,
  ]);

  const handleSignInAbandoned = useCallback(
    (serverName: string, reason: "expired" | "back") => {
      clearAutoOAuthEscalationRef.current?.(serverName);
      const server = latestEffectiveServersRef.current[serverName];
      if (server?.connectionStatus !== "oauth-flow") return;
      // The hosted Back handler in use-app-state reports its own outcome.
      if (reason === "back" && HOSTED_MODE) return;
      dispatch({
        type: "CONNECT_FAILURE",
        failureStep: "sign_in",
        ...(reason === "expired" ? { signInReason: "expired" } : {}),
        name: serverName,
        error:
          reason === "back"
            ? OAUTH_AUTHORIZATION_CANCELLED_MESSAGE
            : "Sign-in wasn't finished in time. Connect again to restart it.",
        normalized: describeAsSlug(
          reason === "back"
            ? "auth/sign_in_cancelled"
            : "auth/sign_in_timed_out",
        ),
      });
    },
    [dispatch],
  );

  const connectServer = useCallback(
    async (
      inputFormData: ServerFormData,
      options: ConnectOptions | undefined,
      signIn: SignInClaim,
    ) => {
      let formData: ServerFormData = { ...inputFormData };
      // Retrying repeats the save with whatever the sign-in dialog added to it.
      signIn.update({
        restart: () =>
          void handleConnectRef.current?.(formData, {
            ...options,
            signIn: undefined,
            onConfigSaved: undefined,
          }),
      });
      const showConnectionError = (
        message: string,
        data?: Parameters<typeof toast.error>[1],
      ) => {
        if (!options?.suppressErrorToast) toast.error(message, data);
      };
      const showConnectionSuccess = (message: string) => {
        if (!options?.suppressSuccessToast) toast.success(message);
      };
      // Snapshot the client BEFORE the first await, not when the toast is
      // built. This connect resolves its protocol pin from whichever client is
      // previewed as it starts, then spends seconds inside
      // `syncServerToConvex` / `guardedTestConnection` — long enough for the
      // user to switch clients. Capturing at the end would name a client that
      // had nothing to do with the failure, and whose dropdown cannot fix it.
      const hostIdAtConnectStart = previewedHostIdRef.current;
      if (notifyIfClientConfigSyncPending()) {
        return;
      }
      if (notifyIfProjectNotProvisioned()) {
        return;
      }

      const validationError = validateForm(formData);
      if (validationError) {
        showConnectionError(validationError);
        return;
      }

      const mcpConfig = toMCPConfig(formData);
      checkWasConnectedRef.current.set(formData.name, false);
      dispatch({
        type: "CONNECT_REQUEST",
        name: formData.name,
        config: mcpConfig,
        select: true,
      });
      const token = nextOpToken(formData.name);
      const removalKey = `${effectiveActiveProjectIdRef.current}:${formData.name}`;
      removedAtOpTokenRef.current.delete(removalKey);
      let hostedServerId: string | undefined;
      let syncedConnectionTarget:
        { projectId: string; serverId: string } | undefined;
      const existingServerForSave = appState.servers[formData.name];
      const formOAuthProfile = buildOAuthProfileFromFormData(
        formData,
        existingServerForSave?.oauthFlowProfile,
      );
      const nextHasClientSecret =
        (formData.useOAuth || formData.useXaa) && !formData.clearClientSecret
          ? Boolean(
              formData.clientSecret ||
              formData.hasClientSecret ||
              existingServerForSave?.hasClientSecret,
            )
          : false;
      const clientSecretSyncOptions = buildSecretSyncOptions(formData);

      let serverEntryForSave: ServerWithName = {
        name: formData.name,
        config: mcpConfig,
        lastConnectionTime: new Date(),
        connectionStatus: "connecting",
        retryCount: 0,
        enabled: true,
        useOAuth: formData.useOAuth ?? false,
        oauthProtocolMode: formData.useOAuth
          ? (formData.oauthProtocolMode ?? "auto")
          : undefined,
        oauthFlowProfile: formOAuthProfile,
        hasClientSecret: nextHasClientSecret,
        hasEnv:
          formData.secretPatch?.env !== undefined
            ? Object.keys(formData.secretPatch.env).length > 0
            : existingServerForSave?.hasEnv,
        hasHeaders:
          formData.secretPatch?.headers !== undefined
            ? Object.keys(formData.secretPatch.headers).length > 0
            : existingServerForSave?.hasHeaders,
        hasBearerToken:
          formData.secretPatch?.headers !== undefined
            ? hasBearerAuthorizationHeader(formData.secretPatch.headers)
            : getServerBearerTokenState(existingServerForSave),
        xaaAuthzIssuer:
          formData.xaaAuthzIssuer ?? existingServerForSave?.xaaAuthzIssuer,
        xaaAllowPathScopedIssuer:
          formData.xaaAllowPathScopedIssuer ??
          existingServerForSave?.xaaAllowPathScopedIssuer,
        oauthAllowPathScopedIssuer:
          formData.oauthAllowPathScopedIssuer ??
          existingServerForSave?.oauthAllowPathScopedIssuer,
        useXaa: formData.useXaa ?? false,
        // Shared atomic identity-pair semantics (omitted pair preserves the
        // stored values, explicit "" pair clears) + authServerMode default.
        ...resolveXaaIdentitySaveFields({
          useXaa: formData.useXaa === true,
          formAuthServerMode: formData.authServerMode,
          formSubject: formData.xaaSubject,
          formEmail: formData.xaaEmail,
          existing: existingServerForSave,
        }),
        // Unified fields: preserve any saved value when a save that omits
        // them comes through, rather than erasing it.
        xaaIdentityAssertionFormat:
          formData.xaaIdentityAssertionFormat ??
          existingServerForSave?.xaaIdentityAssertionFormat,
        xaaClientAuth:
          formData.xaaClientAuth ?? existingServerForSave?.xaaClientAuth,
        registrationMode:
          formData.registrationMode ?? existingServerForSave?.registrationMode,
        authMethod: formData.authMethod ?? existingServerForSave?.authMethod,
      };
      // Both modes: await Convex sync so the returned serverId is available
      // for OAuth binding (hosted) and for the new {projectId, serverId}
      // request shape (local mode resolver path). Failure is non-fatal in
      // local mode — the legacy {serverConfig, serverId: name} body still
      // works as a fallback.
      let syncErr: unknown;
      let workspaceNameTaken = false;
      try {
        const synced = await syncServerToConvex(
          formData.name,
          serverEntryForSave,
          clientSecretSyncOptions,
          options?.hostedWriteTarget
            ? { ...options.hostedWriteTarget, exactServerId: true }
            : undefined,
        );
        if (isStaleOp(formData.name, token)) {
          if (
            synced.ok &&
            removedAtOpTokenRef.current.get(removalKey) === token
          ) {
            void convexDeleteServer({
              serverId: synced.serverId,
              projectId: synced.projectId,
            }).catch(
              (error: unknown) =>
                logger.error("Failed to remove a server deleted while saving", {
                  serverName: formData.name,
                  error: error instanceof Error ? error.message : String(error),
                }),
            );
          }
          return;
        }
        if (synced.ok) {
          hostedServerId = synced.serverId;
          syncedConnectionTarget = {
            projectId: synced.projectId,
            serverId: synced.serverId,
          };
          injectHostedServerMapping(
            formData.name,
            synced.serverId,
            synced.projectId,
          );
        } else {
          workspaceNameTaken = synced.reason === "workspace-name-taken";
        }
      } catch (err) {
        if (isStaleOp(formData.name, token)) return;
        syncErr = err;
        logger.warn("Sync to Convex failed (pre-connection)", {
          serverName: formData.name,
          err,
        });
      }
      if (HOSTED_MODE && isAuthenticated && (syncErr || !hostedServerId)) {
        // Hosted project connects require a Convex server row before any
        // runtime connection starts. Continuing after a cloud save failure
        // creates an unscoped runtime-only server that can appear under another
        // organization while remaining unauthenticated.
        // A taken workspace name is the user's to fix and survives every retry,
        // so it must not arrive as "Please try again".
        const errorMessage = workspaceNameTaken
          ? `A server named "${formData.name}" already exists in this workspace. Choose a different name.`
          : syncErr instanceof Error
            ? syncErr.message
            : "Could not save the hosted server before connecting. Please try again.";
        dispatch({
          type: "CONNECT_FAILURE",
          failureStep: "setup",
          name: formData.name,
          error: errorMessage,
          normalized: resolveConnectFailureNormalized(syncErr, errorMessage),
        });
        showConnectionError(errorMessage);
        return;
      }
      if (!isAuthenticated) {
        const project = appState.projects[appState.activeProjectId];
        if (project) {
          dispatch({
            type: "UPDATE_PROJECT_SERVER",
            projectId: appState.activeProjectId,
            name: formData.name,
            server: serverEntryForSave,
          });
        }
      }

      // Capture provenance before saving: saveOAuthConfigToLocalStorage updates
      // the server URL first, so reading it afterward would make a stale
      // resource indicator look like it belonged to the edited endpoint.
      const storedOAuthConfigBeforeSave = readStoredOAuthConfig(formData.name);
      if (!isAuthenticated || hostedServerId)
        options?.onConfigSaved?.();
      const storedServerUrlBeforeSave = HOSTED_MODE
        ? undefined
        : (localStorage.getItem(`mcp-serverUrl-${formData.name}`) ?? undefined);
      saveOAuthConfigToLocalStorage(formData);

      // Keyed by server id where one exists; name is the last-resort key for
      // servers that haven't synced an id yet. Declared outside the try so the
      // catch can clear a marker this attempt left pending.
      const escalationIdentity: AutoEscalationIdentity = {
        projectId: appState.activeProjectId,
        serverId: hostedServerId ?? null,
        serverName: formData.name,
      };
      try {
        if (formData.type === "http" && formData.useOAuth && formData.url) {
          // Reuse the canonical config from `toMCPConfig` (which carries the
          // 2026 `mcpProtocolVersion` stamp) rather than rebuilding a URL-only
          // config that drops the wire era — otherwise this first stored-cred
          // probe runs the 2025 initialize handshake against a sessionless
          // server and fails before OAuth can start.
          const serverConfig: MCPServerConfig = mcpConfig;
          logger.info("Connecting with synced OAuth credentials", {
            serverName: formData.name,
          });
          const storedCredentialResult = await guardedTestConnection(
            withProjectConnectionDefaults(serverConfig),
            formData.name,
            serverEntryForSave,
            syncedConnectionTarget,
          );
          if (isStaleOp(formData.name, token)) return;
          if (storedCredentialResult.success) {
            autoOAuthEscalation.markSucceeded(escalationIdentity);
            dispatch({
              type: "CONNECT_SUCCESS",
              name: formData.name,
              config: serverConfig,
              tokens: undefined,
              useOAuth: true,
              oauthFlowProfile: serverEntryForSave.oauthFlowProfile,
            });
            // An Auto server may have connected without credentials — don't
            // claim OAuth happened when it didn't.
            showConnectionSuccess(
              formData.authMethod === "auto"
                ? "Connected successfully!"
                : "Connected successfully with OAuth!",
            );
            storeInitInfo(formData.name, storedCredentialResult.initInfo).catch(
              (err) =>
                logger.warn("Failed to fetch init info", {
                  serverName: formData.name,
                  err,
                }),
            );
            return;
          }
          if (!connectFailureRequiresOAuth(storedCredentialResult)) {
            const errorMessage =
              storedCredentialResult.error || "OAuth connection failed";
            dispatch({
              type: "CONNECT_FAILURE",
              name: formData.name,
              error: errorMessage,
              normalized: (storedCredentialResult as { normalized?: unknown })
                .normalized as any,
            });
            showConnectionError(errorMessage);
            return;
          }
          // Auto escalation gate: the user picked Auto, not OAuth, so a 401
          // asks before redirecting. A still-pending marker means a confirmed
          // flow already ran and the server 401'd again — surface the config
          // problem (and clear, so a later manual attempt re-prompts) instead
          // of looping.
          if (formData.authMethod === "auto") {
            const failWithoutEscalation = (message: string) => {
              dispatch({
                type: "CONNECT_FAILURE",
                name: formData.name,
                error: message,
                normalized: (storedCredentialResult as { normalized?: unknown })
                  .normalized as any,
              });
            };
            if (
              !signIn.restarted &&
              autoOAuthEscalation.hasPendingAttempt(escalationIdentity)
            ) {
              autoOAuthEscalation.markFailed(escalationIdentity);
              const errorMessage = `Server "${formData.name}" still returns 401 after OAuth. Check the server's authorization configuration.`;
              failWithoutEscalation(errorMessage);
              showConnectionError(errorMessage);
              return;
            }
            const proceed =
              signIn.restarted ||
              (options?.requestOAuthAuthorization
                ? await options.requestOAuthAuthorization(formData.name)
                : await requestAutoOAuthAuthorization(formData.name, token));
            if (isStaleOp(formData.name, token)) return;
            if (!proceed) {
              failWithoutEscalation(
                `Server "${formData.name}" requires authorization. Reconnect to sign in with OAuth.`,
              );
              return;
            }
            if (typeof proceed === "object") {
              formData = { ...formData, ...proceed };
              const updatedEntry: ServerWithName = {
                ...serverEntryForSave,
                authMethod: formData.authMethod,
                oauthFlowProfile: buildOAuthProfileFromFormData(
                  formData,
                  serverEntryForSave.oauthFlowProfile,
                ),
                oauthProtocolMode: formData.oauthProtocolMode ?? "auto",
                registrationMode:
                  formData.registrationMode ??
                  serverEntryForSave.registrationMode,
                oauthAllowPathScopedIssuer:
                  formData.oauthAllowPathScopedIssuer ??
                  serverEntryForSave.oauthAllowPathScopedIssuer,
                hasClientSecret:
                  !formData.clearClientSecret &&
                  Boolean(
                    formData.clientSecret ||
                    formData.hasClientSecret ||
                    serverEntryForSave.hasClientSecret,
                  ),
              };
              try {
                const resynced = await syncServerToConvex(
                  formData.name,
                  updatedEntry,
                  buildSecretSyncOptions(formData),
                );
                if (isStaleOp(formData.name, token)) return;
                if (HOSTED_MODE && isAuthenticated && !resynced.ok) {
                  throw new Error(
                    "Could not save authorization settings before redirecting. Please try again.",
                  );
                }
                if (resynced.ok) {
                  hostedServerId = resynced.serverId;
                  syncedConnectionTarget = {
                    projectId: resynced.projectId,
                    serverId: resynced.serverId,
                  };
                  injectHostedServerMapping(
                    formData.name,
                    resynced.serverId,
                    resynced.projectId,
                  );
                }
                serverEntryForSave = updatedEntry;
                saveOAuthConfigToLocalStorage(formData);
                if (!isAuthenticated) {
                  dispatch({
                    type: "UPDATE_PROJECT_SERVER",
                    projectId: appState.activeProjectId,
                    name: formData.name,
                    server: updatedEntry,
                  });
                }
              } catch (error) {
                if (isStaleOp(formData.name, token)) return;
                const message =
                  error instanceof Error
                    ? error.message
                    : "Could not save authorization settings before redirecting. Please try again.";
                failWithoutEscalation(message);
                showConnectionError(message);
                return;
              }
            }
            autoOAuthEscalation.markPending(escalationIdentity);
          }
          logger.info("Synced OAuth credentials require a fresh OAuth flow", {
            serverName: formData.name,
            error: storedCredentialResult.error,
          });

          dispatch({
            type: "UPSERT_SERVER",
            name: formData.name,
            server: {
              ...serverEntryForSave,
              connectionStatus: "oauth-flow",
              enabled: true,
              useOAuth: true,
            } as ServerWithName,
          });

          const oauthInputs = await resolveOAuthInitiationInputs(formData);
          if (isStaleOp(formData.name, token) || !signIn.isCurrent()) return;
          const existingServer = appState.servers[formData.name];
          const existingOAuthProfile = existingServer?.oauthFlowProfile;
          const rawHostPin = activeMcpProfile?.mcpProtocolVersion;
          const hostPin =
            typeof rawHostPin === "string" && isKnownProtocolVersion(rawHostPin)
              ? rawHostPin
              : undefined;
          const effectiveWireProtocolVersion =
            resolveEffectiveWireProtocolVersion({
              serverConfig: mcpConfig,
              server: existingServer,
              serverOverride: formData.mcpProtocolVersionOverride,
              hostPin,
            });
          const protocolSelection = resolveOAuthProtocolSelection({
            mode:
              formData.oauthProtocolMode ?? existingServer?.oauthProtocolMode,
            legacyProtocolVersion: existingOAuthProfile?.protocolVersion,
            wireProtocolVersion: effectiveWireProtocolVersion,
            // This connect attempt was stopped by 401, so an older server
            // card's initializationInfo is not fresh evidence for this flow.
            negotiatedProtocolVersion: undefined,
          });
          const registrationMode =
            formData.registrationMode ??
            existingOAuthProfile?.registrationStrategy ??
            "auto";
          // The builder refuses a configured resource indicator that is not
          // this server's, BEFORE the redirect. Handle it here as the sibling
          // entry points do: without a local catch it falls to the outer
          // handler and is reported as "Network error: …", which is the one
          // label it definitely is not. The escalation marker has to be
          // cleared too — `markPending` already ran above, and leaving it set
          // makes the next 401 read as a completed-but-failed OAuth attempt
          // and refuse to offer authorization at all.
          let oauthOptions: BuiltOAuthRequest;
          try {
            oauthOptions = buildOAuthRequest(
              {
                serverName: formData.name,
                serverUrl: formData.url!,
                scopes: oauthInputs.scopes,
                // Previously omitted here while every other entry point sent it,
                // so a server with a configured resource indicator authorized
                // against a different audience on first connect than on
                // reconnect. Both candidates are gated on still belonging to
                // THIS url — editing a server's endpoint must not carry the old
                // endpoint's audience forward.
                resourceUrl: selectStoredResourceUrl(formData.url!, [
                  {
                    resourceUrl: existingOAuthProfile?.resourceUrl,
                    capturedForServerUrl: existingOAuthProfile?.serverUrl,
                  },
                  {
                    resourceUrl: storedOAuthConfigBeforeSave.resourceUrl,
                    capturedForServerUrl: storedServerUrlBeforeSave,
                  },
                ]),
                clientId: oauthInputs.clientId,
                clientSecret: oauthInputs.clientSecret,
                hasClientSecret: oauthInputs.hasClientSecret,
                registryServerId: oauthInputs.registryServerId,
                useRegistryOAuthProxy: oauthInputs.useRegistryOAuthProxy,
                customHeaders: mergeWithProjectHeaders(formData.headers),
                // Same per-server opt-in the OAuth Debugger honors: Connect runs
                // the same state machine, so without this a path-scoped
                // authorization server is rejected here even with the toggle on.
                allowPathScopedIssuer:
                  (formData.oauthAllowPathScopedIssuer ??
                    existingServer?.oauthAllowPathScopedIssuer) === true,
                protocolMode: protocolSelection.mode,
                registrationMode,
                protocolVersion: protocolSelection.protocolVersion,
                protocolResolutionSource: protocolSelection.source,
                registrationStrategy:
                  existingOAuthProfile?.registrationStrategy,
                onTraceUpdate: (oauthTrace: OAuthTrace) => {
                  updateServerOAuthTrace(formData.name, oauthTrace);
                },
              },
              { intent: "connect" },
            );
          } catch (error) {
            const errorMessage =
              error instanceof Error
                ? error.message
                : "Failed to build the OAuth request";
            autoOAuthEscalation.markFailed(escalationIdentity);
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "configuration",
              name: formData.name,
              error: errorMessage,
              normalized: resolveConnectFailureNormalized(error, errorMessage),
            });
            showConnectionError(errorMessage);
            return;
          }
          const prepared = prepareHostedProjectOAuthRedirect({
            serverId:
              syncedConnectionTarget?.projectId ===
              effectiveActiveProjectIdRef.current
                ? hostedServerId
                : undefined,
            serverName: formData.name,
            serverUrl: formData.url,
            suppressErrorToast: options?.suppressErrorToast,
            suppressSuccessToast: options?.suppressSuccessToast,
          });
          const requiresProjectBinding =
            (mayExchangeTokensOnBackend(oauthOptions) && isAuthenticated) ||
            (oauthOptions.hasClientSecret && !oauthOptions.clientSecret);
          if (!prepared && requiresProjectBinding) {
            throw new Error(OAUTH_PROJECT_BINDING_ERROR_MESSAGE);
          }
          const oauthResult = await initiateOAuth(oauthOptions, {
            ...signIn.control,
            shouldContinue: () =>
              signIn.isCurrent() && !isStaleOp(formData.name, token),
          });
          if (oauthResult.success) {
            if (oauthResult.serverConfig) {
              const oauthServerConfig = stripAuthorizationFromHttpConfig(
                oauthResult.serverConfig,
              );
              const connectionResult = await guardedTestConnection(
                withProjectConnectionDefaults(oauthServerConfig),
                formData.name,
                serverEntryForSave,
                syncedConnectionTarget,
              );
              if (isStaleOp(formData.name, token)) return;
              if (connectionResult.success) {
                autoOAuthEscalation.markSucceeded(escalationIdentity);
                dispatch({
                  type: "CONNECT_SUCCESS",
                  name: formData.name,
                  config: oauthServerConfig,
                  tokens: undefined,
                  useOAuth: true,
                  oauthTrace: oauthResult.oauthTrace,
                  oauthFlowProfile: serverEntryForSave.oauthFlowProfile,
                });
                showConnectionSuccess("Connected successfully with OAuth!");
                storeInitInfo(formData.name, connectionResult.initInfo).catch(
                  (err) =>
                    logger.warn("Failed to fetch init info", {
                      serverName: formData.name,
                      err,
                    }),
                );
              } else {
                // Terminal in this page-session: OAuth completed but the
                // connect failed. Clear the pending marker so a later manual
                // attempt re-prompts instead of being muted all session.
                autoOAuthEscalation.markFailed(escalationIdentity);
                const errorMessage =
                  connectionResult.error || "OAuth connection test failed";
                dispatch({
                  type: "CONNECT_FAILURE",
                  name: formData.name,
                  error: errorMessage,
                  normalized: resolveConnectFailureNormalized(
                    connectionResult,
                    errorMessage,
                  ),
                  oauthTrace: oauthResult.oauthTrace,
                });
                showConnectionError(
                  `OAuth succeeded but connection failed: ${connectionResult.error}`,
                );
              }
            } else {
              // Redirect pending — the marker stays PENDING; the page is about
              // to unload, and the marker does not outlive the redirect (see
              // auto-oauth-escalation.ts).
              showConnectionSuccess(
                "OAuth flow initiated. You will be redirected to authorize access.",
              );
            }
            return;
          }

          if (isStaleOp(formData.name, token)) return;
          // OAuth init failed before any redirect — nothing is pending.
          autoOAuthEscalation.markFailed(escalationIdentity);
          const oauthErrorMessage =
            oauthResult.error || "OAuth initialization failed";
          dispatch({
            type: "CONNECT_FAILURE",
            failureStep: "sign_in",
            signInReason: "start",
            name: formData.name,
            error: oauthErrorMessage,
            normalized: resolveConnectFailureNormalized(
              oauthResult,
              oauthErrorMessage,
            ),
            oauthTrace: oauthResult.oauthTrace,
          });
          showConnectionError(
            `OAuth initialization failed: ${oauthResult.error}`,
          );
          return;
        }

        // From the inbox: the address bar no longer carries the `code`.
        const hasPendingCallback =
          readOAuthCallbackParams()?.has("code") === true;
        if (!hasPendingCallback) {
          clearOAuthData(formData.name);
        }
        const effectiveConfig = withProjectConnectionDefaults(mcpConfig);
        const result = await guardedTestConnection(
          effectiveConfig,
          formData.name,
          serverEntryForSave,
          syncedConnectionTarget,
        );
        if (isStaleOp(formData.name, token)) return;
        if (result.success) {
          dispatch({
            type: "CONNECT_SUCCESS",
            name: formData.name,
            config: mcpConfig,
            useOAuth: formData.useOAuth ?? false,
            oauthFlowProfile: serverEntryForSave.oauthFlowProfile,
          });
          // Env now persists on the Convex server doc via syncServerToConvex;
          // no localStorage write needed. The resolver returns env in the
          // resolved config on subsequent connects.
          logger.info("Connection successful", { serverName: formData.name });
          showConnectionSuccess("Connected successfully!");
          storeInitInfo(formData.name, result.initInfo).catch((err) =>
            logger.warn("Failed to fetch init info", {
              serverName: formData.name,
              err,
            }),
          );
        } else {
          dispatch({
            type: "CONNECT_FAILURE",
            name: formData.name,
            error: result.error || "Connection test failed",
            // Thread the backend-attached rich block through. Without this
            // the reducer's auto-derive would re-classify from just the
            // message string and lose the slug the backend already pinned
            // (e.g. `transport/econnrefused` from a Node errno match).
            ...(result.normalized ? { normalized: result.normalized } : {}),
          });
          logger.error("Connection failed", {
            serverName: formData.name,
            error: result.error,
          });
          showConnectionError(
            `Failed to connect to ${formData.name}${
              result.error ? `: ${result.error}` : ""
            }`,
            // A pinned protocol version the server doesn't offer is the one
            // connect failure with an exact fix, and the toast is where the
            // user is actually looking when a connect fails — the server
            // card's error area carries the same action, but nobody hunts for
            // it while a toast is on screen telling them what went wrong.
            isProtocolVersionPinFailure(result.normalized, result.error)
              ? {
                  action: {
                    label: "Change protocol version",
                    // `hostIdAtConnectStart`, bound before the first await: the
                    // pin that failed was resolved from the client active
                    // THEN, and both the connect itself and the toast that
                    // follows easily outlive a client switch.
                    onClick: () => {
                      track("change_protocol_version_clicked", {
                        location: "connect_failure_toast",
                        has_host_id: Boolean(hostIdAtConnectStart),
                      });
                      navigateApp(
                        buildHostFocusTabPath(hostIdAtConnectStart, "protocol"),
                      );
                    },
                  },
                }
              : // For XAA servers, offer a shortcut to the XAA Debugger so the
                // dev can step through the handshake and pinpoint the failing
                // claim (subject not provisioned, audience/issuer mismatch).
                formData.useXaa
                ? {
                    action: {
                      label: "Open XAA Debugger",
                      onClick: () => {
                        dispatch({
                          type: "SELECT_SERVER",
                          name: formData.name,
                        });
                        navigateApp(routePaths.xaaFlow);
                      },
                    },
                  }
                : undefined,
          );
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";
        if (isStaleOp(formData.name, token)) return;
        // A throw after `markPending` (registry OAuth config lookup, OAuth
        // init) is terminal too; a pending marker would turn the next 401
        // into a false "still returns 401 after OAuth".
        autoOAuthEscalation.markFailed(escalationIdentity);
        dispatch({
          type: "CONNECT_FAILURE",
          name: formData.name,
          error: errorMessage,
          normalized: resolveConnectFailureNormalized(error, errorMessage),
        });
        logger.error("Connection failed", {
          serverName: formData.name,
          error: errorMessage,
        });
        showConnectionError(
          errorMessage === PROJECT_NOT_PROVISIONED_ERROR_MESSAGE
            ? errorMessage
            : `Network error: ${errorMessage}`,
        );
      }
    },
    [
      dispatch,
      isAuthenticated,
      appState.servers,
      appState.projects,
      appState.activeProjectId,
      notifyIfClientConfigSyncPending,
      notifyIfProjectNotProvisioned,
      prepareHostedProjectOAuthRedirect,
      resolveOAuthInitiationInputs,
      syncServerToConvex,
      convexDeleteServer,
      logger,
      storeInitInfo,
      guardedTestConnection,
      updateServerOAuthTrace,
      withProjectConnectionDefaults,
      isStaleOp,
      nextOpToken,
      requestAutoOAuthAuthorization,
    ],
  );

  const handleConnect = useCallback(
    async (formData: ServerFormData, options?: ConnectOptions) => {
      if (options?.signIn)
        return connectServer(formData, options, options.signIn);
      return withSignIn(
        {
          ...signInServer(formData.name),
          serverId: options?.hostedWriteTarget?.serverId,
          replacesConnect: true,
          restart: () => {},
          onAbandoned: (reason) => handleSignInAbandoned(formData.name, reason),
        },
        () => {
          if (!options?.suppressErrorToast)
            notifySignInPending(signInServer(formData.name));
        },
        (signIn) => connectServer(formData, options, signIn),
      );
    },
    [connectServer, handleSignInAbandoned, signInServer],
  );
  const handleConnectRef = useRef<typeof handleConnect | null>(null);
  handleConnectRef.current = handleConnect;

  const saveServerConfigWithoutConnecting = useCallback(
    async (
      formData: ServerFormData,
      options?: {
        oauthProfile?: OAuthTestProfile;
        suppressToast?: boolean;
        // The name the server was saved under before this edit. Callers editing
        // an existing server must pass it: every lookup here keys off the name,
        // so without it a rename reads as a brand-new server and forks a second
        // row. Mirrors handleUpdate's originalServerName argument.
        originalServerName?: string;
        // Exact hosted row for an existing, same-name edit. The sync path must
        // update this id or fail; it must never reinterpret the edit as a
        // create when the project-server subscription is stale.
        hostedWriteTarget?: HostedServerWriteTarget;
      },
    ) => {
      if (!options?.hostedWriteTarget && !isProjectStillOpen()) return false;
      const validationError = validateForm(formData);
      if (validationError) {
        toast.error(validationError);
        return false;
      }

      const serverName = formData.name.trim();
      if (!serverName) {
        toast.error("Server name is required");
        return false;
      }

      const originalServerName = options?.originalServerName?.trim();
      const isRename = Boolean(
        originalServerName && originalServerName !== serverName,
      );
      const activeProjectServers =
        effectiveProjects[effectiveActiveProjectId]?.servers ?? {};
      if (isRename && activeProjectServers[serverName]) {
        toast.error(
          `A server named "${serverName}" already exists. Choose a different name.`,
        );
        return false;
      }
      // A rename updates the same row by id even when the caller passed no
      // target (the OAuth debugger's modal); XAA's edit passes its own.
      const hostedWriteTarget =
        options?.hostedWriteTarget ??
        (isRename && originalServerName
          ? resolveProjectServerWriteTarget(originalServerName)
          : undefined);

      const existingServer = appState.servers[originalServerName ?? serverName];
      const mcpConfig = toMCPConfig(formData);
      const nextOAuthProfile =
        formData.useOAuth || formData.useXaa
          ? (options?.oauthProfile ??
            buildOAuthProfileFromFormData(
              formData,
              existingServer?.oauthFlowProfile,
            ) ??
            existingServer?.oauthFlowProfile)
          : undefined;
      const nextHasClientSecret =
        (formData.useOAuth || formData.useXaa) && !formData.clearClientSecret
          ? Boolean(
              formData.clientSecret ||
              formData.hasClientSecret ||
              existingServer?.hasClientSecret,
            )
          : false;

      const serverEntry: ServerWithName = {
        ...(existingServer ?? {}),
        name: serverName,
        config: mcpConfig,
        lastConnectionTime: existingServer?.lastConnectionTime ?? new Date(),
        connectionStatus: "disconnected",
        retryCount: existingServer?.retryCount ?? 0,
        enabled: existingServer?.enabled ?? false,
        oauthFlowProfile: nextOAuthProfile,
        useOAuth: formData.useOAuth ?? false,
        oauthProtocolMode: formData.useOAuth
          ? (formData.oauthProtocolMode ?? existingServer?.oauthProtocolMode)
          : undefined,
        hasClientSecret: nextHasClientSecret,
        hasEnv:
          formData.secretPatch?.env !== undefined
            ? Object.keys(formData.secretPatch.env).length > 0
            : existingServer?.hasEnv,
        hasHeaders:
          formData.secretPatch?.headers !== undefined
            ? Object.keys(formData.secretPatch.headers).length > 0
            : existingServer?.hasHeaders,
        hasBearerToken:
          formData.secretPatch?.headers !== undefined
            ? hasBearerAuthorizationHeader(formData.secretPatch.headers)
            : getServerBearerTokenState(existingServer),
        xaaAuthzIssuer:
          formData.xaaAuthzIssuer ?? existingServer?.xaaAuthzIssuer,
        xaaAllowPathScopedIssuer:
          formData.xaaAllowPathScopedIssuer ??
          existingServer?.xaaAllowPathScopedIssuer,
        oauthAllowPathScopedIssuer:
          formData.oauthAllowPathScopedIssuer ??
          existingServer?.oauthAllowPathScopedIssuer,
        useXaa: formData.useXaa ?? false,
        // Shared atomic identity-pair semantics (omitted pair preserves the
        // stored values, explicit "" pair clears) + authServerMode default.
        ...resolveXaaIdentitySaveFields({
          useXaa: formData.useXaa === true,
          formAuthServerMode: formData.authServerMode,
          formSubject: formData.xaaSubject,
          formEmail: formData.xaaEmail,
          existing: existingServer,
        }),
        // Unified fields: preserve any saved value when a save that omits
        // them comes through, rather than erasing it.
        xaaIdentityAssertionFormat:
          formData.xaaIdentityAssertionFormat ??
          existingServer?.xaaIdentityAssertionFormat,
        xaaClientAuth: formData.xaaClientAuth ?? existingServer?.xaaClientAuth,
        registrationMode:
          formData.registrationMode ?? existingServer?.registrationMode,
        authMethod: formData.authMethod ?? existingServer?.authMethod,
      } as ServerWithName;

      // From the inbox: the address bar no longer carries the `code`.
      const hasPendingOAuthCallback =
        readOAuthCallbackParams()?.has("code") === true;
      const hostedProjectId =
        hostedWriteTarget?.projectId ?? effectiveActiveProjectId;
      const activeHostedProjectId =
        effectiveActiveProjectId && effectiveActiveProjectId !== "none"
          ? (effectiveProjects[effectiveActiveProjectId]?.sharedProjectId ??
            effectiveActiveProjectId)
          : null;
      // A pinned hosted write can outlive an OAuth redirect that changes the
      // ambient project. Convex still updates the pinned row, but this client
      // state only represents the ambient project, so never inject the saved
      // config into a different project's server map.
      const shouldUpdateActiveProjectState =
        !hostedWriteTarget ||
        hostedWriteTarget.projectId === activeHostedProjectId;
      if (
        shouldUpdateActiveProjectState &&
        isProjectStillOpen() &&
        !formData.useOAuth &&
        !hasPendingOAuthCallback
      ) {
        clearOAuthData(serverName);
      }
      if (
        isAuthenticated &&
        hostedProjectId &&
        hostedProjectId !== "none"
      ) {
        try {
          const synced = await syncServerToConvex(
            serverName,
            serverEntry,
            {
              ...(formData.clientSecret
                ? { clientSecret: formData.clientSecret }
                : {}),
              ...(formData.clearClientSecret
                ? { clearClientSecret: true }
                : {}),
              // One-shot XAA-config reset (modal moved the server off XAA).
              ...(formData.clearXaaConfig ? { clearXaaConfig: true } : {}),
              ...(formData.secretPatch?.env !== undefined
                ? { env: formData.secretPatch.env }
                : {}),
              ...(formData.secretPatch?.headers !== undefined
                ? { headers: formData.secretPatch.headers }
                : {}),
            },
            hostedWriteTarget
              ? {
                  ...hostedWriteTarget,
                  exactServerId: true,
                }
              : undefined,
          );
          if (!synced.ok) {
            // A name the workspace has already given to another project's
            // server is the user's to fix, and no retry will clear it. Say so
            // instead of "try again", and leave it out of the error channel —
            // the sync path already warned with the project that holds it.
            if (synced.reason === "workspace-name-taken") {
              toast.error(
                `A server named "${serverName}" already exists in this workspace. Choose a different name.`,
              );
              return false;
            }
            logger.error("Failed to sync server to Convex", {
              error: "Server sync returned no server id",
            });
            toast.error("Could not save the server. Please try again.");
            return false;
          }
        } catch (error) {
          logger.error("Failed to sync server to Convex", {
            error: error instanceof Error ? error.message : "Unknown error",
          });
          toast.error(
            error instanceof Error
              ? error.message
              : "Could not save the server. Please try again.",
          );
          return false;
        }
      } else {
        persistServerToLocalProject(serverName, serverEntry, {
          originalServerName: isRename ? originalServerName : undefined,
        });
      }

      if (shouldUpdateActiveProjectState && isProjectStillOpen()) {
        // Drop the old local row only once the new one is stored. An exact-ID
        // hosted rename already renamed the same Convex row, so its cleanup
        // must only remove local state. If no project row was resolved, a
        // cloud delete by name could remove a sibling project's row.
        if (isRename && originalServerName) {
          await handleRemoveServerRef.current?.(originalServerName, {
            removeFromCloud: false,
          });
        }

        dispatch({
          type: "UPSERT_SERVER",
          name: serverName,
          server: serverEntry,
        });

        if (isProjectStillOpen()) saveOAuthConfigToLocalStorage(formData);
      }

      logger.info("Saved server configuration without connecting", {
        serverName,
      });
      if (!options?.suppressToast) {
        toast.success(`Saved configuration for ${serverName}`);
      }
      return true;
    },
    [
      appState.activeProjectId,
      appState.servers,
      appState.projects,
      logger,
      dispatch,
      isAuthenticated,
      effectiveActiveProjectId,
      effectiveProjects,
      syncServerToConvex,
      persistServerToLocalProject,
      isProjectStillOpen,
      resolveProjectServerWriteTarget,
    ],
  );

  const applyTokensFromOAuthFlow = useCallback(
    async (
      serverName: string,
      tokens: {
        accessToken: string;
        refreshToken?: string;
        tokenType?: string;
        expiresIn?: number;
        clientId?: string;
        clientSecret?: string;
        authorizationServerUrl?: string;
      },
      serverUrl: string,
    ): Promise<{ success: boolean; error?: string }> => {
      const tokenData = {
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        token_type: tokens.tokenType || "Bearer",
        expires_in: tokens.expiresIn,
      };
      if (!HOSTED_MODE && tokens.clientId) {
        localStorage.setItem(
          `mcp-client-${serverName}`,
          JSON.stringify({
            client_id: tokens.clientId,
          }),
        );
      }

      if (!HOSTED_MODE) {
        localStorage.setItem(`mcp-serverUrl-${serverName}`, serverUrl);
      }

      const resolved = tryResolveProjectServer(serverName);
      const normalizedTokens = normalizeImportHostedOAuthTokens(tokenData);
      if (!resolved) {
        localStorage.removeItem(`mcp-tokens-${serverName}`);
        return {
          success: false,
          error: "OAuth server is not synced; cannot store tokens securely",
        };
      }
      if (!normalizedTokens) {
        localStorage.removeItem(`mcp-tokens-${serverName}`);
        return {
          success: false,
          error:
            "OAuth token response missing access_token; cannot import tokens to Convex",
        };
      }
      if (!tokens.clientId) {
        localStorage.removeItem(`mcp-tokens-${serverName}`);
        return {
          success: false,
          error:
            "OAuth client information missing client_id; cannot import tokens to Convex",
        };
      }
      const storedOAuthConfig = readStoredOAuthConfig(serverName);
      const isRegistry =
        !!storedOAuthConfig.registryServerId &&
        storedOAuthConfig.useRegistryOAuthProxy === true;
      const existingServer = appStateServersRef.current[serverName];
      let authChange: {
        expectedUpdatedAt: number;
        previous: {
          authMethod: string | null;
          useOAuth: boolean | null;
          useXaa: boolean | null;
        };
      } | null = null;
      try {
        // Resolve the saved target by project and id, never by a runtime name.
        const rows = (await convex.query("servers:getProjectServers" as any, {
          projectId: resolved.projectId,
        })) as RemoteServer[];
        const target = rows?.find(
          (row) =>
            row._id === resolved.serverId &&
            remoteServerBelongsToProject(row, resolved.projectId),
        );
        if (!target)
          throw new Error("OAuth server is no longer in this project");
        if (
          target.useOAuth !== true ||
          (target.authMethod !== undefined &&
            target.authMethod !== "oauth" &&
            target.authMethod !== "auto") ||
          (target.authMethod === "auto" && target.useXaa)
        ) {
          authChange = await convexUpdateServer({
            serverId: resolved.serverId,
            projectId: resolved.projectId,
            authMethod: "oauth",
            useOAuth: true,
            useXaa: false,
            oauthImportTransition: { kind: "prepare" },
          });
          if (!authChange)
            throw new Error("Could not prepare OAuth token import");
        }
        await importHostedOAuthTokens({
          projectId: resolved.projectId,
          serverId: resolved.serverId,
          serverUrl,
          ...(storedOAuthConfig.resourceUrl
            ? { oauthResourceUrl: storedOAuthConfig.resourceUrl }
            : {}),
          // Forward the AS URL discovered by the debugger flow so the hosted
          // backend can refresh without re-discovering against a resource it
          // can't reach itself (e.g. localhost). Mirrors the live OAuth path in
          // MCPOAuthProvider.saveTokens.
          ...(tokens.authorizationServerUrl
            ? { authorizationServerUrl: tokens.authorizationServerUrl }
            : {}),
          kind: isRegistry ? "registry" : "generic",
          ...(isRegistry
            ? {
                registryServerId: storedOAuthConfig.registryServerId,
                useRegistryOAuthProxy: true,
              }
            : {}),
          clientInformation: {
            clientId: tokens.clientId,
            ...(tokens.clientSecret
              ? { clientSecret: tokens.clientSecret }
              : {}),
          },
          tokens: normalizedTokens,
        });
      } catch (error) {
        let message =
          error instanceof Error
            ? error.message
            : "Could not store OAuth tokens";
        if (authChange) {
          try {
            await convexUpdateServer({
              serverId: resolved.serverId,
              projectId: resolved.projectId,
              oauthImportTransition: { kind: "rollback", ...authChange },
            });
          } catch {
            message +=
              ". Could not restore the previous auth settings. Check the server configuration.";
          }
        }
        return { success: false, error: message };
      }
      localStorage.removeItem(`mcp-tokens-${serverName}`);

      // Stamp the wire era on the config PERSISTED by CONNECT_SUCCESS.
      // `buildResolverConnectionDefaults` covers the immediate reconnect's wire
      // negotiation, but the persisted config is what hosted chat/eval/backend
      // read later (they don't consult the OAuth profile), so it must carry the
      // pin itself. An explicit stored pin wins; otherwise a just-completed
      // 2026 OAuth flow is authoritative evidence of the sessionless era (this
      // is a flow completion, not a form save, so there is no downgrade
      // ambiguity — the profile reflects the flow that just ran).
      const existingConfig = existingServer?.config;
      const existingWireVersion =
        existingConfig && "mcpProtocolVersion" in existingConfig
          ? existingConfig.mcpProtocolVersion
          : undefined;
      const oauthFlowWireVersion =
        existingServer?.oauthFlowProfile?.protocolVersion === "2026-07-28"
          ? ("2026-07-28" as const)
          : undefined;
      const wireVersion = existingWireVersion ?? oauthFlowWireVersion;

      const serverConfig = {
        url: serverUrl,
        ...(wireVersion ? { mcpProtocolVersion: wireVersion } : {}),
      } satisfies HttpServerConfig;

      dispatch({
        type: "CONNECT_REQUEST",
        name: serverName,
        config: serverConfig,
        select: true,
      });

      const token = nextOpToken(serverName);

      try {
        const result = await guardedReconnectServer(
          serverName,
          withProjectConnectionDefaults(serverConfig),
        );
        if (isStaleOp(serverName, token)) {
          return { success: false, error: "Operation cancelled" };
        }
        if (result.success) {
          dispatch({
            type: "CONNECT_SUCCESS",
            name: serverName,
            config: serverConfig,
            tokens: undefined,
            useOAuth: true,
          });
          await storeInitInfo(serverName, result.initInfo);
          return { success: true };
        }
        // OAuth reconnect failure: preserve the backend-attached
        // normalized block for the same reason as the other dispatch
        // sites — the reducer's auto-derive only sees the message
        // string and produces a less specific slug than the backend
        // already pinned (e.g. via Node errno match).
        const oauthReconnectNormalized = (result as { normalized?: unknown })
          .normalized;
        dispatch({
          type: "CONNECT_FAILURE",
          name: serverName,
          error: result.error || "Connection failed",
          ...(oauthReconnectNormalized &&
          typeof oauthReconnectNormalized === "object"
            ? { normalized: oauthReconnectNormalized as NormalizedError }
            : {}),
        });
        return { success: false, error: result.error };
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";
        if (isStaleOp(serverName, token)) {
          return { success: false, error: "Operation cancelled" };
        }
        dispatch({
          type: "CONNECT_FAILURE",
          name: serverName,
          error: errorMessage,
          normalized: resolveConnectFailureNormalized(error, errorMessage),
        });
        return { success: false, error: errorMessage };
      }
    },
    [
      dispatch,
      storeInitInfo,
      guardedReconnectServer,
      withProjectConnectionDefaults,
      convexUpdateServer,
      convex,
      isStaleOp,
      nextOpToken,
    ],
  );

  // The hosted backend refreshes imported OAuth tokens from its cloud
  // environment, so an authorization server on the user's machine (or LAN)
  // is unreachable at refresh time even though the browser could reach it
  // during the debugger flow. Warn up front instead of letting the first
  // refresh fail with a discovery error.
  const warnIfHostedCannotRefresh = useCallback(
    (authorizationServerUrl?: string) => {
      if (!HOSTED_MODE || !authorizationServerUrl) return;
      if (!isPrivateNetworkUrl(authorizationServerUrl)) return;
      toast.warning(
        "This server’s sign-in service is on a private network. MCPJam’s hosted web app can’t renew this connection automatically. Sign in again when the connection expires, or run npx @mcpjam/inspector@latest on your computer or use the MCPJam desktop app.",
      );
    },
    [],
  );

  const handleConnectWithTokensFromOAuthFlow = useCallback(
    async (
      serverName: string,
      tokens: {
        accessToken: string;
        refreshToken?: string;
        tokenType?: string;
        expiresIn?: number;
        clientId?: string;
        clientSecret?: string;
        authorizationServerUrl?: string;
      },
      serverUrl: string,
    ) => {
      if (notifyIfClientConfigSyncPending()) {
        return;
      }
      if (notifyIfProjectNotProvisioned()) {
        return;
      }

      const result = await applyTokensFromOAuthFlow(
        serverName,
        tokens,
        serverUrl,
      );
      if (result.success) {
        toast.success(`Connected to ${serverName}!`);
        warnIfHostedCannotRefresh(tokens.authorizationServerUrl);
      } else {
        toast.error(`Connection failed: ${result.error}`);
      }
    },
    [
      applyTokensFromOAuthFlow,
      notifyIfClientConfigSyncPending,
      notifyIfProjectNotProvisioned,
      warnIfHostedCannotRefresh,
    ],
  );

  const handleRefreshTokensFromOAuthFlow = useCallback(
    async (
      serverName: string,
      tokens: {
        accessToken: string;
        refreshToken?: string;
        tokenType?: string;
        expiresIn?: number;
        clientId?: string;
        clientSecret?: string;
        authorizationServerUrl?: string;
      },
      serverUrl: string,
    ) => {
      if (notifyIfClientConfigSyncPending()) {
        return;
      }
      if (notifyIfProjectNotProvisioned()) {
        return;
      }

      const result = await applyTokensFromOAuthFlow(
        serverName,
        tokens,
        serverUrl,
      );
      if (result.success) {
        toast.success(`Tokens refreshed for ${serverName}!`);
        warnIfHostedCannotRefresh(tokens.authorizationServerUrl);
      } else {
        toast.error(`Token refresh failed: ${result.error}`);
      }
    },
    [
      applyTokensFromOAuthFlow,
      notifyIfClientConfigSyncPending,
      notifyIfProjectNotProvisioned,
      warnIfHostedCannotRefresh,
    ],
  );

  const cliConfigProcessedRef = useRef<boolean>(false);
  const cliConfigFetchStartedRef = useRef<boolean>(false);
  const cliConfigSignInRequestedRef = useRef<boolean>(false);
  const pendingCliConfigRef = useRef<any | null>(null);

  useEffect(() => {
    if (HOSTED_MODE) {
      return;
    }
    if (cliConfigProcessedRef.current) {
      return;
    }
    if (isLoading || isAuthLoading) {
      return;
    }

    // From the inbox: the address bar no longer carries the `code`.
    const oauthCallbackInProgress =
      readOAuthCallbackParams()?.has("code") === true;

    const applyCliUiConfig = (cliConfig: any) => {
      if (
        cliConfig.initialTab &&
        (!window.location.pathname || window.location.pathname === "/")
      ) {
        const tab = cliConfig.initialTab.replace(/^[#/]+/, "");
        if (tab) {
          navigateApp(`/${tab}`, { replace: true });
        }
      }

      if (
        cliConfig.cspMode === "permissive" ||
        cliConfig.cspMode === "widget-declared"
      ) {
        const store = useUIPlaygroundStore.getState();
        store.setCspMode(cliConfig.cspMode);
        store.setMcpAppsCspMode(cliConfig.cspMode);
      }
    };

    const hasServerPayload = (cliConfig: any): boolean =>
      Boolean(
        (Array.isArray(cliConfig.servers) && cliConfig.servers.length > 0) ||
        cliConfig.command,
      );

    const formDataFromCliServer = (
      server: any,
      fallbackName = "CLI Server",
    ): ServerFormData => ({
      name: server.name || fallbackName,
      type: (server.type === "sse" ? "http" : server.type || "stdio") as
        "stdio" | "http",
      command: server.command,
      args: server.args || [],
      url: server.url,
      env: server.env || {},
      headers: server.headers,
      secretPatch: {
        ...(server.env !== undefined ? { env: server.env || {} } : {}),
        ...(server.headers !== undefined
          ? { headers: server.headers || {} }
          : {}),
      },
      useOAuth: server.useOAuth ?? false,
    });

    const requestCliSignIn = () => {
      if (cliConfigSignInRequestedRef.current) {
        return;
      }
      cliConfigSignInRequestedRef.current = true;
      writeCliSignInReturnPath(
        `${window.location.pathname || routePaths.root}${
          window.location.search || ""
        }`,
      );
      void requestSignIn?.();
    };

    const processCliConfig = async (cliConfig: any) => {
      applyCliUiConfig(cliConfig);

      if (!hasServerPayload(cliConfig)) {
        cliConfigProcessedRef.current = true;
        return;
      }

      if (!hasSignedInUser) {
        if (oauthCallbackInProgress) {
          logger.info("Skipping CLI sign-in redirect during OAuth callback");
          return;
        }
        requestCliSignIn();
        return;
      }

      const hasActiveConvexProject = Boolean(
        activeProject?.sharedProjectId &&
        effectiveActiveProjectId &&
        effectiveActiveProjectId !== "none",
      );
      if (isLoadingProjects || !hasActiveConvexProject) {
        return;
      }

      cliConfigProcessedRef.current = true;

      if (Array.isArray(cliConfig.servers) && cliConfig.servers.length > 0) {
        const autoConnectServer = cliConfig.autoConnectServer;

        logger.info("Processing CLI-provided MCP servers (from config file)", {
          serverCount: cliConfig.servers.length,
          autoConnectServer: autoConnectServer || "all",
          cliConfig,
        });

        for (const server of cliConfig.servers) {
          const serverName = server.name || "CLI Server";
          const formData = formDataFromCliServer(server, serverName);

          if (oauthCallbackInProgress && server.useOAuth) {
            logger.info("Skipping auto-connect for OAuth server", {
              serverName,
              reason: "OAuth callback in progress",
            });
            await saveServerConfigWithoutConnecting(formData, {
              suppressToast: true,
            });
          } else if (!autoConnectServer || server.name === autoConnectServer) {
            logger.info("Auto-connecting to server", {
              serverName,
            });
            await handleConnect(formData);
          } else {
            logger.info("Saving CLI server without auto-connect", {
              serverName,
              reason: "filtered out",
            });
            await saveServerConfigWithoutConnecting(formData, {
              suppressToast: true,
            });
          }
        }
        return;
      }

      if (cliConfig.command) {
        logger.info("Auto-connecting to CLI-provided MCP server", {
          cliConfig,
        });
        const formData = formDataFromCliServer(
          {
            ...cliConfig,
            type: "stdio",
          },
          cliConfig.name || "CLI Server",
        );
        await handleConnect(formData);
      }
    };

    const pendingCliConfig = pendingCliConfigRef.current;
    if (pendingCliConfig) {
      void processCliConfig(pendingCliConfig);
      return;
    }

    if (cliConfigFetchStartedRef.current) {
      return;
    }

    cliConfigFetchStartedRef.current = true;
    authFetch("/api/mcp-cli-config")
      .then((response) => response.json())
      .then((data) => {
        const cliConfig = data.config ?? null;
        pendingCliConfigRef.current = cliConfig;
        if (!cliConfig) {
          cliConfigProcessedRef.current = true;
          return;
        }
        void processCliConfig(cliConfig);
      })
      .catch((error) => {
        logger.debug("Could not fetch CLI config from API", { error });
        cliConfigProcessedRef.current = true;
      });
  }, [
    isLoading,
    isAuthLoading,
    isLoadingProjects,
    hasSignedInUser,
    effectiveActiveProjectId,
    activeProject?.sharedProjectId,
    requestSignIn,
    handleConnect,
    saveServerConfigWithoutConnecting,
    logger,
  ]);

  const getValidAccessToken = useCallback(
    async (serverName: string): Promise<string | null> => {
      const server = appState.servers[serverName];
      if (!server?.oauthTokens) return null;
      return server.oauthTokens.access_token || null;
    },
    [appState.servers],
  );

  // Markers are written under this hook's identity, so App-side cleanup must
  // go through here instead of rebuilding the key from its own ids.
  const clearAutoOAuthEscalation = useCallback(
    (serverName: string) => {
      const resolved = tryResolveProjectServer(serverName);
      autoOAuthEscalation.markFailed({
        // Auto escalation is created in the active project scope. Use that
        // same identity for cleanup even when a stale resolver entry points at
        // a different project.
        projectId: appState.activeProjectId,
        serverId: resolved?.serverId ?? null,
        serverName,
      });
      // A connect may have marked Auto before its hosted id was available.
      // Clear that name-keyed fallback as well so Cancel never suppresses the
      // next deliberate authorization attempt.
      autoOAuthEscalation.markFailed({
        projectId: appState.activeProjectId,
        serverId: null,
        serverName,
      });
    },
    [appState.activeProjectId],
  );

  const clearAutoOAuthEscalationRef = useRef<
    typeof clearAutoOAuthEscalation | null
  >(null);
  clearAutoOAuthEscalationRef.current = clearAutoOAuthEscalation;

  const handleDisconnect = useCallback(
    async (
      serverName: string,
      options?: {
        notifyOtherTabs?: boolean;
        signIn?: SignInClaim;
        /** The user already left the project, so a failure has no server to show on. */
        projectClosed?: boolean;
      },
    ) => {
      cancelSignIn(signInServer(serverName), { keep: options?.signIn });
      checkWasConnectedRef.current.delete(serverName);
      const queuedScope = tryResolveProjectServer(serverName);
      if (queuedScope)
        serverCheckQueue.cancelServer(queuedScope.projectId, serverName);
      const token = nextOpToken(serverName);
      const showFailure = (error: string | undefined) => {
        if (options?.projectClosed || isStaleOp(serverName, token)) return;
        dispatch({ type: "DISCONNECT", name: serverName, error });
      };
      if (options?.notifyOtherTabs) publishDisconnect(serverName);
      // The op token bump makes an in-flight Auto connect return without
      // clearing its marker; clear it here so the next connect re-prompts.
      clearAutoOAuthEscalation(serverName);
      logger.info("Disconnecting from server", { serverName });
      dispatch({ type: "DISCONNECT", name: serverName });
      try {
        const result = await deleteServer(serverName);
        if (!result.success) showFailure(result.error);
      } catch (error) {
        showFailure(error instanceof Error ? error.message : "Unknown error");
      }
    },
    [
      clearAutoOAuthEscalation,
      dispatch,
      isStaleOp,
      logger,
      nextOpToken,
      publishDisconnect,
      signInServer,
    ],
  );

  // Runtime-only counterpart to `handleDisconnect`. Just flips the in-memory
  // connection state to "disconnected" without going through `deleteServer`,
  // which in local mode would also remove the server's persisted config.
  // Used by host-switch auto-disconnect, where we want to drop the runtime
  // connection but keep the server entry intact so the user can re-connect
  // (or another host can require it) without re-adding the server.
  const handleRuntimeDisconnect = useCallback(
    (serverName: string) => {
      // Invalidate any connect/reconnect that is still awaiting I/O. Without
      // this, a late completion can overwrite this disconnect with success or
      // failure and reopen a canceled onboarding attempt.
      const queuedScope = tryResolveProjectServer(serverName);
      if (queuedScope)
        serverCheckQueue.cancelServer(queuedScope.projectId, serverName);
      nextOpToken(serverName);
      clearAutoOAuthEscalation(serverName);
      cancelSignIn(signInServer(serverName));
      // Adding an account does not depend on the connection, so it goes on.
      if (!getPendingSignIn(signInServer(serverName))) {
        clearPendingOAuthAttempt(serverName);
        if (readHostedOAuthPendingMarker()?.serverName === serverName) {
          clearHostedOAuthPendingState();
        }
      }
      dispatch({ type: "DISCONNECT", name: serverName });
    },
    [clearAutoOAuthEscalation, dispatch, nextOpToken, signInServer],
  );

  const cleanupServerLocalArtifacts = useCallback((serverName: string) => {
    // Slice 5: env removal handled by Convex deleteServer; only OAuth local
    // scratchpad remains and is cleaned up here. Once Slice 2's OAuth purge
    // collapses the localStorage cache fully, this can drop too.
    clearOAuthData(serverName);
    // Env now lives on the Convex server doc; removal happens via the
    // server-delete mutation. No localStorage cleanup needed.
  }, []);

  const handleRemoveServer = useCallback(
    async (serverName: string, options?: { removeFromCloud?: boolean }) => {
      if (!isProjectStillOpen()) return;
      logger.info("Removing server", { serverName });
      // Match the row displayed by the project picker before disconnecting.
      // The workspace list may put a sibling's same-name server first, and
      // the eager mapping follows the current project across the await.
      const deleteFromCloud =
        isAuthenticated && options?.removeFromCloud !== false;
      let serverId: string | undefined;
      if (deleteFromCloud) {
        const row = indexProjectServersByName(
          activeProjectServersFlat ?? [],
          signInProjectId,
        ).get(serverName);
        const justSaved = tryResolveProjectServer(serverName);
        if (row && remoteServerBelongsToProject(row, signInProjectId)) {
          serverId = row._id;
        } else if (
          justSaved?.projectId === signInProjectId &&
          justSaved.serverId !== row?._id
        ) {
          serverId = justSaved.serverId;
        }
      }
      cancelSignIn(signInServer(serverName), {
        includeCredentials: true,
      });
      if (options?.removeFromCloud !== false) {
        removedAtOpTokenRef.current.set(
          `${effectiveActiveProjectIdRef.current}:${serverName}`,
          getOpToken(serverName),
        );
      }
      // OAuth storage is keyed by name. After the await another project
      // could already have started signing in to its own server of that name.
      cleanupServerLocalArtifacts(serverName);
      await handleDisconnect(serverName);
      dispatch({
        type: "REMOVE_SERVER",
        name: serverName,
        ...(localProjectId ? { projectId: localProjectId } : {}),
      });
      if (deleteFromCloud) await removeServerFromConvex(serverName, serverId);
    },
    [
      activeProjectServersFlat,
      isAuthenticated,
      isProjectStillOpen,
      signInProjectId,
      logger,
      handleDisconnect,
      getOpToken,
      cleanupServerLocalArtifacts,
      dispatch,
      localProjectId,
      removeServerFromConvex,
      signInServer,
    ],
  );
  handleRemoveServerRef.current = handleRemoveServer;

  const waitForServerReconnectOutcome = useCallback(
    async (
      serverName: string,
      timeoutMs = 15_000,
    ): Promise<EnsureServerConnectionResult> =>
      await new Promise<EnsureServerConnectionResult>((resolve) => {
        const startedAt = Date.now();

        const check = () => {
          const server = latestEffectiveServersRef.current[serverName];
          if (!server) {
            resolve({
              status: "missing",
              error: `Server ${serverName} not found`,
            });
            return;
          }

          if (server.connectionStatus === "connected") {
            resolve({ status: "connected" });
            return;
          }

          if (server.connectionStatus === "oauth-flow") {
            resolve({
              status: "reauth",
              error: `Reauthenticate ${serverName} to continue.`,
            });
            return;
          }

          if (
            server.connectionStatus === "failed" ||
            (server.connectionStatus === "disconnected" &&
              Date.now() - startedAt > 250)
          ) {
            resolve({
              status: "failed",
              error: server.lastError || `Failed to reconnect to ${serverName}`,
            });
            return;
          }

          if (Date.now() - startedAt >= timeoutMs) {
            resolve({
              status: "failed",
              error: `Timed out reconnecting to ${serverName}`,
            });
            return;
          }

          window.setTimeout(check, 100);
        };

        check();
      }),
    [],
  );

  const executeReconnect = useCallback(
    async (
      serverName: string,
      options?: ReconnectServerInternalOptions,
      job?: QueuedReconnect,
    ): Promise<EnsureServerConnectionResult> => {
      let credentialFailure: string | undefined;
      const reconnectForAttempt = async (
        ...args: Parameters<typeof guardedReconnectServer>
      ) => {
        const result = await guardedReconnectServer(args[0], args[1], args[2], options?.queueSignal, options?.negotiateUnsupportedHostPin);
        credentialFailure = credentialFailureMessage(result);
        return result;
      };
      const select = options?.select ?? true;
      const suppressErrors = options?.suppressErrors ?? false;
      // Snapshot before anything awaits. `reportError` runs at the END of a
      // reconnect that resolved its pin from the client active at the START,
      // and the toast it raises then lives ~8s beyond that — two windows in
      // which the user can switch clients and be sent to the one client that
      // provably did not cause this.
      const hostIdAtReconnectStart = previewedHostIdRef.current;

      const reportError = (errorMessage: string) => {
        if (suppressErrors) return;
        // Reconnect is the path a user takes right AFTER changing the protocol
        // version, so it is the likeliest place to meet a pin the server
        // doesn't offer. Matched on the message because that is all this
        // helper receives; the clause is MCPJam's own wording.
        if (isProtocolVersionPinFailure(undefined, errorMessage)) {
          toastServerConnectionFailure(serverName, errorMessage, {
            action: {
              label: "Change protocol version",
              onClick: () => {
                track("change_protocol_version_clicked", {
                  location: "reconnect_failure_toast",
                  has_host_id: Boolean(hostIdAtReconnectStart),
                });
                navigateApp(
                  buildHostFocusTabPath(hostIdAtReconnectStart, "protocol"),
                );
              },
            },
          });
          return;
        }
        // Everything else names the server in the toast title: a generic
        // failure ("Connection refused") says nothing about WHICH one, and
        // several can fail at once.
        toastServerConnectionFailure(serverName, errorMessage);
      };

      if (isClientConfigSyncPending) {
        const errorMessage = CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE;
        reportError(errorMessage);
        return {
          status: "failed",
          error: errorMessage,
          ...(credentialFailure ? { credentialFailure } : {}),
        };
      }

      const projectNotProvisionedError = getProjectNotProvisionedError();
      if (projectNotProvisionedError) {
        reportError(projectNotProvisionedError);
        return {
          status: "failed",
          error: projectNotProvisionedError,
        };
      }

      // Defer reconnects until bootstrap completes. Without this, the
      // page-load auto-reconnect loop fires before the project + server
      // mappings are loaded, hits validate without {projectId, serverId},
      // and produces "Hosted server metadata is still syncing" toasts.
      // Returning `failed` (not throwing) lets ensureServersReady move on
      // and a later trigger (project resolves, user clicks reconnect)
      // can retry against a ready app.
      if (HOSTED_MODE) {
        const projectIdForReconnect = effectiveActiveProjectIdRef.current;
        if (!projectIdForReconnect || projectIdForReconnect === "none") {
          logger.info("Deferring reconnect: app still bootstrapping", {
            serverName,
          });
          return {
            status: "failed",
            error: "App is still loading. Reconnect will retry once ready.",
          };
        }
      }

      logger.info("Reconnecting to server", { serverName, options });
      const server = latestEffectiveServersRef.current[serverName];
      if (!server) {
        const errorMessage = `Server ${serverName} not found`;
        if (!options?.connectionIntent)
          dispatch({
            type: "CONNECT_FAILURE",
            failureStep: "setup",
            name: serverName,
            error: errorMessage,
            normalized: resolveConnectFailureNormalized(
              undefined,
              errorMessage,
            ),
          });
        logger.error("Reconnection failed", {
          serverName,
          error: errorMessage,
        });
        reportError(errorMessage);
        return {
          status: "missing",
          error: errorMessage,
          ...(credentialFailure ? { credentialFailure } : {}),
        };
      }

      checkWasConnectedRef.current.set(
        serverName,
        server.connectionStatus === "connected",
      );
      const request: AppAction = {
        type: "RECONNECT_REQUEST",
        preserveConnected: true,
        name: serverName,
        config: server.config,
        select,
      };
      if (!options?.connectionIntent) dispatch(request, job);
      const token = nextOpToken(serverName, job);
      if (job) job.token = token;
      const signIn = options?.signIn;
      const signInControl = {
        ...signIn?.control,
        // Adding an account goes on while the server itself reconnects.
        shouldContinue: () =>
          (signIn?.isCurrent() ?? true) &&
          (Boolean(signIn && options?.connectionIntent) ||
            !isStaleOp(serverName, token)),
      };
      const redirectTarget = resolveScopeStepUpTarget(serverName);
      const prepareReconnectOAuthRedirect = (
        serverUrl: string,
        connectionIntent?: ConnectionIntent,
      ) => {
        const prepared = prepareHostedProjectOAuthRedirect({
          connectionIntent,
          serverId:
            redirectTarget?.projectId === effectiveActiveProjectIdRef.current
              ? redirectTarget?.serverId
              : undefined,
          serverName,
          serverUrl,
          suppressErrorToast: suppressErrors,
          suppressSuccessToast: options?.suppressSuccessToast,
        });
        if (!prepared && mayExchangeTokensOnBackend(server)) {
          throw new Error(OAUTH_PROJECT_BINDING_ERROR_MESSAGE);
        }
      };
      let statelessProtocolConnectCaptured = false;
      let reconnectAttemptIndex = 0;
      let hadSyncedOAuthRetry = false;
      const captureStatelessProtocolConnect = (
        metadata: StatelessProtocolConnectMetadata,
      ) => {
        if (statelessProtocolConnectCaptured) {
          return;
        }
        statelessProtocolConnectCaptured = true;
        track("stateless_protocol_connect", metadata);
      };
      const buildStatelessTelemetry = (
        attempt: StatelessProtocolConnectAttempt,
      ): StatelessProtocolConnectTelemetry => ({
        attempt,
        attemptIndex: (reconnectAttemptIndex += 1),
        select,
        suppressErrors,
        allowInteractiveOAuthFlow: options?.allowInteractiveOAuthFlow ?? false,
        hadSyncedOAuthRetry,
        capture: captureStatelessProtocolConnect,
      });

      if (options?.forceOAuthFlow) {
        const serverUrl = (server.config as any)?.url?.toString?.();
        if (!serverUrl) {
          const errorMessage = "No server URL found for OAuth flow";
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "configuration",
              name: serverName,
              error: errorMessage,
              normalized: resolveConnectFailureNormalized(
                undefined,
                errorMessage,
              ),
            });
          reportError(errorMessage);
          return {
            status: "failed",
            error: errorMessage,
          };
        }

        const storedOAuthConfig = readStoredOAuthConfig(serverName);
        const storedClientCredentials = readStoredClientCredentials(serverName);
        const profileScopes = parseOAuthScopes(server.oauthFlowProfile?.scopes);
        const profileHeaders = profileHeadersToRecord(
          server.oauthFlowProfile?.customHeaders,
        );
        const rawHostPin = activeMcpProfile?.mcpProtocolVersion;
        const hostPin =
          typeof rawHostPin === "string" && isKnownProtocolVersion(rawHostPin)
            ? rawHostPin
            : undefined;
        const protocolSelection = resolveOAuthProtocolSelection({
          mode:
            server.oauthProtocolMode ??
            server.oauthFlowProfile?.protocolVersion ??
            storedOAuthConfig.protocolMode,
          legacyProtocolVersion: storedOAuthConfig.protocolVersion,
          wireProtocolVersion: resolveEffectiveWireProtocolVersion({
            serverConfig: server.config,
            server,
            serverOverride: undefined,
            hostPin,
          }),
          negotiatedProtocolVersion: server.initializationInfo?.protocolVersion,
        });
        // Canonical per-server registrationMode wins over the legacy
        // profile/localStorage concretes — a persisted "auto" must keep
        // resolving from current server metadata on forced reconnects too
        // (same precedence as buildReconnectOAuthOptions in
        // oauth-orchestrator.ts).
        const registrationMode =
          normalizeRegistrationMode(server.registrationMode) ??
          server.oauthFlowProfile?.registrationStrategy ??
          storedOAuthConfig.registrationMode ??
          "auto";
        // A rejected configured resource indicator has to read as a
        // configuration failure, not an unhandled throw — the builder refuses
        // it BEFORE the redirect, which is the point, but the user still needs
        // to be told why.
        let oauthOptions: BuiltOAuthRequest;
        try {
          oauthOptions = buildOAuthRequest(
            {
              serverName,
              serverUrl,
              scopes: profileScopes ?? storedOAuthConfig.scopes,
              // Same staleness gate as the connect path: a stored resource
              // belongs to the endpoint it was captured for.
              resourceUrl: selectStoredResourceUrl(serverUrl, [
                {
                  resourceUrl: server.oauthFlowProfile?.resourceUrl,
                  capturedForServerUrl: server.oauthFlowProfile?.serverUrl,
                },
                {
                  resourceUrl: storedOAuthConfig.resourceUrl,
                  capturedForServerUrl:
                    localStorage.getItem(`mcp-serverUrl-${serverName}`) ??
                    undefined,
                },
              ]),
              clientId:
                server.oauthTokens?.client_id ??
                server.oauthFlowProfile?.clientId ??
                storedClientCredentials.clientId,
              clientSecret: undefined,
              hasClientSecret: Boolean(server.hasClientSecret),
              customHeaders: mergeWithProjectHeaders(
                profileHeaders ??
                  ("requestInit" in server.config
                    ? extractRequestHeaders(server.config.requestInit)
                    : undefined) ??
                  storedOAuthConfig.customHeaders,
              ),
              registryServerId: storedOAuthConfig.registryServerId,
              useRegistryOAuthProxy: storedOAuthConfig.useRegistryOAuthProxy,
              // See the initial-connect path: the reconnect flow must honor the
              // same per-server opt-in, or a reconnect fails where connect
              // worked.
              allowPathScopedIssuer: server.oauthAllowPathScopedIssuer === true,
              protocolMode: protocolSelection.mode,
              registrationMode,
              protocolVersion: protocolSelection.protocolVersion,
              protocolResolutionSource: protocolSelection.source,
              registrationStrategy:
                server.oauthFlowProfile?.registrationStrategy ??
                storedOAuthConfig.registrationStrategy,
              onTraceUpdate: (oauthTrace: OAuthTrace) => {
                updateServerOAuthTrace(serverName, oauthTrace);
              },
            },
            { intent: "reconnect" },
          );
        } catch (error) {
          if (options?.queueSignal?.aborted) throw options.queueSignal.reason;
          if (options?.queueSignal && isServerCheckQueueError(error))
            throw error;
          const errorMessage =
            error instanceof Error
              ? error.message
              : "Failed to build the OAuth request";
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "configuration",
              name: serverName,
              error: errorMessage,
              normalized: resolveConnectFailureNormalized(error, errorMessage),
            });
          reportError(errorMessage);
          return { status: "failed", error: errorMessage };
        }

        if (!options?.connectionIntent) clearOAuthData(serverName);
        if (!options?.connectionIntent)
          dispatch({
            type: "UPSERT_SERVER",
            name: serverName,
            server: {
              ...server,
              connectionStatus: "oauth-flow",
              enabled: true,
              lastError: undefined,
              useOAuth: true,
            },
          });
        let oauthResult: Awaited<ReturnType<typeof initiateOAuth>>;
        try {
          if (!options?.connectionIntent) await deleteServer(serverName);
          if (!signInControl.shouldContinue())
            return { status: "superseded", error: "Reconnection superseded" };

          prepareReconnectOAuthRedirect(serverUrl, options?.connectionIntent);
          oauthResult = await initiateOAuth(oauthOptions, signInControl);
        } catch (error) {
          if (options?.queueSignal?.aborted) throw options.queueSignal.reason;
          if (options?.queueSignal && isServerCheckQueueError(error))
            throw error;
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error:
                error instanceof Error ? error.message : "OAuth flow failed",
            };
          }
          const errorMessage =
            error instanceof Error
              ? error.message
              : "Failed to start OAuth flow";
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "start",
              name: serverName,
              error: errorMessage,
              normalized: resolveConnectFailureNormalized(error, errorMessage),
            });
          reportError(errorMessage);
          return {
            status: "failed",
            error: errorMessage,
          };
        }

        if (oauthResult.success && !oauthResult.serverConfig) {
          return {
            status: "reauth",
            error: `Reauthenticate ${serverName} to continue.`,
          };
        }
        if (!oauthResult.success) {
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: oauthResult.error || "OAuth flow failed",
            };
          }
          const errorMessage = oauthResult.error || "OAuth flow failed";
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "start",
              name: serverName,
              error: errorMessage,
              normalized: resolveConnectFailureNormalized(
                oauthResult,
                errorMessage,
              ),
              oauthTrace: oauthResult.oauthTrace,
            });
          reportError(`OAuth failed: ${serverName}`);
          return {
            status: "failed",
            error: errorMessage,
          };
        }
        if (options?.connectionIntent) {
          if (!HOSTED_MODE)
            await reconnectForAttempt(serverName, server.config);
          notifyOAuthConnectionsChanged();
          if (!options?.suppressSuccessToast) {
            toast.success("Account connected");
          }
          return { status: "connected" };
        }
        const oauthServerConfig = stripAuthorizationFromHttpConfig(
          oauthResult.serverConfig!,
        );
        const result = await reconnectForAttempt(
          serverName,
          withProjectConnectionDefaults(oauthServerConfig),
          buildStatelessTelemetry("forced_oauth"),
        );
        if (isStaleOp(serverName, token)) {
          return {
            status: "superseded",
            error: result.error || "Reconnection failed after OAuth",
          };
        }
        if (result.success) {
          dispatch({
            type: "CONNECT_SUCCESS",
            name: serverName,
            config: oauthServerConfig,
            tokens: undefined,
            useOAuth: true,
            oauthTrace: oauthResult.oauthTrace,
          });
          logger.info("Reconnection with fresh OAuth successful", {
            serverName,
          });
          storeInitInfo(serverName, result.initInfo).catch((err) =>
            logger.warn("Failed to fetch init info", { serverName, err }),
          );
          return { status: "connected" };
        }
        const errorMessage = result.error || "Reconnection failed after OAuth";
        if (!options?.connectionIntent)
          dispatch({
            type: "CONNECT_FAILURE",
            name: serverName,
            error: errorMessage,
            normalized: resolveConnectFailureNormalized(result, errorMessage),
            oauthTrace: oauthResult.oauthTrace,
          });
        reportError(errorMessage);
        return {
          status: "failed",
          error: errorMessage,
          ...(credentialFailure ? { credentialFailure } : {}),
        };
      }

      // Auto's escalation gate for the reconnect path: same confirm +
      // pending/succeeded/failed lifecycle as handleConnect. Returns null to
      // proceed into the interactive flow, or the outcome to return
      // immediately. Keyed by project + server id so identically named
      // servers across projects don't share state.
      const escalationIdentity: AutoEscalationIdentity = {
        projectId: appState.activeProjectId,
        serverId: redirectTarget?.serverId ?? null,
        serverName,
      };
      let autoInteractiveConfirmed = false;
      const gateAutoEscalation = async (
        source?: unknown,
      ): Promise<null | {
        status: "failed" | "reauth" | "superseded";
        error: string;
      }> => {
        if (server.authMethod !== "auto") return null;
        const fail = (errorMessage: string, status: "failed" | "reauth") => {
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              name: serverName,
              error: errorMessage,
              // Auto uses the same copy for a declined prompt and a background
              // check that was never allowed to prompt.
              ...(status === "reauth"
                ? { failureStep: "sign_in", signInReason: "consent_required" }
                : {}),
              normalized: resolveConnectFailureNormalized(source, errorMessage),
            });
          reportError(errorMessage);
          return { status, error: errorMessage };
        };
        if (
          !signIn?.restarted &&
          autoOAuthEscalation.hasPendingAttempt(escalationIdentity)
        ) {
          // A confirmed flow already ran this session and the server 401'd
          // again — surface the config problem and clear, so a later manual
          // attempt re-prompts instead of being muted all session.
          autoOAuthEscalation.markFailed(escalationIdentity);
          return fail(
            `Server "${serverName}" still returns 401 after OAuth. Check the server's authorization configuration.`,
            "failed",
          );
        }
        if (options?.allowInteractiveOAuthFlow === false) {
          // Non-interactive reconnect-all (client/host switch, load loop):
          // never prompt or redirect from here; a manual reconnect offers
          // the escalation.
          return fail(
            `Server "${serverName}" requires authorization. Reconnect to sign in with OAuth.`,
            "reauth",
          );
        }
        const proceed =
          signIn?.restarted ||
          (await requestAutoOAuthAuthorization(serverName, token));
        // A newer op superseded this one while the prompt sat open — don't
        // write ITS marker state (that would poison the newer attempt).
        if (isStaleOp(serverName, token)) {
          return {
            status: "superseded",
            error: "Reconnection superseded",
          };
        }
        if (!proceed) {
          return fail(
            `Server "${serverName}" requires authorization. Reconnect to sign in with OAuth.`,
            "failed",
          );
        }
        autoOAuthEscalation.markPending(escalationIdentity);
        autoInteractiveConfirmed = true;
        return null;
      };

      if (server.useOAuth === true) {
        const syncedReconnectConfig = withProjectConnectionDefaults(
          server.config,
        );
        try {
          const result = await reconnectForAttempt(
            serverName,
            syncedReconnectConfig,
            buildStatelessTelemetry("synced_oauth_credentials"),
          );
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: result.error || "Reconnection failed",
            };
          }
          if (result.success) {
            autoOAuthEscalation.markSucceeded(escalationIdentity);
            dispatch({
              type: "CONNECT_SUCCESS",
              name: serverName,
              config: server.config,
              tokens: undefined,
              useOAuth: true,
            });
            logger.info("Reconnect successful using synced OAuth credentials", {
              serverName,
              result,
            });
            storeInitInfo(serverName, result.initInfo).catch((err) =>
              logger.warn("Failed to fetch init info", { serverName, err }),
            );
            return { status: "connected" };
          }

          if (!connectFailureRequiresOAuth(result)) {
            const errorMessage = result.error || "Reconnection failed";
            if (!options?.connectionIntent)
              dispatch({
                type: "CONNECT_FAILURE",
                name: serverName,
                error: errorMessage,
                normalized: resolveConnectFailureNormalized(
                  result,
                  errorMessage,
                ),
              });
            logger.error("OAuth reconnect failed", { serverName, result });
            reportError(errorMessage || `Failed to reconnect: ${serverName}`);
            return {
              status: "failed",
              error: errorMessage,
              ...(credentialFailure ? { credentialFailure } : {}),
            };
          }

          const gated = await gateAutoEscalation(result);
          if (gated) return gated;
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: result.error || "Reconnection failed",
            };
          }

          logger.info(
            "Reconnect requires a fresh OAuth flow after synced credential lookup",
            { serverName, error: result.error },
          );
          hadSyncedOAuthRetry = true;
        } catch (error) {
          if (options?.queueSignal?.aborted) throw options.queueSignal.reason;
          if (options?.queueSignal && isServerCheckQueueError(error))
            throw error;
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: error instanceof Error ? error.message : "Unknown error",
            };
          }

          const errorMessage =
            error instanceof Error ? error.message : "Unknown error";

          if (!requiresFreshOAuthAuthorization(error)) {
            if (!options?.connectionIntent)
              dispatch({
                type: "CONNECT_FAILURE",
                name: serverName,
                error: errorMessage,
                normalized: resolveConnectFailureNormalized(
                  error,
                  errorMessage,
                ),
              });
            logger.error("OAuth reconnect failed", {
              serverName,
              error: errorMessage,
            });
            reportError(errorMessage || `Failed to reconnect: ${serverName}`);
            return {
              status: "failed",
              error: errorMessage,
              ...(credentialFailure ? { credentialFailure } : {}),
            };
          }

          const gated = await gateAutoEscalation(error);
          if (gated) return gated;
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: errorMessage,
              ...(credentialFailure ? { credentialFailure } : {}),
            };
          }

          logger.info(
            "Reconnect requires a fresh OAuth flow after synced credential lookup",
            { serverName, error: errorMessage },
          );
          hadSyncedOAuthRetry = true;
        }
      }

      // The row's own sign-in and a mock's sign-in at its hosted address
      // redirect and trace the same way.
      const signInCallbacks: NonNullable<
        Parameters<typeof ensureAuthorizedForReconnect>[1]
      > = {
        control: signInControl,
        beforeRedirect: (oauthOptions) => {
          prepareReconnectOAuthRedirect(oauthOptions.serverUrl);
        },
        onTraceUpdate: (oauthTrace: OAuthTrace) => {
          updateServerOAuthTrace(serverName, oauthTrace);
        },
        // beforeRedirect runs before discovery, which can be slow or fail;
        // the card says "Authorizing in browser" only once the browser opens.
        onAuthorizationRedirect: () => {
          if (options?.connectionIntent || isStaleOp(serverName, token)) return;
          dispatch({
            type: "UPSERT_SERVER",
            name: serverName,
            server: {
              ...server,
              connectionStatus: "oauth-flow",
              enabled: true,
              lastError: undefined,
              useOAuth: true,
            },
          });
        },
      };
      try {
        const authResult: OAuthResult = await ensureAuthorizedForReconnect(
          server,
          {
            ...signInCallbacks,
            allowInteractiveOAuthFlow: options?.allowInteractiveOAuthFlow,
            // Auto servers reach the interactive flow only through the
            // user-confirmed escalation gate above; without this flag the
            // orchestrator treats a tokenless auto server as
            // ready-unauthenticated instead of redirecting.
            interactiveOAuthConfirmed: autoInteractiveConfirmed,
          },
        );
        if (authResult.kind === "redirect") {
          return {
            status: "reauth",
            error: `Reauthenticate ${serverName} to continue.`,
          };
        }
        if (authResult.kind === "reauth_required") {
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: authResult.error,
            };
          }
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "consent_required",
              name: serverName,
              error: authResult.error,
              // Carry the orchestrator's typed block through. The reducer
              // prefers it over re-describing the message, which is what keeps
              // this state off `internal/unknown`.
              normalized: authResult.normalized,
              oauthTrace: authResult.oauthTrace,
            });
          reportError(authResult.error);
          return {
            status: "reauth",
            error: authResult.error,
          };
        }
        if (authResult.kind === "error") {
          if (isStaleOp(serverName, token)) {
            return {
              status: "superseded",
              error: authResult.error,
            };
          }
          if (autoInteractiveConfirmed) {
            // OAuth init failed before any redirect — nothing is pending.
            autoOAuthEscalation.markFailed(escalationIdentity);
          }
          if (!options?.connectionIntent)
            dispatch({
              type: "CONNECT_FAILURE",
              failureStep: "sign_in",
              signInReason: "authorize",
              name: serverName,
              error: authResult.error,
              normalized: resolveConnectFailureNormalized(
                authResult,
                authResult.error,
              ),
              oauthTrace: authResult.oauthTrace,
            });
          reportError(`Failed to connect: ${serverName}`);
          return {
            status: "failed",
            error: authResult.error,
          };
        }
        const authServerConfig =
          "url" in authResult.serverConfig
            ? stripAuthorizationFromHttpConfig(authResult.serverConfig)
            : authResult.serverConfig;
        let result = await reconnectForAttempt(
          serverName,
          withProjectConnectionDefaults(authServerConfig),
          buildStatelessTelemetry("authorized_reconnect"),
        );
        if (isStaleOp(serverName, token)) {
          return {
            status: "superseded",
            error: result.error || "Reconnection failed",
          };
        }
        // A mock that asks for sign-in: hosted OAuth at its hosted address.
        const mockSignIn = mockSignInTarget(server, result);
        let signInError: Extract<OAuthResult, { kind: "error" }> | undefined;
        if (mockSignIn) {
          const signedIn = await ensureAuthorizedForReconnect(mockSignIn, {
            ...signInCallbacks,
            ...MOCK_SIGN_IN_FLOW,
            allowInteractiveOAuthFlow: options?.allowInteractiveOAuthFlow,
          });
          if (isStaleOp(serverName, token)) {
            return { status: "superseded", error: "Reconnection superseded" };
          }
          if (signedIn.kind === "redirect") {
            return {
              status: "reauth",
              error: `Reauthenticate ${serverName} to continue.`,
            };
          }
          if (signedIn.kind === "reauth_required") {
            if (!options?.connectionIntent)
              dispatch({
                type: "CONNECT_FAILURE",
                failureStep: "sign_in",
                signInReason: "consent_required",
                name: serverName,
                error: signedIn.error,
                normalized: signedIn.normalized,
                oauthTrace: signedIn.oauthTrace,
              });
            reportError(signedIn.error);
            return { status: "reauth", error: signedIn.error };
          }
          // Signed in with no redirect: the stored sign-in serves the row now.
          if (signedIn.kind === "ready") {
            result = await reconnectForAttempt(
              serverName,
              withProjectConnectionDefaults(authServerConfig),
              buildStatelessTelemetry("authorized_reconnect"),
            );
            if (isStaleOp(serverName, token)) {
              return {
                status: "superseded",
                error:
                  "A newer connection replaced this one. Connect again if the server still needs sign-in.",
              };
            }
          } else signInError = signedIn;
        }
        if (result.success) {
          autoOAuthEscalation.markSucceeded(escalationIdentity);
          dispatch({
            type: "CONNECT_SUCCESS",
            name: serverName,
            config: authServerConfig,
            tokens: authResult.tokens,
            useOAuth: server.useOAuth === true || authResult.tokens != null,
            oauthTrace: authResult.oauthTrace,
          });
          logger.info("Reconnection successful", { serverName, result });
          storeInitInfo(serverName, result.initInfo).catch((err) =>
            logger.warn("Failed to fetch init info", { serverName, err }),
          );
          return { status: "connected" };
        }
        if (autoInteractiveConfirmed) {
          // Terminal in this page-session: OAuth completed but the connect
          // failed. Clear the pending marker so a later manual attempt
          // re-prompts instead of being muted all session.
          autoOAuthEscalation.markFailed(escalationIdentity);
        }
        const failure = signInError ?? result;
        const errorMessage = failure.error || "Reconnection failed";
        if (!options?.connectionIntent)
          dispatch({
            type: "CONNECT_FAILURE",
            name: serverName,
            error: errorMessage,
            ...(signInError
              ? { failureStep: "sign_in", signInReason: "authorize" }
              : {}),
            oauthTrace: (signInError ?? authResult).oauthTrace,
            normalized: resolveConnectFailureNormalized(
              signInError ? undefined : result,
              errorMessage,
            ),
          });
        logger.error("Reconnection failed", { serverName, result });
        reportError(errorMessage || `Failed to reconnect: ${serverName}`);
        return {
          status: "failed",
          error: errorMessage,
          ...(credentialFailure ? { credentialFailure } : {}),
        };
      } catch (error) {
        if (options?.queueSignal?.aborted) throw options.queueSignal.reason;
        if (options?.queueSignal && isServerCheckQueueError(error)) throw error;
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";
        if (isStaleOp(serverName, token)) {
          return {
            status: "superseded",
            error: errorMessage,
          };
        }
        if (!options?.connectionIntent)
          dispatch({
            type: "CONNECT_FAILURE",
            name: serverName,
            error: errorMessage,
            normalized: resolveConnectFailureNormalized(error, errorMessage),
          });
        logger.error("Reconnection failed", {
          serverName,
          error: errorMessage,
        });
        reportError(errorMessage);
        return {
          status: "failed",
          error: errorMessage,
          ...(credentialFailure ? { credentialFailure } : {}),
        };
      }
    },
    [
      isAuthenticated,
      isClientConfigSyncPending,
      getProjectNotProvisionedError,
      storeInitInfo,
      logger,
      dispatch,
      prepareHostedProjectOAuthRedirect,
      resolveScopeStepUpTarget,
      guardedReconnectServer,
      mergeWithProjectHeaders,
      updateServerOAuthTrace,
      withProjectConnectionDefaults,
      isStaleOp,
      nextOpToken,
      requestAutoOAuthAuthorization,
    ],
  );

  const runReconnect = useCallback(
    async (
      serverName: string,
      options?: ReconnectServerInternalOptions,
    ): Promise<EnsureServerConnectionResult> => {
      const target = tryResolveProjectServer(serverName);
      const owners = ownersRef.current;
      if (!target || options?.allowInteractiveOAuthFlow !== false) {
        owners.get(serverName)?.controller.abort(superseded);
        return executeReconnect(serverName, options);
      }
      checkWasConnectedRef.current.set(
        serverName,
        latestEffectiveServersRef.current[serverName]?.connectionStatus ===
          "connected",
      );
      const job: QueuedReconnect = { controller: new AbortController() };
      const tokenAtEnqueue = getOpToken(serverName);
      const replaced = () =>
        ownersRef.current.get(serverName) !== job ||
        (job.token === undefined && isStaleOp(serverName, tokenAtEnqueue));
      try {
        job.pending = serverCheckQueue.run(
          {
            projectId: target.projectId,
            serverName,
            identity: "connection-operation",
            signal: job.controller.signal,
            onAutomaticStop: () => job.cancelAttempt?.(),
          },
          async (queueSignal): Promise<EnsureServerConnectionResult> => {
            if (replaced()) return { status: "superseded" };
            try {
              const attempt = { ...options, queueSignal };
              return await executeReconnect(serverName, attempt, job);
            } catch (error) {
              // Requeueing a stale 409 would cancel the newer operation.
              if (replaced()) return { status: "superseded" };
              throw error;
            }
          },
        );
        // Joined callers share the owner's promise, even before the first slot.
        if (owners.get(serverName)?.pending !== job.pending)
          owners.set(serverName, job);
        return await job.pending;
      } catch (error) {
        if (error === superseded) return { status: "superseded" };
        if (error instanceof DOMException && error.name === "AbortError")
          return { status: "failed", error: "Server check cancelled" };
        const message =
          error instanceof Error ? error.message : "Connection failed";
        // A joined caller never owns a token or closes an attempt.
        if (job.token !== undefined && !isStaleOp(serverName, job.token))
          dispatch({
            type: "CONNECT_FAILURE",
            name: serverName,
            error: message,
            normalized: resolveConnectFailureNormalized(error, message),
          });
        return { status: "failed", error: message };
      } finally {
        if (owners.get(serverName) === job) owners.delete(serverName);
      }
    },
    [executeReconnect, dispatch, getOpToken, isStaleOp],
  );

  const reconnectServerInternal = useCallback(
    async (
      serverName: string,
      options?: ReconnectServerInternalOptions,
    ): Promise<EnsureServerConnectionResult> => {
      const refused = (): EnsureServerConnectionResult => {
        const server = signInServer(serverName);
        const connecting = getPendingSignIn(server)?.phase === "connecting";
        if (!options?.suppressErrors) notifySignInPending(server);
        return {
          status: connecting ? "superseded" : "reauth",
          error: signInPendingMessage(server),
        };
      };
      if (options?.allowInteractiveOAuthFlow === false) {
        const pending = getPendingSignIn(signInServer(serverName));
        return pending &&
          !pending.keepsConnection &&
          pending.phase !== "connecting"
          ? refused()
          : runReconnect(serverName, options);
      }
      return withSignIn(
        {
          ...signInServer(serverName),
          keepsConnection: Boolean(options?.connectionIntent),
          restart: () => {
            reconnectServerInternalRef
              // Whoever would have shown the error got its answer already.
              .current?.(serverName, { ...options, suppressErrors: false })
              .catch((error: unknown) =>
                toast.error(
                  error instanceof Error
                    ? error.message
                    : `Could not restart sign-in for ${serverName}. Try again.`,
                ),
              );
          },
          onAbandoned: (reason) => handleSignInAbandoned(serverName, reason),
        },
        refused,
        async (signIn) => {
          if (!options?.resolveConnectionIntent)
            return runReconnect(serverName, { ...options, signIn });
          const connectionIntent = await options.resolveConnectionIntent();
          if (!signIn.isCurrent())
            return {
              status: "superseded",
              error:
                "A newer connection replaced this one. Connect again if the server still needs sign-in.",
            };
          signIn.update({ keepsConnection: Boolean(connectionIntent) });
          return runReconnect(serverName, {
            ...options,
            connectionIntent,
            signIn,
          });
        },
      );
    },
    [handleSignInAbandoned, runReconnect, signInServer],
  );
  const reconnectServerInternalRef = useRef<
    typeof reconnectServerInternal | null
  >(null);
  reconnectServerInternalRef.current = reconnectServerInternal;

  const reconnectServerWithResult = useCallback(
    async (
      serverName: string,
      options?: {
        forceOAuthFlow?: boolean;
        replaceExistingOAuthConnection?: boolean;
        connectionIntent?: ConnectionIntent;
        allowInteractiveOAuthFlow?: boolean;
        suppressErrors?: boolean;
        suppressSuccessToast?: boolean;
      },
    ) => {
      let connectionIntent = options?.connectionIntent;
      if (
        options?.forceOAuthFlow &&
        options.replaceExistingOAuthConnection === false &&
        !connectionIntent
      ) {
        connectionIntent = { kind: "add" };
      }
      const replaced =
        options?.forceOAuthFlow && !connectionIntent
          ? tryResolveProjectServer(serverName)
          : null;
      const resolveConnectionIntent = replaced
        ? async (): Promise<ConnectionIntent | undefined> => {
            const { connections } = await listOAuthConnections(
              replaced.projectId,
              replaced.serverId,
            );
            const current = connections.find((c) => c.isDefault);
            if (current?.access === "shared" || current?.access === "project")
              return { kind: "add" };
            return (
              current && {
                kind: "replace",
                credentialId: current.connectionId,
              }
            );
          }
        : undefined;
      // A button's reconnect is manual whatever mark the auto-connect hook
      // left on the check queue; an automatic check never asks for a stdio
      // command approval.
      const manualTarget = tryResolveProjectServer(serverName);
      if (manualTarget)
        serverCheckQueue.markManual(manualTarget.projectId, serverName);
      return reconnectServerInternal(serverName, {
        forceOAuthFlow: options?.forceOAuthFlow,
        connectionIntent,
        resolveConnectionIntent,
        allowInteractiveOAuthFlow: options?.allowInteractiveOAuthFlow ?? true,
        select: true,
        suppressErrors: options?.suppressErrors,
        suppressSuccessToast: options?.suppressSuccessToast,
      });
    },
    [reconnectServerInternal],
  );
  const handleReconnect = useCallback(
    async (
      ...args: Parameters<typeof reconnectServerWithResult>
    ): Promise<void> => {
      await reconnectServerWithResult(...args);
    },
    [reconnectServerWithResult],
  );

  /**
   * Connect a saved server and REPORT what happened.
   *
   * `handleConnect`/`handleReconnect` are built for buttons: they resolve to
   * `void`, swallow failures into toasts, and may hand the page to an OAuth
   * redirect. An agent driving the UI needs the opposite of all three — it
   * has to tell the user the outcome, and a tool call that ends in
   * `window.location.assign` never returns a result at all.
   *
   * So: `allowInteractiveOAuthFlow: false`, which makes the internal path
   * return `reauth` instead of redirecting. The caller reports "this server
   * needs authorization" and the user clicks Authorize themselves — the
   * consent stays a human decision, taken with the page intact.
   *
   * `suppressErrors` because the caller renders the outcome; a toast on top
   * would double-report it.
   */
  // Sign in to a mock again with every scope. Connecting would reuse a stored
  // sign-in that ended or lacks a scope; signing in again replaces it.
  const signInToMock = useCallback(
    async (mockId: string): Promise<OAuthResult> => {
      const name = activeProjectServersFlatRef.current?.find(
        (row) => row._id === mockId,
      )?.name;
      const server = name ? latestEffectiveServersRef.current[name] : undefined;
      const target =
        server && mockSignInAgainTarget(server, window.location.origin);
      if (!name || !target)
        return {
          kind: "error",
          error:
            "This mock isn't in the project anymore. Reload the page, then try again.",
        };
      return withSignIn(
        {
          ...signInServer(name),
          serverId: mockId,
          keepsConnection: true,
          restart: () => {
            const report = (error: string) =>
              toastServerConnectionFailure(name, error);
            signInToMockRef.current?.(mockId).then(
              (retried) => {
                if (
                  retried.kind === "error" ||
                  retried.kind === "reauth_required"
                )
                  report(retried.error);
              },
              () => report(`Could not restart sign-in for ${name}. Try again.`),
            );
          },
        },
        (): OAuthResult => ({
          kind: "error",
          error: signInPendingMessage({
            ...signInServer(name),
            serverId: mockId,
          }),
        }),
        ({ control }) =>
          ensureAuthorizedForReconnect(target, {
            ...MOCK_SIGN_IN_FLOW,
            control,
            beforeRedirect: ({ serverUrl }) => {
              prepareHostedProjectOAuthRedirect({
                serverId: mockId,
                serverName: name,
                serverUrl,
              });
            },
            onTraceUpdate: (trace) => updateServerOAuthTrace(name, trace),
          }),
      );
    },
    [prepareHostedProjectOAuthRedirect, signInServer, updateServerOAuthTrace],
  );
  const signInToMockRef = useRef<typeof signInToMock | null>(null);
  signInToMockRef.current = signInToMock;

  const connectServerWithResult = useCallback(
    async (
      serverName: string,
      options?: { select?: boolean },
    ): Promise<EnsureServerConnectionResult> =>
      await reconnectServerInternal(serverName, {
        // Deliberately NOT exposing `forceOAuthFlow`: it can drive the page
        // into an OAuth redirect, and the whole contract of this helper is
        // that it never navigates — it returns `reauth` and lets the user
        // click Authorize. A caller that could force the flow would break
        // that promise.
        allowInteractiveOAuthFlow: false,
        select: options?.select ?? true,
        suppressErrors: true,
      }),
    [reconnectServerInternal],
  );

  // Force a re-handshake of an ALREADY-connected server under the current
  // client identity. Unlike `ensureServersReady` (which skips servers that are
  // already connected), this always reconnects — the backend
  // `/api/mcp/servers/reconnect` endpoint closes the live transport and reopens
  // it with the active host's `clientInfo`. Non-interactive and non-selecting:
  // used by the client-switch recycle, where popping an OAuth window per server
  // or thrashing the single-select pointer would be wrong. Per-server error
  // toasts are suppressed here; the caller aggregates failures for logging and
  // one user-facing toast.
  const reconnectServerForClientSwitch = useCallback(
    async (serverName: string): Promise<void> => {
      const result = await reconnectServerInternal(serverName, {
        allowInteractiveOAuthFlow: false,
        select: false,
        suppressErrors: true,
        negotiateUnsupportedHostPin: true,
      });
      // "superseded" means a newer connect/reconnect op for this server took
      // over while this one was in flight (e.g. the user kept switching
      // clients). The connection is just in progress under the newer op, which
      // owns the outcome — not a failure. Treat it as a no-op so the
      // client-switch recycle doesn't surface a spurious "Failed to reconnect"
      // toast.
      if (
        result.status === "connected" ||
        result.status === "superseded" ||
        result.error === "Server check cancelled"
      ) {
        return;
      }
      throw new Error(result.error || `Failed to reconnect ${serverName}`);
    },
    [reconnectServerInternal],
  );

  const ensureServersReady = useCallback(
    async (
      serverNames: string[],
      options?: {
        allowInteractiveOAuthFlow?: boolean;
        /**
         * The auto-connect hook's batch. Every other caller is an explicit
         * action (an eval Start, a quick run, opening a case) and is marked
         * manual so a stdio command approval can ask.
         */
        automatic?: boolean;
      },
    ): Promise<EnsureServersReadyResult> => {
      const uniqueServerNames = [...new Set(serverNames.filter(Boolean))];

      const resolveToProjectServerKey = (serverRef: string): string => {
        const effective = latestEffectiveServersRef.current;
        if (effective[serverRef]) {
          return serverRef;
        }

        const fromProject = activeProjectServersFlat?.find(
          (s) => s._id === serverRef,
        );
        if (fromProject) {
          return fromProject.name;
        }

        if (HOSTED_MODE) {
          const hosted = tryGetHostedServerDisplayName(serverRef);
          if (hosted && effective[hosted]) {
            return hosted;
          }
        }

        return serverRef;
      };

      // Multiple refs (e.g. hosted id and display name) can collapse to the
      // same project server. Group by resolved key so we only kick off one
      // reconnect per real server and avoid spurious "stale op" failures.
      type RefGroup = { resolvedKey: string; refs: string[] };
      const groupsByKey = new Map<string, RefGroup>();
      const orderedKeys: string[] = [];
      for (const serverName of uniqueServerNames) {
        const resolvedKey = resolveToProjectServerKey(serverName);
        const existing = groupsByKey.get(resolvedKey);
        if (existing) {
          existing.refs.push(serverName);
        } else {
          groupsByKey.set(resolvedKey, { resolvedKey, refs: [serverName] });
          orderedKeys.push(resolvedKey);
        }
      }

      // The check queue flags a job automatic from a one-shot mark the
      // auto-connect hook sets; a mark it left behind (its server was already
      // connected by the time we looked) would make this explicit batch
      // silent, and an automatic check never asks for a command approval.
      if (!options?.automatic) {
        for (const key of orderedKeys) {
          const target = tryResolveProjectServer(key);
          if (target) serverCheckQueue.markManual(target.projectId, key);
        }
      }

      const outcomesByKey = await Promise.all(
        orderedKeys.map(
          async (
            resolvedKey,
          ): Promise<readonly [string, EnsureServerConnectionResult]> => {
            const server = latestEffectiveServersRef.current[resolvedKey];
            if (!server) {
              return [
                resolvedKey,
                {
                  status: "missing",
                  error: `Server ${resolvedKey} not found`,
                },
              ] as const;
            }

            if (server.connectionStatus === "connected") {
              return [resolvedKey, { status: "connected" }] as const;
            }

            if (server.connectionStatus === "connecting") {
              return [
                resolvedKey,
                await waitForServerReconnectOutcome(resolvedKey),
              ] as const;
            }

            if (
              server.connectionStatus === "oauth-flow" &&
              !options?.allowInteractiveOAuthFlow
            ) {
              return [
                resolvedKey,
                {
                  status: "reauth",
                  error: `Reauthenticate ${resolvedKey} to continue.`,
                },
              ] as const;
            }

            const outcome = await reconnectServerInternal(resolvedKey, {
              allowInteractiveOAuthFlow:
                options?.allowInteractiveOAuthFlow ?? false,
              select: false,
              suppressErrors: true,
              // A page load connects as the saved lead client, a selection as
              // much as a client switch, and the connection is shared by
              // every Compare pane.
              negotiateUnsupportedHostPin: options?.automatic === true,
            });

            // "superseded" means a newer connect op took the pin mid-flight
            // (e.g. the host-switch recycle racing a send). That op — not this
            // one — drives the server to its final state, so returning
            // superseded here would leave the server in NO bucket: not ready,
            // not failed. Callers that gate on `readyServerNames` (the chat
            // send path) then refuse to send even though the server is about
            // to be connected. Follow the newer op to its real outcome.
            if (outcome.status === "superseded") {
              return [
                resolvedKey,
                await waitForServerReconnectOutcome(resolvedKey),
              ] as const;
            }

            return [resolvedKey, outcome] as const;
          },
        ),
      );

      const outcomeByKey = new Map(outcomesByKey);
      const outcomes: ReadonlyArray<
        readonly [string, EnsureServerConnectionResult]
      > = uniqueServerNames.map((serverName) => {
        const resolvedKey = resolveToProjectServerKey(serverName);
        const outcome = outcomeByKey.get(resolvedKey) ?? {
          status: "missing",
          error: `Server ${serverName} not found`,
        };
        return [serverName, outcome] as const;
      });

      const readyServerNames: string[] = [];
      const missingServerNames: string[] = [];
      const failedServerNames: string[] = [];
      const failedServerErrors: Record<string, string> = {};
      const reauthServerNames: string[] = [];

      for (const [serverName, outcome] of outcomes) {
        switch (outcome.status) {
          case "connected":
            readyServerNames.push(serverName);
            break;
          case "missing":
            missingServerNames.push(serverName);
            break;
          case "reauth":
            reauthServerNames.push(serverName);
            break;
          case "superseded":
            // Resolved above by following the newer op to its real outcome, so
            // this is unreachable in practice. Kept as a defensive branch: a
            // superseded connection is still in progress, and classifying it
            // as failed would raise a false "failed to connect".
            break;
          case "failed":
          default:
            failedServerNames.push(serverName);
            if (outcome.credentialFailure) failedServerErrors[serverName] = outcome.credentialFailure;
            break;
        }
      }

      return {
        readyServerNames,
        missingServerNames,
        failedServerNames,
        ...(Object.keys(failedServerErrors).length ? { failedServerErrors } : {}),
        reauthServerNames,
      };
    },
    [
      activeProjectServersFlat,
      reconnectServerInternal,
      waitForServerReconnectOutcome,
    ],
  );

  const syncAgentStatus = useCallback(async () => {
    const isOutOfDate = watchForOps();
    try {
      const result = await listServers();
      if (result?.success && Array.isArray(result.servers)) {
        const listed: AgentServerInfo[] = result.servers;
        const servers = listed.filter((server) => !isOutOfDate(server.id));
        const keep = Object.keys(appStateServersRef.current).filter(isOutOfDate);
        dispatch({ type: "SYNC_AGENT_STATUS", servers, keep });
        // The status list carries no handshake details. After a page reload
        // the browser has none either, so a server that stayed connected
        // showed no version and an empty Overview. Skip in-flight connects:
        // their own result stores fresher details than this lookup would.
        for (const agentServer of servers) {
          const current = appStateServersRef.current[agentServer.id];
          if (
            agentServer.status === "connected" &&
            current?.connectionStatus !== "connecting" &&
            !current?.initializationInfo
          ) {
            void fetchAndStoreInitInfo(agentServer.id);
          }
        }
      }
      return result;
    } catch (error) {
      logger.debug("Failed to sync server status", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
      throw error;
    }
  }, [logger, dispatch, fetchAndStoreInitInfo, watchForOps]);

  const syncAgentStatusRef = useRef(syncAgentStatus);
  syncAgentStatusRef.current = syncAgentStatus;
  // Once at startup, not again when the project changes: what is running then
  // belongs to the project the user left.
  useEffect(() => {
    if (isLoading) return;
    void syncAgentStatusRef.current().catch((error) => {
      logger.debug("Startup server status sync failed", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
    });
  }, [isLoading, logger]);

  const setSelectedServer = useCallback(
    (serverName: string) => {
      dispatch({ type: "SELECT_SERVER", name: serverName });
    },
    [dispatch],
  );

  const setSelectedMCPConfigs = useCallback(
    (serverNames: string[]) => {
      dispatch({ type: "SET_MULTI_SELECTED", names: serverNames });
    },
    [dispatch],
  );

  const toggleMultiSelectMode = useCallback(
    (enabled: boolean) => {
      dispatch({ type: "SET_MULTI_MODE", enabled });
    },
    [dispatch],
  );

  const toggleServerSelection = useCallback(
    (serverName: string) => {
      const current = appState.selectedMultipleServers;
      const next = current.includes(serverName)
        ? current.filter((n) => n !== serverName)
        : [...current, serverName];
      dispatch({ type: "SET_MULTI_SELECTED", names: next });
    },
    [appState.selectedMultipleServers, dispatch],
  );

  const updateServer = useCallback(
    async (
      originalServerName: string,
      formData: ServerFormData,
      skipAutoConnect?: boolean,
      signIn?: SignInClaim,
    ): Promise<ServerUpdateResult> => {
      const cancelled = { ok: false, serverName: originalServerName };
      if (!isProjectStillOpen()) return cancelled;
      const nextServerName = formData.name.trim();
      if (!nextServerName) {
        toast.error("Server name is required");
        return { ok: false, serverName: originalServerName };
      }
      const isRename = nextServerName !== originalServerName;
      const activeProjectServers =
        effectiveProjects[effectiveActiveProjectId]?.servers ?? {};
      if (isRename && activeProjectServers[nextServerName]) {
        toast.error(
          `A server named "${nextServerName}" already exists. Choose a different name.`,
        );
        return { ok: false, serverName: originalServerName };
      }
      const originalServer =
        appState.servers[originalServerName] ??
        effectiveServers[originalServerName];
      // A rename updates the same Convex row by id, as XAA's edit does, so the
      // stored client secret, hosted OAuth tokens and app views stay on it.
      // Without a row to target, the old name is removed as before.
      const renameTarget = isRename
        ? resolveProjectServerWriteTarget(originalServerName)
        : undefined;
      let editTarget = renameTarget;
      if (formData.publishedPluginId !== undefined) {
        const savedTarget =
          renameTarget ?? resolveProjectServerWriteTarget(originalServerName);
        if (!savedTarget) {
          toast.error(
            "Save this server in a project before setting a published plugin ID.",
          );
          return { ok: false, serverName: originalServerName };
        }
        editTarget = {
          ...savedTarget,
          publishedPluginId: formData.publishedPluginId,
        };
      }

      if (skipAutoConnect) {
        const mcpConfig = toMCPConfig(formData);
        if (isRename && !renameTarget) {
          await handleRemoveServer(originalServerName, {
            removeFromCloud: false,
          });
        } else if (isRename) {
          await handleDisconnect(originalServerName);
        }

        if (!isProjectStillOpen()) return cancelled;
        const updatedServer: ServerWithName = {
          ...(originalServer ?? {}),
          name: nextServerName,
          config: mcpConfig,
          lastConnectionTime: originalServer?.lastConnectionTime ?? new Date(),
          connectionStatus: originalServer?.connectionStatus ?? "disconnected",
          retryCount: originalServer?.retryCount ?? 0,
          enabled: originalServer?.enabled ?? false,
          oauthTokens: originalServer?.oauthTokens,
          oauthFlowProfile:
            formData.useOAuth || formData.useXaa
              ? (buildOAuthProfileFromFormData(
                  formData,
                  originalServer?.oauthFlowProfile,
                ) ?? originalServer?.oauthFlowProfile)
              : undefined,
          initializationInfo: originalServer?.initializationInfo,
          useOAuth: formData.useOAuth ?? false,
          oauthProtocolMode: formData.useOAuth
            ? (formData.oauthProtocolMode ?? originalServer?.oauthProtocolMode)
            : undefined,
          xaaAuthzIssuer:
            formData.xaaAuthzIssuer ?? originalServer?.xaaAuthzIssuer,
          xaaAllowPathScopedIssuer:
            formData.xaaAllowPathScopedIssuer ??
            originalServer?.xaaAllowPathScopedIssuer,
          oauthAllowPathScopedIssuer:
            formData.oauthAllowPathScopedIssuer ??
            originalServer?.oauthAllowPathScopedIssuer,
          useXaa: formData.useXaa ?? false,
          // Shared atomic identity-pair semantics (omitted pair preserves
          // the stored values, explicit "" pair clears) + authServerMode
          // default.
          ...resolveXaaIdentitySaveFields({
            useXaa: formData.useXaa === true,
            formAuthServerMode: formData.authServerMode,
            formSubject: formData.xaaSubject,
            formEmail: formData.xaaEmail,
            existing: originalServer,
          }),
          // Unified fields: preserve any saved value when a save that omits
          // them comes through, rather than erasing it.
          xaaIdentityAssertionFormat:
            formData.xaaIdentityAssertionFormat ??
            originalServer?.xaaIdentityAssertionFormat,
          xaaClientAuth:
            formData.xaaClientAuth ?? originalServer?.xaaClientAuth,
          registrationMode:
            formData.registrationMode ?? originalServer?.registrationMode,
          authMethod: formData.authMethod ?? originalServer?.authMethod,
        } as ServerWithName;

        if (!formData.useOAuth && !formData.useXaa) {
          clearOAuthData(nextServerName);
        }
        if (!isAuthenticated) {
          persistServerToLocalProject(nextServerName, updatedServer, {
            originalServerName: isRename ? originalServerName : undefined,
          });
        } else {
          const synced = await syncServerToConvex(
            nextServerName,
            updatedServer,
            undefined,
            editTarget ? { ...editTarget, exactServerId: true } : undefined,
          );
          // Nothing was written, so the success toast below would be a lie.
          if (!synced.ok) {
            toast.error(
              synced.reason === "workspace-name-taken"
                ? `A server named "${nextServerName}" already exists in this workspace. Choose a different name.`
                : "Could not save the server configuration. Please try again.",
            );
            return { ok: false, serverName: originalServerName };
          }
        }
        if (!isProjectStillOpen()) {
          return { ok: true, serverName: nextServerName };
        }
        dispatch({
          type: "UPSERT_SERVER",
          name: nextServerName,
          server: updatedServer,
        });
        // The row now has the new name; only the old name's local state goes.
        if (renameTarget) {
          cleanupServerLocalArtifacts(originalServerName);
          dispatch({ type: "REMOVE_SERVER", name: originalServerName });
        }

        saveOAuthConfigToLocalStorage(formData);
        if (appState.selectedServer === originalServerName && isRename) {
          setSelectedServer(nextServerName);
        }
        toast.success("Server configuration updated");
        return { ok: true, serverName: nextServerName };
      }

      const hadOAuthTokens = originalServer?.oauthTokens != null;
      if (notifyIfClientConfigSyncPending()) {
        return { ok: false, serverName: originalServerName };
      }
      if (notifyIfProjectNotProvisioned()) {
        return { ok: false, serverName: originalServerName };
      }

      // The fast path below re-tests the existing connection and returns
      // without writing any server fields, so a settings-only edit would be
      // silently discarded. The issuer opt-in changes how discovery is
      // validated, so a change to it must take the full save path.
      const pathScopedIssuerChanged =
        formData.oauthAllowPathScopedIssuer !== undefined &&
        formData.oauthAllowPathScopedIssuer !==
          (originalServer?.oauthAllowPathScopedIssuer === true);

      const shouldPreserveOAuth =
        hadOAuthTokens &&
        formData.publishedPluginId === undefined &&
        !pathScopedIssuerChanged &&
        formData.useOAuth &&
        nextServerName === originalServerName &&
        formData.type === "http" &&
        formData.url === (originalServer?.config as any).url?.toString();

      if (shouldPreserveOAuth && originalServer) {
        const mcpConfig = toMCPConfig(formData);
        dispatch({
          type: "CONNECT_REQUEST",
          name: originalServerName,
          config: mcpConfig,
        });
        saveOAuthConfigToLocalStorage(formData);
        try {
          const result = await guardedTestConnection(
            withProjectConnectionDefaults(originalServer.config),
            originalServerName,
          );
          if (!isProjectStillOpen()) return cancelled;
          if (result.success) {
            dispatch({
              type: "CONNECT_SUCCESS",
              name: originalServerName,
              config: mcpConfig,
              useOAuth: true,
            });
            await storeInitInfo(originalServerName, result.initInfo);
            toast.success("Server configuration updated successfully!");
            return { ok: true, serverName: originalServerName };
          }
          console.warn(
            "OAuth connection test failed, falling back to full reconnect",
          );
        } catch (error) {
          console.warn(
            "OAuth connection test error, falling back to full reconnect",
            error,
          );
        }
      }

      if (!isProjectStillOpen()) return cancelled;
      if (hadOAuthTokens && !formData.useOAuth) {
        clearOAuthData(originalServerName);
      }

      saveOAuthConfigToLocalStorage(formData);

      if (isRename && !renameTarget) {
        await handleRemoveServer(originalServerName, { removeFromCloud: false });
      } else {
        await handleDisconnect(originalServerName, { signIn });
      }
      if (!isProjectStillOpen()) return cancelled;
      let configSaved = false;
      await handleConnect(formData, {
        signIn,
        hostedWriteTarget: editTarget,
        onConfigSaved: () => {
          configSaved = true;
          if (renameTarget && isProjectStillOpen()) {
            cleanupServerLocalArtifacts(originalServerName);
            dispatch({ type: "REMOVE_SERVER", name: originalServerName });
          }
        },
      });
      if (!configSaved) {
        if (isRename) dispatch({ type: "REMOVE_SERVER", name: nextServerName });
        return { ok: false, serverName: originalServerName };
      }
      if (
        appState.selectedServer === originalServerName &&
        nextServerName !== originalServerName
      ) {
        setSelectedServer(nextServerName);
      }
      return { ok: true, serverName: nextServerName };
    },
    [
      appState.servers,
      appState.activeProjectId,
      appState.projects,
      appState.selectedServer,
      dispatch,
      effectiveProjects,
      effectiveActiveProjectId,
      effectiveServers,
      storeInitInfo,
      handleDisconnect,
      handleConnect,
      isAuthenticated,
      handleRemoveServer,
      isProjectStillOpen,
      cleanupServerLocalArtifacts,
      resolveProjectServerWriteTarget,
      setSelectedServer,
      syncServerToConvex,
      persistServerToLocalProject,
      notifyIfClientConfigSyncPending,
      notifyIfProjectNotProvisioned,
      guardedTestConnection,
    ],
  );

  const handleUpdate = useCallback(
    async (
      originalServerName: string,
      formData: ServerFormData,
      skipAutoConnect?: boolean,
    ): Promise<ServerUpdateResult> => {
      if (skipAutoConnect)
        return updateServer(originalServerName, formData, true);
      const refused = (): ServerUpdateResult => {
        notifySignInPending(signInServer(originalServerName));
        return { ok: false, serverName: originalServerName };
      };
      const pending = getPendingSignIn(signInServer(originalServerName));
      if (pending && pending.phase !== "connecting") return refused();
      const serverName = formData.name.trim() || originalServerName;
      return withSignIn(
        {
          ...signInServer(serverName),
          serverId: tryResolveProjectServer(originalServerName)?.serverId,
          replacesConnect: true,
          restart: () => {},
          onAbandoned: (reason) => handleSignInAbandoned(serverName, reason),
        },
        refused,
        (signIn) => updateServer(originalServerName, formData, false, signIn),
      );
    },
    [handleSignInAbandoned, signInServer, updateServer],
  );

  return {
    activeProject,
    effectiveServers,
    projectServers: effectiveServers,
    displayServerConfigs,
    connectedOrConnectingServerConfigs,
    selectedServerEntry: effectiveServers[appState.selectedServer],
    selectedMCPConfig: effectiveServers[appState.selectedServer]?.config,
    selectedMCPConfigs: appState.selectedMultipleServers
      .map((name) => effectiveServers[name])
      .filter(Boolean),
    selectedMCPConfigsMap: appState.selectedMultipleServers.reduce(
      (acc, name) => {
        if (effectiveServers[name]) {
          acc[name] = effectiveServers[name].config;
        }
        return acc;
      },
      {} as Record<string, MCPServerConfig>,
    ),
    isMultiSelectMode: appState.isMultiSelectMode,
    handleConnect,
    handleDisconnect,
    handleRuntimeDisconnect,
    clearAutoOAuthEscalation,
    handleReconnect,
    reconnectServerWithResult,
    connectServerWithResult,
    reconnectServerForClientSwitch,
    ensureServersReady,
    signInToMock,
    syncAgentStatus,
    handleUpdate,
    handleRemoveServer,
    setSelectedServer,
    setSelectedMCPConfigs,
    toggleMultiSelectMode,
    toggleServerSelection,
    getValidAccessToken,
    setSelectedMultipleServersToAllServers,
    saveServerConfigWithoutConnecting,
    handleConnectWithTokensFromOAuthFlow,
    handleRefreshTokensFromOAuthFlow,
    persistRuntimeServerToProjectIfNeeded,
    ensureHostedServerIdsForNames,
    isConnectionPreflightPending:
      isClientConfigSyncPending || Boolean(getProjectNotProvisionedError()),
  };
}
