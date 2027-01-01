import {
  withConnectFailure,
  type ConnectAttempt,
} from "../../utils/connect-failure.js";
import {
  registerInputAnswerResolver,
  registerInputAnswerConnection,
  type InputAnswerResolver,
} from "../../services/evals/input-answers.js";
import type { chatPreparationRequest } from "../../services/chat-turn/resolve-chat-turn.js";
import { bindWarmApprovalConnection } from "../../utils/harness/warm-approval-binding";
import { setManagerResourceSnapshots, setManagerResourceHostConfig, type ManagerResourceSnapshot } from "../../utils/mcp-connections";
import { taskOwnerScope } from "../../../shared/task-owner.js";
import {
  setManagerTaskOwnerScope,
  setManagerOrganization,
} from "../../utils/mcp-connections.js";
import { nameServerRefusal } from "../../utils/server-refusal.js";
import {
  hasDirectAccount,
  isHostedProxied,
  isSharedProxyConnection,
  pointAtSharedProxy,
} from "../../utils/shared-sign-in-proxy.js";
import {
  serverCheckScope,
  withServerCheckSignal,
} from "../../utils/server-check-scope.js";
import {
  connectionKey,
  markAuthRefreshDeclined,
  type McpToolConnection,
  type ConnectionsByServerId,
} from "@mcpjam/sdk";
import {
  connectionLabels,
  type AuthorizedOAuthConnection,
} from "../../../shared/oauth-connections.js";
import {
  setManagerAuthorizedCredentials,
  setManagerConnections,
  setManagerServerLabels,
} from "../../utils/mcp-connections.js";
import {
  accountSetGroup,
  SAVED_ACCOUNT_UNAVAILABLE,
  type ConnectionIdSets,
} from "../../utils/oauth-account-sets.js";
import {
  recordConnectionEffectiveAuth,
  stampAuthChallenge,
  withStampedAuthChallenge,
} from "../../utils/connection-effective-auth.js";
import { z } from "zod";
import type { WebConversationState } from "./web-conversation-state.js";
import type { Context } from "hono";
import {
  MCPClientManager,
  extractAuthChallenge,
  isKnownProtocolVersion,
  isStatelessProtocolVersion,
  withSkillsExtensionCapability,
  type McpProtocolVersion,
} from "@mcpjam/sdk";
import type {
  ConfidentialCimdProvider,
  ElicitationCallback,
  HttpExchangeLogger,
  HttpServerConfig,
  MCPServerConfig,
  MrtrInputCollector,
  RpcLogger,
  UnauthorizedRefreshHandler,
  XaaEnterprisePolicy,
} from "@mcpjam/sdk";
import { withMrtrCollectorSupport } from "./managed-mrtr-support.js";
import { HOSTED_MODE, WEB_CALL_TIMEOUT_MS } from "../../config.js";
import { observeConnectionFetch } from "../../services/connection-failure-context.js";
import { reportToolProgress } from "../../services/chat-turn/tool-notifications.js";
import { hostedFeatureObserver } from "../../services/server-canvas/observation-recorders.js";
import {
  hostedMcpBackpressureFetch,
  swarmMcpTrafficByManager,
  swarmQueueBudgetMs,
  type SwarmMcpTrafficScope,
} from "../../utils/mcp-backpressure.js";
import { hostedMcpBaseFetch } from "../../utils/hosted-mcp-base-fetch.js";
import {
  deliveredConnection,
  registerStoredHeaders,
  withoutAuthorization,
} from "../../utils/delivered-oauth-credential.js";
import { BlockedEgressTargetError } from "../../utils/hosted-egress-guard.js";
import { HOSTED_TASK_BATCH_MAX as HOSTED_TASK_BATCH_MAX_SHARED } from "../../../shared/hosted-tasks.js";
import { CREDENTIAL_EXPORT_SETTING_HINT } from "../../../shared/credential-export-setting.js";
import {
  attachHostedRpcLogs,
  createHostedRpcLogCollector,
} from "./hosted-rpc-logs.js";
import { projectHostedSuccessLogs } from "../../utils/hosted-connect-failure.js";
import { projectHostedRouteFailure } from "../../utils/hosted-route-failure.js";
import { INSPECTOR_MCP_RETRY_POLICY } from "../../utils/mcp-retry-policy.js";
import { negotiationTelemetryLogger } from "../../utils/negotiation-telemetry.js";
import { setRequestLogContext } from "../../utils/request-logger.js";
import { logger } from "../../utils/logger.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  applyHostConformanceKnobs,
  applyHostParamMirroring,
  conformanceKnobsFromMcpProfile,
  mirrorToolParamHeadersFromMcpProfile,
  parseXaaPolicyValue,
  resolveEffectiveAuthMethod,
  withXaaExtensionCapability,
  xaaPolicyFromMcpProfile,
  xaaPolicyRequiresConfiguration,
} from "../../utils/effective-auth.js";
import {
  buildHostConnectionPins,
  hostClientCapabilities,
} from "../../services/host-connection-pins.js";
import type { EffectiveAuthMethod } from "../../utils/effective-auth.js";
import { fetchScenarioRuntimeConfig } from "../../utils/scenario-runtime-config.js";
import {
  authorizeBatchLocal,
  resolveLocalStdioServerConfig,
} from "../../utils/local-server-resolver.js";
import {
  uploadedAccountRecoveries,
  type UploadedAccountFlag,
} from "../../utils/uploaded-account-recovery.js";
import { canColocatePluginStdio } from "../../services/plugins/computer-stdio.js";
import {
  resolvePluginStdioHttpTarget,
  type PluginStdioHttpTarget,
} from "../../services/plugins/hosted-stdio-connect.js";
import type { ExecutionScope } from "../../utils/execution-scope.js";
import type { RequestLogContext } from "../../utils/log-events.js";
import {
  type InternalLogContext,
  mapInternalToRequestContext,
} from "../../utils/internal-log-context.js";
import {
  ErrorCode,
  WebRouteError,
  webError,
  parseErrorMessage,
  mapRuntimeError,
  mapTargetServerError,
  webErrorFromRoute,
  assertBearerToken,
  readJsonBody,
  parseWithSchema,
} from "./errors.js";
import { mapWebBoundaryError } from "./boundary-error.js";
import {
  buildHostedOAuthUnauthorizedHandler,
  refreshHostedOAuthAccessTokenWithLocalFallback,
  isCredentialRefusalError,
} from "../../utils/hosted-oauth-refresh.js";
import {
  bindCredentialHeaders,
  bindingForAuthorizedHeaders,
  credentialOrigin,
  type CredentialHeaderBinding,
} from "../../utils/credential-header-binding.js";
import {
  fetchRuntimeServerSecrets,
  fetchServerClientSecret,
} from "../../utils/server-secrets.js";
import {
  buildXaaMintArgs,
  mintXaaAccessToken,
  resolveXaaConnectRegistrationMode,
  resolveXaaIssuer,
} from "../../services/xaa-mint.js";
import {
  reportXaaMintFailure,
  toXaaConnectFailure,
} from "../../services/xaa-connect-error.js";
import { getConfidentialCimdProviderForOrg } from "../../services/xaa-confidential-cimd.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { exchangedBearerResolver } from "../../utils/exchanged-bearer.js";
import { getRequestLocal } from "../../middleware/request-local.js";
import {
  isOrgBoundCredential,
  orgBoundActingAs,
  usableExchangedBearer,
} from "../../utils/org-bound-credential.js";
import { carryMockTransport, dialMockOr, type MockAuthorizeEntry, type MockDial } from "../../utils/mock-servers.js";
import type { MockRunBinding } from "../../services/mock/registry.js";
import { bindJourneyReferenceServer, usesJourneyReferenceAddress } from "../../services/evals/journey-reference-server.js";
import { observeMockAnswered } from "../../services/mock/answer-marks.js";
import {
  deliveryContractHeaders,
  hostedCredentialDeliveryHeaders,
  requireServiceCredential,
  WORKOS_API_KEY_FEATURE,
} from "../../services/service-credential.js";
import { bearerNow, type RunBearer } from "../../utils/run-bearer.js";
import { answeredPluginForms } from "../../services/plugin-host/form-setup.js";
import { evalPluginForms } from "../../services/evals/eval-plugin-forms.js";

// ── Zod Schemas ──────────────────────────────────────────────────────

const clientCapabilitiesSchema = z.record(z.string(), z.unknown());
const clientInfoBatchSchema = z
  .object({
    name: z.string().min(1).optional(),
    version: z.string().min(1).optional(),
  })
  .passthrough()
  .optional();
const supportedProtocolVersionsBatchSchema = z
  .array(z.string().min(1))
  .optional();
const mcpProtocolVersionEnum = z.enum([
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
]);

function hasNonEmptyStringRecord(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value as Record<string, unknown>).some(
      ([, recordValue]) => typeof recordValue === "string",
    )
  );
}

// Per-server `mcpProtocolVersion` map. Map entries are validated against
// the wire-mode enum so a typo in one server's pin doesn't tank the whole
// batch — Zod returns the typed enum union, and the route handler can
// still defensively re-check via `isKnownProtocolVersion` before passing
// to the SDK factory.
export const mcpProtocolVersionsByServerIdSchema = z
  .record(z.string().min(1), mcpProtocolVersionEnum)
  .optional();

/**
 * The client-conformance knobs as they travel on the wire.
 *
 * ONE declaration, spread into every hosted route schema that builds a
 * connection out of the request body. Zod strips what it does not declare, so
 * a schema missing one of these does not fail — it silently runs the session
 * as a fully conforming client, which is indistinguishable from the host
 * having no opinion at all. That has now shipped three times (mirroring, then
 * cancellation, then both `toolListChanged` halves): a knob the client
 * computed correctly and a route schema quietly ate.
 *
 * Only the non-default value is ever sent, so an absent field means the
 * conforming behavior and a host with no opinion sends nothing.
 *
 * Spread this rather than re-declaring the fields: a new knob reaches every
 * body-built surface by being added HERE, once.
 */
export const conformanceKnobWireShape = {
  // SEP-2243 `Mcp-Param-*` mirroring, from
  // `hostConfig.mcpProfile.toolParamHeaderMirroring`. Only `false` is ever
  // sent: `"mirror"` is the SDK's no-field default.
  mirrorToolParamHeaders: z.boolean().optional(),
  // `mcpProfile.paginationTraversal` / `.mrtrSupport`.
  firstPageOnly: z.boolean().optional(),
  supportsMrtr: z.boolean().optional(),
  // `mcpProfile.toolListChanged.listens` / `.refetches`, as the two
  // suppression switches the SDK reads.
  suppressListenChannel: z.boolean().optional(),
  dropToolListChanged: z.boolean().optional(),
  // `mcpProfile.toolCallCancellation`, per era. Carried as a record because
  // the era that governs is only known once the connection negotiates:
  // `extractMcpInitializeOptions` keeps the `false` leaves and the SDK picks
  // between them after the handshake.
  toolCallCancellation: z
    .object({
      legacy: z.boolean().optional(),
      modern: z.boolean().optional(),
    })
    .optional(),
} as const;

export const projectServerSchema = z.object({
  projectId: z.string().min(1),
  serverId: z.string().min(1),
  serverName: z.string().min(1).optional(),
  clientCapabilities: clientCapabilitiesSchema.optional(),
  oauthAccessToken: z.string().optional(),
  accessScope: z.enum(["project_member", "chat_v2"]).optional(),
  // Callers identify scenarios by `scenarioId` (resolved via
  // /web/scenario/redeem) plus the backend-owned `accessVersion`. The
  // link token is consumed only at redemption; no read-path callsite
  // accepts it.
  scenarioId: z.string().min(1).optional(),
  accessVersion: z.number().int().nonnegative().optional(),
  // mcpProfile.initialize pins, resolved client-side from
  // `hostConfig.mcpProfile.initialize.*` and forwarded on every hosted
  // route call. Declared here (rather than per-route) so Zod doesn't
  // strip them — the inspector client now ALWAYS includes them on
  // /validate, /check-oauth, /doctor, /tools/*, /resources/*, /prompts/*
  // when the active hostConfig has a profile pinned. `passthrough()` on
  // clientInfo so forward-compat MCP spec additions (e.g. `title`,
  // future fields) survive to `toHttpConfig` without a schema bump.
  clientInfo: z
    .object({
      name: z.string().min(1).optional(),
      version: z.string().min(1).optional(),
    })
    .passthrough()
    .optional(),
  supportedProtocolVersions: z.array(z.string().min(1)).optional(),
  // Per-server pinned MCP protocol version. Resolved client-side from
  // `hostConfig.mcpProfile.mcpProtocolVersion` + per-server override.
  // Membership-gated via `MCP_PROTOCOL_VERSIONS` (mirror of the SDK +
  // backend constant); typo values are rejected at this trust boundary
  // and never reach the SDK's open-routing predicate. Absent means
  // "use SDK default (negotiates at request time)".
  mcpProtocolVersion: mcpProtocolVersionEnum.optional(),
  ...conformanceKnobWireShape,
  // Host enterprise-managed authorization policy, resolved client-side from
  // `hostConfig.mcpProfile.extensions`. Declared here (like the pins above)
  // so the wire contract documents it, but VALIDATED by
  // `parseXaaPolicyValue` from the pre-parse raw body in
  // `createManualHostedConnection` — enforcement must never be silently
  // stripped by a route schema that forgot to declare it (fail-open), and
  // the strict gate 409s with the standard xaa_policy_invalid shape rather
  // than a generic Zod 400.
  xaaPolicy: z.unknown().optional(),
});

export const toolsListSchema = projectServerSchema.extend({
  modelId: z.string().optional(),
  cursor: z.string().optional(),
});

// Legacy (2025-11-25) task augmentation: the concrete `{ttl?}` shape, not a
// free-form record — this is a write path that reaches the MCP server verbatim.
export const taskOptionsSchema = z
  .object({ ttl: z.number().int().positive().optional() })
  .strict();

export const toolsExecuteSchema = projectServerSchema
  .extend({
    toolName: z.string().min(1),
    parameters: z.record(z.string(), z.unknown()).default({}),
    // Makes a retried write to a mock's records apply once (1 to 256 characters).
    operationKey: z.string().min(1).max(256).optional(),
    taskOptions: taskOptionsSchema.optional(),
    // Extension wire: the client only declares that a task response is
    // acceptable; the server decides whether to create one.
    allowTaskResult: z.boolean().optional(),
  })
  // The two are mutually exclusive wires: `taskOptions` is the 2025-11-25
  // `params.task` opt-in, `allowTaskResult` the SEP-2663 per-request
  // declaration. Sending both means the caller does not know which wire it is
  // on, so reject it at the edge instead of guessing.
  .refine((body) => !(body.taskOptions && body.allowTaskResult), {
    message:
      "taskOptions (2025-11-25) and allowTaskResult (io.modelcontextprotocol/tasks) are different wires; send at most one",
    path: ["allowTaskResult"],
  });

export { HOSTED_TASK_BATCH_MAX } from "../../../shared/hosted-tasks.js";

const taskTargetSchema = projectServerSchema.extend({
  connectionId: z
    .string()
    .min(1)
    .max(2000)
    .regex(/^[^\u0000]+$/)
    .optional(),
  wire: z.enum(["legacy", "extension"]).optional(),
  ownerScope: z.string().min(1).max(2048).optional(),
  sourceExecutions: z.record(z.string().min(1).max(512), z.string().min(1).max(512)).optional(),
});

export const taskGetSchema = taskTargetSchema.extend({
  taskId: z.string().min(1),
});

export const taskGetBatchSchema = taskTargetSchema.extend({
  taskIds: z.array(z.string().min(1)).min(1).max(HOSTED_TASK_BATCH_MAX_SHARED),
});

export const taskListSchema = taskTargetSchema.extend({
  cursor: z.string().optional(),
});

export const taskUpdateSchema = taskTargetSchema.extend({
  taskId: z.string().min(1),
  inputResponses: z.record(z.string(), z.unknown()),
});

export const taskCapabilitiesSchema = taskTargetSchema;

export const resourcesListSchema = projectServerSchema.extend({
  cursor: z.string().optional(),
});

export const resourcesReadSchema = projectServerSchema.extend({
  uri: z.string().min(1),
});

/**
 * Skills over MCP (SEP-2640). The skill URI is the IDENTITY, so it is required
 * wherever one skill is addressed — a name would not be unique.
 */
export const serverSkillsListSchema = projectServerSchema;

export const serverSkillsGetSchema = projectServerSchema.extend({
  uri: z.string().min(1),
});

export const serverSkillsReadFileSchema = projectServerSchema.extend({
  skillUri: z.string().min(1),
  resourceUri: z.string().min(1),
});

export const promptsListSchema = projectServerSchema.extend({
  cursor: z.string().optional(),
});

/** The batch counterpart of `projectServerSchema`: one request, several servers. */
export const projectServerBatchSchema = z.object({
  projectId: z.string().min(1),
  serverIds: z.array(z.string().min(1)).min(1),
  serverNames: z.array(z.string().min(1)).optional(),
  clientCapabilities: clientCapabilitiesSchema.optional(),
  // mcpProfile.initialize pins, threaded from the active host profile so
  // multi-server prompts list connects honor the same protocol pins as
  // single-server calls. `clientInfo` and `supportedProtocolVersions` are
  // host-level (uniform per batch). `mcpProtocolVersionsByServerId` is
  // per-server so different servers in the batch can be on different
  // wire modes (e.g. one pinned to 2026-07-28 stateless, others on
  // legacy 2025-11-25 negotiation).
  clientInfo: clientInfoBatchSchema,
  supportedProtocolVersions: supportedProtocolVersionsBatchSchema,
  mcpProtocolVersionsByServerId: mcpProtocolVersionsByServerIdSchema,
  oauthTokens: z.record(z.string(), z.string()).optional(),
  accessScope: z.enum(["project_member", "chat_v2"]).optional(),
  // See projectServerSchema — scenario identity is `scenarioId` + `accessVersion`.
  scenarioId: z.string().min(1).optional(),
  accessVersion: z.number().int().nonnegative().optional(),
});

export const promptsListMultiSchema = projectServerBatchSchema;

export const toolsListMultiSchema = projectServerBatchSchema.extend({
  modelId: z.string().optional(),
});

export const promptsGetSchema = projectServerSchema.extend({
  promptName: z.string().min(1),
  arguments: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

export const hostedChatSchema = z
  .object({
    harnessStartupRequestId: z.string().uuid().optional(),
    projectId: z.string().min(1),
    selectedServerIds: z.array(z.string().min(1)),
    selectedServerNames: z.array(z.string().min(1)).optional(),
    clientCapabilities: clientCapabilitiesSchema.optional(),
    /**
     * Client's hosted-elicitation protocol version. Absent ⇒ the client cannot
     * render an elicitation prompt, so the server must not register the
     * callback (and therefore must not advertise the capability).
     *
     * This handshake exists because catalog hosts ALREADY declare
     * `elicitation`: without it, deploying server support would make every
     * stale browser bundle hang for a full TTL on any server that elicits.
     * Bump only if the wire contract changes incompatibly.
     *
     * Accepts ANY non-negative integer, not `literal(1)`: a newer client
     * advertising v2 against this older server must degrade to
     * elicitation-disabled, not 400 the entire chat request. The exact-version
     * check lives in `resolveElicitationGate`, which is what actually decides
     * whether to honor it.
     */
    hostedElicitationVersion: z.number().int().nonnegative().optional(),
    chatSessionId: z.string().min(1).optional(),
    surface: z.enum(["preview", "share_link"]).optional(),
    oauthTokens: z.record(z.string(), z.string()).optional(),
    accessScope: z.enum(["project_member", "chat_v2"]).optional(),
    // See projectServerSchema — scenario identity is `scenarioId` + `accessVersion`.
    scenarioId: z.string().min(1).optional(),
    accessVersion: z.number().int().nonnegative().optional(),
    /**
     * Optimistic-concurrency baseline for a resumed history thread: the session
     * version the client believes it is continuing from. Validated here rather
     * than forwarded raw, so a malformed value is a 400 at this boundary
     * instead of an arg-validation failure deep inside the ingest action.
     */
    expectedVersion: z.number().int().nonnegative().optional(),
    /**
     * Sent by a Playground COMPARE column. Every column runs the same host at
     * the same time, so a harness column cannot share the member's one personal
     * computer without overwriting its siblings' files; the server gives each
     * column its own conversation's disposable box instead. Only ever read as a
     * request for MORE isolation, so it needs no authority of its own.
     */
    comparePane: z.boolean().optional(),
  })
  .passthrough();

// ── Helpers ──────────────────────────────────────────────────────────

export function buildSingleServerOAuthTokens(serverId: string, token?: string) {
  return token ? { [serverId]: token } : undefined;
}

/**
 * The name to show the user for a server: the one the caller passed, else the
 * one the backend stored, else its id. A swarm run pins only server ids, so
 * without the stored name its sign-in failures named the server by its id.
 */
function displayNameForServer(
  serverId: string,
  serverNamesById: Record<string, string> | undefined,
  serverConfig: { name?: unknown } | undefined,
): string {
  const stored =
    typeof serverConfig?.name === "string" ? serverConfig.name.trim() : "";
  return serverNamesById?.[serverId] ?? (stored || serverId);
}

export function buildServerNamesById(
  serverIds: string[],
  serverNames?: readonly string[],
): Record<string, string> | undefined {
  if (!Array.isArray(serverNames) || serverNames.length === 0) {
    return undefined;
  }

  const entries = serverIds.flatMap((serverId, index) => {
    const serverName = serverNames[index];
    if (typeof serverName !== "string") {
      return [];
    }

    const trimmedServerName = serverName.trim();
    if (!trimmedServerName) {
      return [];
    }

    return [[serverId, trimmedServerName] as const];
  });

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

// ── Authorization ────────────────────────────────────────────────────

export type ConvexAuthorizeResponse = {
  authorized: boolean;
  role: "owner" | "admin" | "member";
  accessLevel: "project_member" | "shared_chat";
  oauthAccessToken?: string | null;
  oauthCredentialId?: string;
  oauthCredentialAuthorizedAt?: number;
  oauthConnections?: AuthorizedOAuthConnection[];
  /** The single-server route sends it too; see `ConvexOAuthUnavailableReason`. */
  oauthUnavailableReason?: ConvexOAuthUnavailableReason;
  oauthDelivery?: "hosted_proxy";
  permissions: {
    chatOnly: boolean;
  };
  serverConfig: {
    credentialConfigurationId?: string;
    updatedAt?: number;
    // The server's stored display name. Absent on older backends; a caller's
    // own `serverNames` still win (see `displayNameForServer`).
    name?: string;
    transportType: "stdio" | "http";
    pluginComponent?: true;
    journeyReferenceVersion?: string;
    url?: string;
    // Declared wire transport from a plugin manifest (parser `httpVariant`),
    // once the backend persists + serves it. Absent on every ordinary row
    // and on older backends — absence means "no declaration", never a
    // default.
    httpVariant?: "streamable-http" | "sse";
    headers?: Record<string, string>;
    hasHeaders?: boolean;
    useOAuth?: boolean;
    oauthProtocolMode?: string;
    oauthProtocolVersion?: string;
    // Cross-App Access (XAA) discriminator + non-secret config, surfaced by the
    // hosted authorize endpoint. The confidential client secret + token endpoint
    // are resolved separately at mint time via the hardened reveal-secret path.
    useXaa?: boolean;
    oauthScopes?: string[];
    xaaSubject?: string;
    xaaEmail?: string;
    xaaAuthzIssuer?: string;
    xaaAllowPathScopedIssuer?: boolean;
    // Backend-resolved identity failure: a LEGACY partial per-server
    // override (one member stored) can't resolve an atomic identity, so the
    // backend omits BOTH identity fields and sends this actionable,
    // value-free message instead. The mint must fail with it — never
    // silently fall back to the demo identity.
    xaaIdentityError?: string;
    // Which IdP mints the XAA assertion — on the wire from the backend
    // projection; needed by the C2 effective-auth resolver's `auto` branch.
    authServerMode?: "mcpjam" | "own";
    // Unified canonical auth fields (the booleans above are their derived
    // compat mirrors). Absent on legacy rows.
    authMethod?: "auto" | "oauth" | "xaa" | "bearer" | "none";
    registrationMode?: "auto" | "preregistered" | "cimd" | "dcr";
    xaaClientAuth?: "none" | "private_key_jwt";
    /** Present for a mock server's id: dial it in process, whatever its address says. */
    mock?: MockAuthorizeEntry;
  };
  internalLogContext?: InternalLogContext;
};

export type ClientSafeAuthorizeResponse = Omit<
  ConvexAuthorizeResponse,
  "internalLogContext"
>;

type AuthorizedServerConfigHolder = {
  serverConfig: ConvexAuthorizeResponse["serverConfig"];
  /** For a mock's id, the grant. */
  oauthAccessToken?: string | null;
};

export type ConvexBatchAuthorizeFailure = {
  serverName?: string;
  ok: false;
  status: number;
  code: string;
  message: string;
  refusalReason?: string;
};

/**
 * Why there is no `oauthAccessToken`, when the reason is actionable rather
 * than "nothing stored". Mirrored by hand from the backend
 * (`BatchAuthorizeSuccess.oauthUnavailableReason` in convex/http.ts); absent
 * on older backends, which is why every read treats absence as "no idea".
 *
 * Each member has its own branch in PASS 1 below. A reason with no branch
 * falls through to the explicit-OAuth refusal and tells the user to complete
 * an OAuth flow, which is wrong for every reason here except the credential
 * that really was cleared — so widening this union without widening that
 * dispatch is a silent regression.
 */
export type ConvexOAuthUnavailableReason =
  | "account_choice_required"
  /** The token expired and the authorization server issued no refresh token. */
  | "refresh_token_unavailable"
  /** The authorization server rejected the refresh, so the backend cleared the credential. */
  | "refresh_token_invalid"
  /** The credential is fine; only this machine can reach its authorization server. */
  | "private_authorization_server"
  /** The credential is fine; the authorization server never answered usably. */
  | "authorization_server_unreachable"
  /** Another refresh holds the lease. Retry after `oauthRetryAfterMs`. */
  | "refresh_in_progress"
  /**
   * The server's URL was repointed, so the backend refuses to hand a
   * credential bound to the old destination to the new one.
   */
  | "credential_origin_mismatch"
  /**
   * The organization keeps saved credentials inside MCPJam-hosted
   * connections, and this connect would deliver the token elsewhere. The
   * token is intact; authorizing again does not change the policy.
   */
  | "credential_export_denied";

export type ConvexBatchAuthorizeSuccess = {
  ok: true;
  role: "owner" | "admin" | "member";
  accessLevel: "project_member" | "shared_chat";
  oauthAccessToken?: string | null;
  oauthCredentialId?: string;
  oauthCredentialAuthorizedAt?: number;
  oauthConnections?: AuthorizedOAuthConnection[];
  /** How the backend answered `connectionIdSets`; see `oauth-account-sets.ts`. */
  oauthAccountSet?: "applied";
  oauthUnavailableReason?: ConvexOAuthUnavailableReason;
  /**
   * Which rule withheld the token, sent with `credential_export_denied`.
   * `hostedOnlyAccount` is the account's own rule, which no organization
   * admin can change.
   */
  oauthUnavailablePolicy?: "credentialExportPolicy" | "hostedOnlyAccount";
  /** With `hostedOnlyAccount`: which part of the account's rule, and its sentence. */
  oauthUnavailableCause?: string;
  oauthUnavailableMessage?: string;
  /**
   * How long to wait before retrying, when the reason is transient. Sent with
   * `refresh_in_progress` — the lease the other refresh holds expires after
   * roughly this long.
   */
  oauthRetryAfterMs?: number | null;
  /** Origins `oauthAccessToken` may be sent to; absent from older backends. */
  oauthBoundOrigins?: string[];
  /** Set when `oauthAccessToken` is a shared or uploaded account's. */
  oauthAccountKind?: "shared" | "uploaded";
  /** Set for an uploaded account, including one on a shared server. */
  oauthAccountUploaded?: boolean;
  /** Set when the token stays in MCPJam; see `shared-sign-in-proxy.ts`. */
  oauthDelivery?: "hosted_proxy";
  permissions: {
    chatOnly: boolean;
  };
  serverConfig: Omit<
    ConvexAuthorizeResponse,
    "internalLogContext"
  >["serverConfig"];
  internalLogContext?: InternalLogContext;
};

export type ConvexBatchAuthorizeResult =
  ConvexBatchAuthorizeFailure | ConvexBatchAuthorizeSuccess;

export type ConvexBatchAuthorizeResponse = {
  organizationId?: string | null;
  isAnonymous?: boolean;
  results: Record<string, ConvexBatchAuthorizeResult>;
};

// Defense-in-depth: hosted /web/authorize-batch is contractually meant to
// return an HTTP-only `serverConfig` — Convex strips command/args/env via
// `normalizeAuthorizeResult`. If a backend regression ever lets those fields
// through, we drop them here so they can never reach the hosted client or be
// fed into a transport. Local mode uses /web/authorize-batch-local instead,
// which is allowed to carry STDIO fields and goes through a different code
// path (`local-server-resolver.ts`).
const STDIO_ONLY_FIELDS = ["command", "args", "env"] as const;
function stripStdioFieldsFromHostedConfig<
  T extends { serverConfig?: Record<string, unknown> },
>(holder: T): T {
  const cfg = holder.serverConfig;
  if (!cfg || typeof cfg !== "object") return holder;
  let cleaned: Record<string, unknown> | undefined;
  for (const field of STDIO_ONLY_FIELDS) {
    if (field in cfg) {
      if (!cleaned) cleaned = { ...cfg };
      delete cleaned[field];
    }
  }
  if (!cleaned) return holder;
  return { ...holder, serverConfig: cleaned };
}

/**
 * Build the auth headers used by Inspector → Convex `/web/*` calls.
 *
 * - For session/guest JWTs (the default): forward the caller's bearer
 *   verbatim. Convex sees the same identity it always has.
 * - For org-bound credentials (`isOrgBoundCredential`: WorkOS API keys and
 *   auth.md agents): exchange
 *   the bearer for `INSPECTOR_SERVICE_TOKEN` and add
 *   `x-mcpjam-acting-as: <workosUserId>` (the user's Convex `externalId`)
 *   plus `x-mcpjam-acting-in-org: <mcpjamOrganizationId>` (the org the key
 *   is bound to). Convex never sees the `sk_` value — Inspector is the
 *   trust boundary that validated it once via WorkOS and now vouches for
 *   the resolved user, scoped to the key's organization. The backend
 *   `requestIdentity` resolver requires BOTH headers and re-checks that the
 *   user is a member of that org.
 *
 * Keeping this in one helper so every `/web/*` callsite picks up the
 * same exchange (currently `authorizeServer` and `authorizeBatch` in
 * this file). Other Convex-forwarding helpers under `server/utils/*`
 * (e.g. `chat-history.ts`, `hosted-oauth-refresh.ts`,
 * `local-server-resolver.ts`) are NOT on the `/api/v1/*` path today
 * and stay on the original-bearer path until they're either reached
 * by an API key request or refactored to receive Context.
 */
/**
 * The caller-identity inputs the authorize/manager helpers actually consume,
 * decoupled from Hono so background workers (scheduled evals) can call them
 * without faking a route context. Routes build one via
 * {@link callerContextFromHono}; workers pass explicit values (or the empty
 * object, which behaves exactly like a plain-JWT caller — locked by
 * `caller-context.test.ts`).
 */
export interface ManagerCallerContext {
  /** An org-bound credential switches to the service-token + acting-as exchange. */
  authMethod?: string;
  /** WorkOS user id (Convex `externalId`) for the delegated exchange. */
  workosUserId?: string;
  /** Convex organization id scope for the delegated exchange. */
  mcpjamOrganizationId?: string;
  /**
   * The backend's token for an exchanged `sk_` key,
   * and when it expires. Sent instead of acting-as while it has 30 s left
   * (`usableExchangedBearer`). Callers synthesized for harness routes have
   * none and keep acting-as.
   */
  exchangedBearer?: string;
  exchangedBearerExpiresAt?: number;
  /** Sink for backend-attributed request log context; absent ⇒ no-op. */
  setLogContext?: (partial: Partial<RequestLogContext>) => void;
  /** Read-back of the same log context (authenticatedUserId); absent ⇒ null. */
  getLogContext?: () => RequestLogContext | undefined;
}

/** Adapt a live Hono request context to {@link ManagerCallerContext}. */
export function callerContextFromHono(c: Context): ManagerCallerContext {
  return {
    authMethod: c.get("authMethod") as string | undefined,
    workosUserId: c.get("workosUserId") as string | undefined,
    mcpjamOrganizationId: c.get("mcpjamOrganizationId") as string | undefined,
    exchangedBearer: getRequestLocal(c, "exchangedConvexBearer")?.token,
    exchangedBearerExpiresAt: getRequestLocal(c, "exchangedConvexBearer")
      ?.expiresAt,
    setLogContext: (partial) => setRequestLogContext(c, partial),
    getLogContext: () => c.var.requestLogContext,
  };
}

/**
 * Headers for a call from this server to the backend. In hosted mode they
 * also carry the service token that marks a credential request as managed
 * delivery (see {@link hostedCredentialDeliveryHeaders}). No caller passes
 * the backend's tokens on to its own client, so every call carries it.
 */
export function buildConvexAuthHeaders(
  caller: ManagerCallerContext,
  originalBearer: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...hostedCredentialDeliveryHeaders(HOSTED_MODE),
    ...deliveryContractHeaders(HOSTED_MODE),
  };
  const exchangedBearer = isOrgBoundCredential(caller.authMethod)
    ? usableExchangedBearer(caller)
    : undefined;
  if (exchangedBearer) {
    headers["Authorization"] = `Bearer ${exchangedBearer}`;
    return headers;
  }
  if (isOrgBoundCredential(caller.authMethod)) {
    const serviceToken = requireServiceCredential(WORKOS_API_KEY_FEATURE);
    // `acting-as` is the WorkOS user id (the user's Convex `externalId`),
    // NOT the Convex user `_id`: the backend resolves the delegated user by
    // externalId. Sending the Convex id here would 404 as UNKNOWN_DELEGATED_USER.
    const actingAs = caller.workosUserId;
    if (!actingAs) {
      throw new WebRouteError(
        500,
        ErrorCode.INTERNAL_ERROR,
        "Missing workosUserId for WorkOS API key auth exchange",
      );
    }
    const actingInOrg = caller.mcpjamOrganizationId;
    if (!actingInOrg) {
      throw new WebRouteError(
        500,
        ErrorCode.INTERNAL_ERROR,
        "Missing mcpjamOrganizationId for WorkOS API key auth exchange",
      );
    }
    headers["Authorization"] = `Bearer ${serviceToken}`;
    headers["x-mcpjam-acting-as"] = actingAs;
    headers["x-mcpjam-acting-in-org"] = actingInOrg;
    return headers;
  }
  headers["Authorization"] = `Bearer ${originalBearer}`;
  return headers;
}

type AuthorizeServerOptions = {
  connectionId?: string;
  connectionIds?: Record<string, string>;
  includeConnections?: boolean;
  accessScope?: "project_member" | "chat_v2";
  scenarioId?: string;
  accessVersion?: number;
  /** Ends the request, for a caller that stops waiting for the answer. */
  signal?: AbortSignal;
};

export async function authorizeServer(
  c: Context,
  bearerToken: string,
  projectId: string,
  serverId: string,
  options?: AuthorizeServerOptions,
): Promise<ClientSafeAuthorizeResponse> {
  return authorizeServerAs(
    {
      caller: callerContextFromHono(c),
      onLogContext: (log) => setRequestLogContext(c, log),
    },
    bearerToken,
    projectId,
    serverId,
    options,
  );
}

/**
 * `authorizeServer` for work that outlives its request, such as a readiness
 * run authorizing the reviewer account it connected: the caller as the
 * request named it, captured while the request existed.
 */
export async function authorizeServerAs(
  who: {
    caller: ManagerCallerContext;
    onLogContext?: (log: ReturnType<typeof mapInternalToRequestContext>) => void;
  },
  bearerToken: string,
  projectId: string,
  serverId: string,
  options?: AuthorizeServerOptions,
): Promise<ClientSafeAuthorizeResponse> {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  if (!convexUrl) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Server missing CONVEX_HTTP_URL configuration",
    );
  }

  let response: Response;
  try {
    response = await fetch(`${convexUrl}/web/authorize`, {
      method: "POST",
      headers: buildConvexAuthHeaders(who.caller, bearerToken),
      body: JSON.stringify({
        projectId,
        ...(options?.connectionId
          ? { connectionId: options.connectionId }
          : {}),
        ...(options?.connectionIds
          ? { connectionIds: options.connectionIds }
          : {}),
        ...(options?.includeConnections ? { includeConnections: true } : {}),
        serverId,
        ...(options?.accessScope ? { accessScope: options.accessScope } : {}),
        ...(options?.scenarioId ? { scenarioId: options.scenarioId } : {}),
        ...(typeof options?.accessVersion === "number"
          ? { accessVersion: options.accessVersion }
          : {}),
      }),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      `Failed to reach authorization service: ${parseErrorMessage(error)}`,
    );
  }

  let body: any = null;
  try {
    body = await response.json();
  } catch {
    // ignored
  }

  if (!response.ok) {
    const code =
      typeof body?.code === "string" ? body.code : ErrorCode.INTERNAL_ERROR;
    const message =
      typeof body?.message === "string"
        ? body.message
        : `Authorization failed (${response.status})`;
    throw new WebRouteError(response.status, code as ErrorCode, message, {
      serverId,
      ...(typeof body?.refusalReason === "string"
        ? { refusalReason: body.refusalReason }
        : {}),
    });
  }

  if (!body?.authorized || !body?.serverConfig) {
    throw new WebRouteError(
      403,
      ErrorCode.FORBIDDEN,
      "Authorization denied for server",
    );
  }

  const { internalLogContext, ...clientSafe } = body as ConvexAuthorizeResponse;
  if (internalLogContext) {
    who.onLogContext?.(mapInternalToRequestContext(internalLogContext));
  }
  return stripStdioFieldsFromHostedConfig(
    clientSafe,
  ) as ClientSafeAuthorizeResponse;
}

export async function authorizeBatch(
  caller: ManagerCallerContext,
  bearerToken: string,
  projectId: string,
  serverIds: string[],
  options?: {
    mockVersions?: Record<string, number>;
    pluginComputerRuntime?: boolean;
    connectionId?: string;
    connectionIds?: Record<string, string>;
    connectionIdSets?: ConnectionIdSets;
    includeConnections?: boolean;
    accessScope?: "project_member" | "chat_v2";
    scenarioId?: string;
    accessVersion?: number;
  },
): Promise<ConvexBatchAuthorizeResponse> {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  if (!convexUrl) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Server missing CONVEX_HTTP_URL configuration",
    );
  }

  let response: Response;
  try {
    response = await fetch(`${convexUrl}/web/authorize-batch`, {
      method: "POST",
      headers: buildConvexAuthHeaders(caller, bearerToken),
      body: JSON.stringify({
        projectId,
        ...(options?.connectionId
          ? { connectionId: options.connectionId }
          : {}),
        ...(options?.connectionIds
          ? { connectionIds: options.connectionIds }
          : {}),
        ...(options?.includeConnections ? { includeConnections: true } : {}),
        ...(options?.connectionIdSets
          ? { connectionIdSets: options.connectionIdSets }
          : {}),
        serverIds,
        ...(options?.mockVersions ? { mockVersions: options.mockVersions } : {}),
        ...(options?.accessScope ? { accessScope: options.accessScope } : {}),
        ...(options?.scenarioId ? { scenarioId: options.scenarioId } : {}),
        ...(typeof options?.accessVersion === "number"
          ? { accessVersion: options.accessVersion }
          : {}),
        // Skip Convex's hosted-mode HTTPS-only check on MCP server URLs
        // when this Inspector instance is running locally. Convex doesn't
        // open MCP server URLs itself (we do, from this Hono backend), so
        // an `http://localhost` URL is harmless metadata in that case.
        //
        // Convex only honors `localRuntime` when the request has no
        // browser Origin, so a hosted browser at app.mcpjam.com can't
        // smuggle it in to bypass the policy. The flag itself isn't
        // Inspector-specific — any non-browser caller can set it — see
        // the docstring on `normalizeAuthorizeResult` in
        // mcpjam-backend/convex/http.ts for the full rationale.
        ...(!HOSTED_MODE ? { localRuntime: true } : {}),
        ...(options?.pluginComputerRuntime === true && canColocatePluginStdio()
          ? { pluginComputerRuntime: true }
          : {}),
      }),
    });
  } catch (error) {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      `Failed to reach authorization service: ${parseErrorMessage(error)}`,
    );
  }

  let body: any = null;
  try {
    body = await response.json();
  } catch {
    // ignored
  }

  if (!response.ok) {
    const code =
      typeof body?.code === "string" ? body.code : ErrorCode.INTERNAL_ERROR;
    const message =
      typeof body?.message === "string"
        ? body.message
        : `Authorization failed (${response.status})`;
    throw new WebRouteError(response.status, code as ErrorCode, message);
  }

  if (!body?.results || typeof body.results !== "object") {
    // Convex answered successfully but violated its contract. Declare this
    // hop before the shared route mapper sees the unclassified 500.
    throw mapRuntimeError(
      new WebRouteError(
        500,
        ErrorCode.INTERNAL_ERROR,
        "Authorization response is missing batch results",
      ),
      { boundary: "mcpjam_internal" },
    );
  }

  const raw = body as ConvexBatchAuthorizeResponse;

  // Project-level fields (auth/user/org/project/accessLevel/surface) are
  // identical across batch results by construction — same Convex auth call,
  // same project. Take them from the first successful result.
  //
  // Per-server fields (serverId, serverTransport, scenarioId) are only well-
  // defined when the batch authorizes a single server. For multi-server
  // batches they would non-deterministically attribute to whichever server
  // iterated last, so we null them out at the request envelope; per-server
  // attribution belongs on per-server child events.
  const successful = Object.entries(raw.results).filter(
    (entry): entry is [string, ConvexBatchAuthorizeSuccess] => entry[1].ok,
  );
  // Use the first result that actually carries internalLogContext rather than
  // strictly successful[0]; during a backend rollout the field may be present
  // on some results and absent on others, and we'd rather log project
  // attribution than nothing.
  const sourceCtx = successful.find(([, r]) => r.internalLogContext)?.[1]
    .internalLogContext;
  if (sourceCtx) {
    const partial = mapInternalToRequestContext(sourceCtx);
    if (successful.length > 1) {
      partial.serverId = null;
      partial.serverTransport = null;
      partial.scenarioId = null;
    }
    caller.setLogContext?.(partial);
  }

  const strippedResults: Record<string, ConvexBatchAuthorizeResult> = {};
  for (const [serverId, result] of Object.entries(raw.results)) {
    if (result.ok) {
      const { internalLogContext: _omit, ...clientSafeResult } = result;
      strippedResults[serverId] = stripStdioFieldsFromHostedConfig(
        clientSafeResult,
      ) as ConvexBatchAuthorizeSuccess;
    } else {
      strippedResults[serverId] = result;
    }
  }
  return {
    organizationId:
      typeof raw.organizationId === "string" ? raw.organizationId : null,
    isAnonymous:
      typeof raw.isAnonymous === "boolean" ? raw.isAnonymous : undefined,
    results: strippedResults,
  };
}

const conversationAuthorization = z.object({
  ok: z.literal(true),
  conversationState: z.object({
    conversationId: z.string(),
    writable: z.boolean(),
    requireNativeToolDiscovery: z.boolean().optional(),
    executionBound: z.boolean().optional(),
  }),
});

/**
 * Project membership with no servers to authorize: the same backend
 * `resolveProjectAccess` verdict {@link authorizeBatch} applies, for a turn
 * that selected none (MJ-013). A refusal is rethrown with the backend's own
 * status and body, so it reads exactly like the batch path's
 * `403 Not a member of this project`.
 */
export async function authorizeProject(
  caller: ManagerCallerContext,
  bearerToken: string,
  projectId: string,
  conversationId?: string,
  chatPreparation?: ReturnType<typeof chatPreparationRequest>,
  signal?: AbortSignal,
): Promise<{
  preparedChatTurn?: unknown;
  /**
   * Only this combined answer can say the row `bind` would check for this
   * conversation is already bound.
   */
  conversationState?: WebConversationState & { executionBound?: boolean };
  chatEnvironments: boolean;
  chatPreparation: boolean;
  organizationId?: string;
  projectAccess?: { projectRole: "admin" | "editor" };
}> {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  if (!convexUrl) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Server missing CONVEX_HTTP_URL configuration",
    );
  }

  const checkConversation =
    Boolean(conversationId) && convexUrl.startsWith("https://");
  const prepareChat =
    Boolean(chatPreparation) && convexUrl.startsWith("https://");
  let response: Response;
  try {
    response = await fetch(`${convexUrl}/web/authorize-project`, {
      method: "POST",
      headers: buildConvexAuthHeaders(caller, bearerToken),
      body: JSON.stringify({
        projectId,
        ...(checkConversation ? { conversationId } : {}),
        ...(prepareChat ? { chatPreparation } : {}),
      }),
      ...(checkConversation || prepareChat ? { redirect: "error" as const } : {}),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(WEB_CALL_TIMEOUT_MS)])
        : AbortSignal.timeout(WEB_CALL_TIMEOUT_MS),
    });
  } catch (error) {
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      `Failed to reach authorization service: ${parseErrorMessage(error)}`,
    );
  }
  if (response.ok) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      // Older successful authorization responses need not advertise features.
      return { chatEnvironments: false, chatPreparation: false };
    }
    const projectRole =
      payload && typeof payload === "object" && "projectRole" in payload
        ? payload.projectRole
        : undefined;
    const policy = checkConversation
      ? conversationAuthorization.safeParse(payload)
      : undefined;
    return {
      ...(prepareChat && payload && typeof payload === "object" && "preparedChatTurn" in payload
        ? { preparedChatTurn: payload.preparedChatTurn }
        : {}),
      ...(policy?.success && policy.data.conversationState.conversationId === conversationId
        ? { conversationState: policy.data.conversationState }
        : {}),
      ...(payload && typeof payload === "object" && "organizationId" in payload &&
        typeof payload.organizationId === "string" ? { organizationId: payload.organizationId } : {}),
      chatPreparation:
        !!payload &&
        typeof payload === "object" &&
        "chatPreparationVersion" in payload &&
        payload.chatPreparationVersion === 1,
      ...(projectRole === "admin" || projectRole === "editor"
        ? { projectAccess: { projectRole } }
        : {}),
      chatEnvironments:
        !!payload &&
        typeof payload === "object" &&
        "chatEnvironmentVersion" in payload &&
        payload.chatEnvironmentVersion === 1,
    };
  }

  // A refusal with no JSON body still fails closed, with a generic message. A
  // backend that predates the route is one: its router answers 404 in plain
  // text, so guest chat stops until the backend half is deployed.
  const body = (await response.json().catch(() => null)) as {
    code?: unknown;
    message?: unknown;
  } | null;
  throw new WebRouteError(
    response.status,
    (typeof body?.code === "string"
      ? body.code
      : ErrorCode.INTERNAL_ERROR) as ErrorCode,
    typeof body?.message === "string"
      ? body.message
      : `Authorization failed (${response.status})`,
  );
}

export function toHttpConfig(
  authResponse: AuthorizedServerConfigHolder,
  timeoutMs: number,
  oauthAccessToken?: string,
  clientCapabilities?: Record<string, unknown>,
  onUnauthorized?: UnauthorizedRefreshHandler,
  /**
   * Per-connection MCP `initialize.params.clientInfo` and
   * `supportedProtocolVersions` pins resolved from
   * `hostConfig.mcpProfile.initialize.*`. Forwarded verbatim to the SDK
   * Client config so hosted connects honor the same pin as the
   * local-resolver path.
   *
   * Without this, the client was sending the pins on the wire but the
   * hosted handler dropped them at the route boundary (codex P2): Zod
   * stripped fields not declared on the schema, and `toHttpConfig`
   * had no parameters that could place them on the SDK config.
   */
  initializePins?: {
    clientInfo?: { name?: string; version?: string } & Record<string, unknown>;
    supportedProtocolVersions?: string[];
    /**
     * Outbound wire mode (2026-07-28 stateless preview). Forwarded
     * onto `HttpServerConfig.mcpProtocolVersion` so the SDK factory branches
     * to `StatelessMcpHttpPreviewClient` when set. Without this,
     * the hosted handler dropped the pin at the route boundary and
     * hosted connects always ran the legacy `initialize` handshake
     * regardless of the client-level toggle.
     */
    mcpProtocolVersion?: McpProtocolVersion;
    /** `mcpProfile.versionNegotiation`, onto the same-named config field. */
    versionNegotiation?: "legacy-first";
    /**
     * SEP-2243 `Mcp-Param-*` mirroring. `false` simulates a client that never
     * mirrors, so a server can be tested against one; absent is the
     * spec-conforming default. Forwarded onto
     * `BaseServerConfig.mirrorToolParamHeaders`.
     */
    mirrorToolParamHeaders?: boolean;
    /**
     * Client-conformance knobs (`mcpProfile.paginationTraversal` /
     * `mcpProfile.mrtrSupport`), forwarded onto
     * `BaseServerConfig.firstPageOnly` / `.supportsMrtr`.
     */
    firstPageOnly?: boolean;
    supportsMrtr?: boolean;
    /**
     * `mcpProfile.toolListChanged`, forwarded onto
     * `BaseServerConfig.suppressListenChannel` / `.dropToolListChanged`:
     * `listens: false` never opens the GET listen stream, `refetches: false`
     * drops `notifications/tools/list_changed` before the client sees it.
     */
    suppressListenChannel?: boolean;
    dropToolListChanged?: boolean;
    toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  },
  /**
   * A plugin stdio component that IS reachable: a live shim, recorded in
   * `pluginRuntimeSessions`, running the child inside the caller's own
   * computer. Present only when the session row exists, so it — not this
   * function — is the reachability gate.
   */
  pluginRuntime?: PluginStdioHttpTarget,
  /** The dialer's own auth context, for a mock's id; see `utils/mock-servers.ts`. */
  mockDial?: MockDial,
): HttpServerConfig {
  if (authResponse.serverConfig.transportType !== "http") {
    if (pluginRuntime) {
      // Built from the runtime alone, never merged with the stdio row: that row
      // carries `env` (a child's secrets) and no headers, and the only
      // credential this connection may present is the shim's own bearer.
      return {
        url: pluginRuntime.url,
        capabilities: clientCapabilities,
        clientCapabilities: clientCapabilities,
        requestInit: {
          headers: { Authorization: `Bearer ${pluginRuntime.token}` },
        },
        timeout: timeoutMs,
        // The shim answers `405` on `GET /mcp` and speaks Streamable HTTP only.
        // Pinning both rules out the SDK's `/sse` URL-path heuristic and the
        // silent SSE downgrade, neither of which this endpoint implements.
        preferSSE: false,
        disableSseFallback: true,
        ...(initializePins?.clientInfo
          ? { clientInfo: initializePins.clientInfo }
          : {}),
        ...(initializePins?.supportedProtocolVersions &&
        initializePins.supportedProtocolVersions.length > 0
          ? {
              supportedProtocolVersions:
                initializePins.supportedProtocolVersions,
            }
          : {}),
        ...(initializePins?.mcpProtocolVersion
          ? { mcpProtocolVersion: initializePins.mcpProtocolVersion }
          : {}),
        ...(initializePins?.versionNegotiation
          ? { versionNegotiation: initializePins.versionNegotiation }
          : {}),
        ...(initializePins?.mirrorToolParamHeaders === false
          ? { mirrorToolParamHeaders: false }
          : {}),
        ...(initializePins?.firstPageOnly === true
          ? { firstPageOnly: true }
          : {}),
        ...(initializePins?.supportsMrtr === false
          ? { supportsMrtr: false }
          : {}),
        ...(initializePins?.suppressListenChannel === true
          ? { suppressListenChannel: true }
          : {}),
        ...(initializePins?.dropToolListChanged === true
          ? { dropToolListChanged: true }
          : {}),
        ...(initializePins?.toolCallCancellation
          ? { toolCallCancellation: initializePins.toolCallCancellation }
          : {}),
      };
    }
    // Hosted web has no local process to spawn into, so a stdio server — an
    // ordinary one, or a plugin component with no live in-computer runtime —
    // is reported with the backend's own readiness vocabulary
    // (`getPluginSetupStatus` marks `placement: "local"` components
    // `local_runtime_required`) rather than attempted. Same word on both
    // surfaces means a client can render one "open the desktop app" affordance
    // without guessing from prose.
    throw new WebRouteError(
      400,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      "To connect to a STDIO server, run npx @mcpjam/inspector@latest on your computer or use the MCPJam desktop app. STDIO connections aren’t available in MCPJam’s hosted web app.",
      { readiness: "local_runtime_required", transport: "stdio" },
    );
  }

  if (!authResponse.serverConfig.url) {
    throw new WebRouteError(
      500,
      ErrorCode.INTERNAL_ERROR,
      "Authorized server is missing URL",
    );
  }

  const headers: Record<string, string> = {
    ...(authResponse.serverConfig.headers ?? {}),
  };

  if (oauthAccessToken) {
    headers["Authorization"] = `Bearer ${oauthAccessToken}`;
  }

  const config: HttpServerConfig = {
    url: authResponse.serverConfig.url,
    capabilities: clientCapabilities,
    clientCapabilities: clientCapabilities,
    requestInit: {
      headers,
    },
    timeout: timeoutMs,
    ...(onUnauthorized ? { onUnauthorized } : {}),
    // Plugin-declared transports are authoritative: `sse` skips the
    // Streamable HTTP attempt, `streamable-http` rules out the silent SSE
    // downgrade. Rows without a declaration keep the SDK's URL-heuristic +
    // fallback behavior.
    //
    // `preferSSE: false` is load-bearing on the streamable-http branch — see
    // the same mapping in `local-server-resolver.ts::toMCPServerConfig`: the
    // SDK falls back to a `/sse` URL-path heuristic when `preferSSE` is
    // undefined, which would bypass the Streamable HTTP attempt entirely.
    ...(authResponse.serverConfig.httpVariant === "sse"
      ? { preferSSE: true }
      : {}),
    ...(authResponse.serverConfig.httpVariant === "streamable-http"
      ? { preferSSE: false, disableSseFallback: true }
      : {}),
    // mcpProfile.initialize.* pins, forwarded to the SDK's
    // `BaseServerConfig.clientInfo` / `.supportedProtocolVersions` per
    // `sdk/src/mcp-client-manager/types.ts`. Undefined → SDK defaults.
    ...(initializePins?.clientInfo
      ? { clientInfo: initializePins.clientInfo }
      : {}),
    ...(initializePins?.supportedProtocolVersions &&
    initializePins.supportedProtocolVersions.length > 0
      ? {
          supportedProtocolVersions: initializePins.supportedProtocolVersions,
        }
      : {}),
    ...(initializePins?.mcpProtocolVersion
      ? { mcpProtocolVersion: initializePins.mcpProtocolVersion }
      : {}),
    ...(initializePins?.versionNegotiation
      ? { versionNegotiation: initializePins.versionNegotiation }
      : {}),
    // Only `false` is meaningful — `true` and absent both mean mirror.
    ...(initializePins?.mirrorToolParamHeaders === false
      ? { mirrorToolParamHeaders: false }
      : {}),
    // Same host-level treatment for the sibling conformance knobs: only the
    // non-default value is meaningful, and there is no per-server map to
    // resolve against.
    ...(initializePins?.firstPageOnly === true ? { firstPageOnly: true } : {}),
    ...(initializePins?.supportsMrtr === false ? { supportsMrtr: false } : {}),
    ...(initializePins?.suppressListenChannel === true
      ? { suppressListenChannel: true }
      : {}),
    ...(initializePins?.dropToolListChanged === true
      ? { dropToolListChanged: true }
      : {}),
    ...(initializePins?.toolCallCancellation
      ? { toolCallCancellation: initializePins.toolCallCancellation }
      : {}),
  };
  if (authResponse.serverConfig.journeyReferenceVersion !== undefined ||
      usesJourneyReferenceAddress(config.url)) {
    return bindJourneyReferenceServer(
      config,
      authResponse.serverConfig.journeyReferenceVersion ?? "",
    );
  }
  // A mock's saved address is a placeholder: dial the mock route instead.
  return dialMockOr(config, authResponse, { timeoutMs, clientCapabilities, initializePins }, mockDial);
}

export interface AuthorizedManagerResult {
  /** Shared by project servers and local servers attached to the same run. */
  pluginForms?: ReturnType<typeof answeredPluginForms>;
  serverNamesById?: Record<string, string>;
  connectionsByServerId?: ConnectionsByServerId;
  manager: MCPClientManager;
  /** Maps serverId → serverUrl for servers that have useOAuth enabled */
  oauthServerUrls: Record<string, string>;
  /** Server-authenticated Convex user/guest id for this request, when known. */
  authenticatedUserId?: string | null;
  /**
   * Servers the batch left out, each with the error its own request would
   * have thrown. Only present when `tolerateServerRefusals` was set; every
   * other caller gets the first refusal as a throw, as before.
   */
  refusedServers?: Record<string, unknown>;
  /** Private, freshly authorized configs for explicit connection ownership. */
  authorizedServerConfigs?: Record<string, MCPServerConfig>;
  authorizedServerIdentities?: Record<string, unknown>;
  /** The saved account behind each config's token; absent for a person's own. */
  authorizedAccountKinds?: Record<string, "shared" | "uploaded" | undefined>;
}

function resolveEffectiveInitializePinsForServer(
  serverId: string,
  initializePins?: {
    clientInfo?: { name?: string; version?: string } & Record<string, unknown>;
    supportedProtocolVersions?: string[];
    mcpProtocolVersion?: McpProtocolVersion;
    versionNegotiation?: "legacy-first";
    mirrorToolParamHeaders?: boolean;
    firstPageOnly?: boolean;
    supportsMrtr?: boolean;
    suppressListenChannel?: boolean;
    dropToolListChanged?: boolean;
    toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  },
  mcpProtocolVersionsByServerId?: Record<string, McpProtocolVersion>,
  serverConfig?: ConvexAuthorizeResponse["serverConfig"],
):
  | {
      clientInfo?: { name?: string; version?: string } & Record<
        string,
        unknown
      >;
      supportedProtocolVersions?: string[];
      mcpProtocolVersion?: McpProtocolVersion;
      versionNegotiation?: "legacy-first";
      mirrorToolParamHeaders?: boolean;
      firstPageOnly?: boolean;
      supportsMrtr?: boolean;
      suppressListenChannel?: boolean;
      dropToolListChanged?: boolean;
      toolCallCancellation?: { legacy?: boolean; modern?: boolean };
    }
  | undefined {
  const perServerPin = mcpProtocolVersionsByServerId?.[serverId];
  // Reconstruct the browser's server-specific OAuth pin from fresh authority.
  // Auto retains negotiation; its last resolved OAuth profile is not a pin.
  const oauthProfilePin =
    serverConfig?.useOAuth === true &&
    serverConfig.oauthProtocolVersion === "2026-07-28" &&
    (serverConfig.oauthProtocolMode === undefined ||
      serverConfig.oauthProtocolMode === "2026-07-28")
      ? "2026-07-28"
      : undefined;
  const mcpProtocolVersion =
    typeof perServerPin === "string" && isKnownProtocolVersion(perServerPin)
      ? perServerPin
      : oauthProfilePin ?? initializePins?.mcpProtocolVersion;
  const supportedProtocolVersions =
    mcpProtocolVersion &&
    !isStatelessProtocolVersion(mcpProtocolVersion) &&
    initializePins?.supportedProtocolVersions?.includes(mcpProtocolVersion)
      ? [mcpProtocolVersion]
      : initializePins?.supportedProtocolVersions;

  const resolved = {
    ...(initializePins?.clientInfo
      ? { clientInfo: initializePins.clientInfo }
      : {}),
    ...(supportedProtocolVersions && supportedProtocolVersions.length > 0
      ? { supportedProtocolVersions }
      : {}),
    ...(mcpProtocolVersion ? { mcpProtocolVersion } : {}),
    // Inert under a pin; the SDK lets the pin win.
    ...(initializePins?.versionNegotiation
      ? { versionNegotiation: initializePins.versionNegotiation }
      : {}),
    // Host-level and per-server-invariant: mirroring conformance is a property
    // of the simulated CLIENT, so unlike the version pin there is nothing to
    // resolve against a per-server map.
    ...(initializePins?.mirrorToolParamHeaders === false
      ? { mirrorToolParamHeaders: false }
      : {}),
    // Same host-level treatment for the sibling conformance knobs: only the
    // non-default value is meaningful, and there is no per-server map to
    // resolve against.
    ...(initializePins?.firstPageOnly === true ? { firstPageOnly: true } : {}),
    ...(initializePins?.supportsMrtr === false ? { supportsMrtr: false } : {}),
    ...(initializePins?.suppressListenChannel === true
      ? { suppressListenChannel: true }
      : {}),
    ...(initializePins?.dropToolListChanged === true
      ? { dropToolListChanged: true }
      : {}),
    ...(initializePins?.toolCallCancellation
      ? { toolCallCancellation: initializePins.toolCallCancellation }
      : {}),
  };

  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

type Tolerate = boolean | readonly string[] | undefined;
/**
 * Whether `tolerateServerRefusals` may keep `error` for its server: a
 * `WebRouteError` that answers for that server. An `INTERNAL_ERROR` (a
 * missing authorize result, a missing XAA issuer) or anything that is not a
 * `WebRouteError` (a TypeError while building the config) is a fault in this
 * builder, so it still fails the request and reaches Sentry and
 * `http.request.failed` through the route's failure path. The test is the
 * code, not `status < 500`: an unreachable authorization server is a 502/503
 * that belongs to one server. A failed XAA mint is the one `INTERNAL_ERROR`
 * kept: `toXaaConnectFailure` frames an unclassified handshake failure that
 * way, it belongs to that server's IdP, and the mint site has already
 * logged it. The secret reveal is the one hop where a 5xx is never the
 * server's: the only party on it is Convex, so a 5xx there (unreachable,
 * timed out, or answering 5xx itself) is MCPJam's own dependency failing,
 * while its 4xx (export denied, origin mismatch) is still the backend's
 * answer for that server.
 */
function isServerRefusal(error: unknown, id: string, tolerate: Tolerate) {
  if (tolerate !== true && !(tolerate || []).includes(id)) return false;
  if (!(error instanceof WebRouteError)) return false;
  if (error.setupFailureSource === "secret_reveal" && error.status >= 500) {
    return false;
  }
  return (
    error.code !== ErrorCode.INTERNAL_ERROR ||
    error.setupFailureSource === "xaa_mint"
  );
}

/**
 * The caller's own OAuth token for a server, unless the backend named a reason
 * for withholding the saved one.
 *
 * The reason is the backend's verdict on this server's OAuth credential — a
 * repointed URL, the organization's export policy, an authorization server
 * that did not answer or is mid-refresh — and a token from the request body
 * must not stand in for it, or every refusal is only as strong as a request
 * that leaves it out. Only servers on the OAuth rails are governed: a bearer
 * row's token is the header the user typed, not the credential the reason is
 * about, and an XAA server replaces whatever token it is given with its mint.
 */
export function callerOAuthTokenUnlessRefused(
  auth: { oauthUnavailableReason?: ConvexOAuthUnavailableReason; oauthDelivery?: string },
  effectiveAuth: EffectiveAuthMethod,
  callerToken: string | undefined,
): string | undefined {
  if (isHostedProxied(auth.oauthDelivery)) return undefined;
  if (
    auth.oauthUnavailableReason &&
    (effectiveAuth === "oauth" || effectiveAuth === "discover")
  ) {
    return undefined;
  }
  return callerToken;
}

export async function createAuthorizedManager(
  caller: ManagerCallerContext,
  bearerToken: RunBearer,
  projectId: string,
  serverIds: string[],
  timeoutMs: number,
  oauthTokens?: Record<string, string>,
  clientCapabilities?: Record<string, unknown>,
  options?: {
    mockPin?: { mockServerId: string; mockVersion: number };
    journeyBinding?: MockRunBinding;
    journeyReferencePin?: { serverId: string; version: string };
    journeyReferenceBase?: import("../../services/evals/journey-reference-server.js").JourneyReferencePin;
    /** Authorize fully, but let a request owner decide when to connect. */
    lazyConnect?: boolean;
    /** Set only from the server-resolved host Computer setting. */
    pluginComputerRuntime?: boolean;
    multiConnection?: boolean;
    connectionIds?: Record<string, string>;
    swarmMcpTraffic?: Omit<SwarmMcpTrafficScope, "connectionId">;
    /** Run each listed server with exactly these accounts, refusing otherwise. */
    connectionIdSets?: ConnectionIdSets;
    /** One message for every account-set refusal, for callers with their own copy. */
    accountSetRefusal?: string;
    accessScope?: "project_member" | "chat_v2";
    /** Resolves the bearer for each 401 refresh instead (`exchangedBearerResolver`). */
    refreshBearer?: () => Promise<string>;
    /**
     * Declare `io.modelcontextprotocol/skills` on this manager's DEFAULTS.
     *
     * Opt-in, and deliberately not the norm. Most hosted connections EMULATE a
     * third-party host, and the debugger's promise is that the wire shows what
     * that host would send — advertising skills on an emulated Cursor persona
     * would be a lie about Cursor. Surfaces that emulate no persona (MCPJam's
     * own agent turn) pass this, because they ship the fulfiller: the verified
     * read path in `server-skills.ts`, which the agent's skill tools load
     * through (`computers/effective-skill-tools.ts`).
     *
     * Set on DEFAULTS rather than per-server `clientCapabilities` on purpose.
     * The latter is advertised VERBATIM (see `MCPClientManager`'s exact-set
     * branch), so putting the extension there would replace a connection's
     * whole declaration — silently dropping elicitation — and would also
     * override a host config that pinned its own set. Defaults merge, and a
     * pinned exact set still wins.
     */
    advertiseSkillsExtension?: boolean;
    scenarioId?: string;
    accessVersion?: number;
    rpcLogger?: RpcLogger;
    /**
     * Headers-only HTTP-exchange channel, a SEPARATE SDK channel from
     * `rpcLogger`: from 2026-07-28 the mirrored `Mcp-*` headers a
     * `-32020 HeaderMismatch` is about are not in the JSON-RPC body at all.
     * Threaded wherever `rpcLogger` is so hosted Tracing sees the same wire
     * local mode does.
     */
    httpLogger?: HttpExchangeLogger;
    serverNames?: string[];
    /**
     * mcpProfile.initialize.* pins. `clientInfo` and
     * `supportedProtocolVersions` are host-profile-level — they apply
     * uniformly to every authorized server in the batch.
     * `mcpProtocolVersion` is the batch-uniform fallback wire mode;
     * `mcpProtocolVersionsByServerId` (sibling option below) overrides
     * it per server. This lets a batch contain one server pinned to
     * 2026-07-28 stateless alongside another on legacy
     * 2025-11-25 negotiation.
     */
    initializePins?: {
      clientInfo?: { name?: string; version?: string } & Record<
        string,
        unknown
      >;
      supportedProtocolVersions?: string[];
      mcpProtocolVersion?: McpProtocolVersion;
      versionNegotiation?: "legacy-first";
      /** SEP-2243 `Mcp-Param-*` mirroring; host-level, so batch-uniform. */
      mirrorToolParamHeaders?: boolean;
      /** Client-conformance knobs; host-level, so batch-uniform. */
      firstPageOnly?: boolean;
      supportsMrtr?: boolean;
      suppressListenChannel?: boolean;
      dropToolListChanged?: boolean;
      toolCallCancellation?: { legacy?: boolean; modern?: boolean };
    };
    /**
     * Per-server `mcpProtocolVersion` overrides keyed by serverId.
     * Values already passed `isKnownProtocolVersion` at the route
     * boundary (the schema validates each entry against the wire-mode
     * enum); we re-check here as a defense-in-depth so a future
     * caller bypassing the schema can't slip a typo to the SDK.
     *
     * Resolution: `mcpProtocolVersionsByServerId[serverId]` (if known)
     * → `initializePins.mcpProtocolVersion` (batch-uniform) →
     * undefined (SDK chooses at request time).
     */
    mcpProtocolVersionsByServerId?: Record<string, McpProtocolVersion>;
    /**
     * Per-server request-timeout overrides keyed by serverId, in milliseconds.
     * Used by the swarm runner to honor each pinned server's
     * `requestTimeoutOverride` from the run snapshot instead of applying the
     * single host-level `timeoutMs` uniformly. Resolution per server:
     * `requestTimeoutByServerId[serverId]` (if a positive finite number) →
     * `timeoutMs` (the batch-uniform host default). The manager's
     * `defaultTimeout` stays `timeoutMs`.
     */
    requestTimeoutByServerId?: Record<string, number>;
    /**
     * Pre-resolved MCPJam test-IdP issuer for Cross-App Access servers.
     * Callers holding the request `Context` pass
     * `resolveXaaIssuer(c, HOSTED_MODE)`; the claim loops, which have none,
     * pass `resolveConfiguredXaaIssuer()`. Required whenever the batch
     * contains a `useXaa` server — the builder throws a 500 rather than
     * connecting tokenless if it's missing.
     */
    xaaIssuer?: string;
    /**
     * The host's enterprise-managed authorization policy (validated `on`
     * value). Read from the BACKEND-PROJECTED host config wherever a
     * server-side host exists (scenario turns, host-bound turns, swarm
     * snapshots, eval host configs) — never trusted from a shareable
     * request body, because dropping the policy on an unconfigured `auto`
     * server would downgrade xaa→discover→OAuth. Under the policy every
     * HTTP `auto` server resolves to XAA (unconfigured ones fail 409
     * XAA_CONNECTION_NOT_CONFIGURED pre-mint), and the EMA extension is
     * advertised on every server of the batch. Callers passing this MUST
     * also pass `xaaIssuer`.
     */
    xaaPolicy?: XaaEnterprisePolicy;
    /**
     * Global elicitation callback for INTERACTIVE, streaming surfaces.
     *
     * Registration is what makes elicitation work at all: `buildCapabilities`
     * strips a host-declared `elicitation` capability unless a handler is
     * already registered at connect time, so passing this is simultaneously
     * "advertise it" and "honor it" — they cannot drift apart.
     *
     * MUST be registered here, not by the caller: the manager constructor kicks
     * off connects in a microtask, so a caller registering after
     * `await createAuthorizedManager(...)` loses the race and the capability is
     * silently stripped. Registering synchronously below always wins.
     *
     * Non-interactive surfaces (swarm, evals, scenario persona/simulation,
     * tools/execute) deliberately omit this: they have no human to answer, so
     * servers should fail fast rather than block on a prompt nobody sees.
     */
    elicitationCallback?: ElicitationCallback;
    /**
     * Total suspended-time budget per tool call while an elicitation is pending
     * (SDK-side watchdog). Only meaningful alongside `elicitationCallback`.
     */
    elicitationTimeoutExtensionMs?: number;
    /**
     * Per-server MRTR (`input_required`) input collector factory (MCP
     * 2026-07-28 §12.5). Returns the collector for a given serverId, or
     * `undefined` to leave that server on today's non-MRTR path.
     *
     * Registered SYNCHRONOUSLY below for the SAME reason as
     * `elicitationCallback`: a 2026-07-28 server only embeds an elicitation
     * when the client advertised the capability at connect, and the manager
     * constructor kicks off connects in a microtask — so a collector registered
     * after `await createAuthorizedManager(...)` loses the race and
     * `buildCapabilities` strips `elicitation` before the round can ever occur.
     * Registering here always wins.
     *
     * For HOSTED surfaces this collector SUSPENDS (persists an
     * `MrtrOperationState` to the continuation store, emits a
     * `data-mrtr-input-required` part, and throws `MrtrSuspendedSignal` to
     * return control) rather than blocking the worker on a human answer — the
     * whole point of the durable continuation transport (see
     * `server/utils/mrtr-hosted-collector.ts`).
     */
    extensionRequestHandlers?: NonNullable<
      ConstructorParameters<typeof MCPClientManager>[1]
    >["extensionRequestHandlers"];
    mrtrInputCollectorForServer?: (
      serverId: string,
      organizationId?: string | null,
      connectionId?: string,
    ) => MrtrInputCollector | undefined;
    markMrtrUnsupportedWithoutCollector?: boolean;
    modernClientCapabilitiesForServer?: (
      serverId: string,
      collector: MrtrInputCollector,
      connectionId?: string,
    ) => Record<string, unknown> | undefined;
    /** Claims and schema selection owned by the collector installed above. */
    mrtrInputOptionsForServer?: (
      serverId: string,
    ) => Parameters<MCPClientManager["setMrtrInputCollector"]>[2];
    /**
     * An eval's answers to a server's questions (`services/evals/input-answers`):
     * registered as the elicitation callback and each server's collector, with
     * the same pre-connect timing, so the capability is declared at connect.
     */
    inputAnswers?: InputAnswerResolver;
    /** With `inputAnswers`: answer OpenAI forms too, as this host's Forms setting allows. */
    pluginForms?: {
      host: Parameters<typeof answeredPluginForms>[0]["host"];
      localServerNames?: readonly string[];
    };
    /**
     * The turn's execution scope, forwarded to the computer reservation that
     * hosts a plugin's stdio component (`resolvePluginStdioHttpTarget`). Only
     * meaningful on hosted deployments that can colocate; absent falls back to
     * the legacy project-only reserve, which on a host-funded swarm or guest
     * turn would resolve a DIFFERENT machine than the one the turn is using.
     */
    executionScope?: ExecutionScope;
    /**
     * Keep a server's refusal per server instead of failing the batch on it.
     *
     * The default fails the whole batch on the first refusal, which is right
     * for a connection whose servers are used together (a chat turn, an eval
     * run). The tools batch route lists servers independently, and one
     * server's stale grant or missing XAA registration used to answer for all
     * of them (PLB-187). With this set, passes 1, 1b and 2 record such a
     * server in `refusedServers` and leave it out of the manager (and, from
     * passes 1 and 1b, out of pass 2). An internal fault still fails the
     * batch: see `isServerRefusal`. The batch-level ordering stands: every
     * remaining server still clears validation before any of them mints or
     * connects. A list keeps only those servers' refusals: a chat turn names
     * its plugins' servers, so a server the member chose still fails it.
     */
    tolerateServerRefusals?: boolean | readonly string[];
    /**
     * Record the server features this manager's traffic uses as observed use
     * on the server canvas. Only for a user's own interactive session (chat,
     * and the Inspector's own tool, resource and prompt calls); evals, checks,
     * bench, simulations and other automated runs are MCPJam's own traffic.
     */
    observeFeatures?: boolean;
    /**
     * Leave out the card's progress handler. It replaces the SDK client's own
     * progress dispatch, so a caller's per-call `onprogress` never fires on a
     * manager that has it; a mock's forward needs that callback to pass a
     * real tool's progress on.
     */
    ownsProgress?: boolean;
  },
): Promise<AuthorizedManagerResult> {
  const answers = options?.inputAnswers;
  const pluginForms = options?.pluginForms && answers
    ? answeredPluginForms({
        host: options.pluginForms.host,
        clientCapabilities,
        answer: answers.answerPluginForm,
        negotiatedVersion: (id) => manager.getInitializationInfo(id)?.protocolVersion,
      })
    : undefined;
  if (pluginForms) clientCapabilities = pluginForms.clientCapabilities;
  const serverNamesById =
    buildServerNamesById(serverIds, options?.serverNames) ?? {};
  const tolerate = options?.tolerateServerRefusals;
  const uniqueServerIds = Array.from(new Set(serverIds));
  if (uniqueServerIds.length === 0) {
    return {
      manager: new MCPClientManager(
        {},
        {
          ...(options?.lazyConnect ? { lazyConnect: true } : {}),
          defaultTimeout: timeoutMs,
          rpcLogger: options?.rpcLogger,
          httpLogger: options?.httpLogger,
          retryPolicy: INSPECTOR_MCP_RETRY_POLICY,
          extensionRequestHandlers: options?.extensionRequestHandlers,
          // Set even on the empty batch, and not for the sake of the zero
          // servers it has: `baseFetch` is resolved when a transport is built,
          // so a caller that later attaches one through `connectToServer` gets
          // the guard too. Leaving it off here would make this branch the one
          // way to obtain an unguarded hosted manager.
          baseFetch: hostedMcpBaseFetch(),
          // Auto-negotiation outcome telemetry (always-on negotiation).
          negotiationOutcomeLogger: negotiationTelemetryLogger("hosted-direct"),
        },
      ),
      oauthServerUrls: {},
      authenticatedUserId: null,
      ...(options?.lazyConnect ? { authorizedServerConfigs: {} } : {}),
    };
  }

  const oauthServerUrls: Record<string, string> = {};
  let authorizedUserId: string | null = null;
  const pin = options?.mockPin;
  const mockVersions = pin ? { [pin.mockServerId]: pin.mockVersion } : undefined;
  const batch = await authorizeBatch(
    {
      ...caller,
      setLogContext(partial) {
        if (partial.userId) authorizedUserId = partial.userId;
        caller.setLogContext?.(partial);
      },
    },
    bearerNow(bearerToken),
    projectId,
    uniqueServerIds,
    {
      ...(mockVersions ? { mockVersions } : {}),
      pluginComputerRuntime: options?.pluginComputerRuntime,
      includeConnections: options?.multiConnection,
      connectionIds: options?.connectionIds,
      connectionIdSets: options?.connectionIdSets,
      accessScope: options?.accessScope,
      scenarioId: options?.scenarioId,
      accessVersion: options?.accessVersion,
    },
  );
  if (pin) {
    const entry = batch.results[pin.mockServerId];
    // A rejected entry carries its own status and recovery advice in pass 1.
    if (!entry || (entry.ok && (
      entry.serverConfig.mock?.mockId !== pin.mockServerId ||
      entry.serverConfig.mock.version !== pin.mockVersion
    ))) {
      throw new WebRouteError(
        409, ErrorCode.FEATURE_NOT_SUPPORTED,
        "MCPJam couldn't verify the mock version. Check the saved version before starting the round.",
      );
    }
  }
  const referencePin = options?.journeyReferencePin;
  if (referencePin) {
    const entry = batch.results[referencePin.serverId];
    if (!entry?.ok || entry.serverConfig.journeyReferenceVersion !== referencePin.version) {
      throw new WebRouteError(409, ErrorCode.FEATURE_NOT_SUPPORTED, "The journey reference server identity changed.");
    }
  }
  // A mock's dialer authorizes it again for a fresh grant.
  const mockDialFor = (serverId: string): MockDial => ({
    caller,
    ...(pin?.mockServerId === serverId ? { pinnedVersion: pin.mockVersion } : {}),
    ...(pin?.mockServerId === serverId && options?.journeyReferenceBase
      ? { journeyReferenceBase: options.journeyReferenceBase }
      : {}),
    ...(pin?.mockServerId === serverId && options?.journeyBinding ? { journeyBinding: options.journeyBinding } : {}),
    ...(pin?.mockServerId === serverId && options?.advertiseSkillsExtension
      ? { advertiseSkillsExtension: true }
      : {}),
    get bearerToken() { return bearerNow(bearerToken); },
    projectId,
    xaaIssuer: options?.xaaIssuer,
    reauthorize: async () =>
      (await authorizeBatch(caller, bearerNow(bearerToken), projectId, [serverId], {
        ...(pin?.mockServerId === serverId ? { mockVersions } : {}),
        accessScope: options?.accessScope,
        scenarioId: options?.scenarioId,
        accessVersion: options?.accessVersion,
      })).results[serverId],
  });
  // An uploaded account's token is read again when a refresh can't renew it
  // (`uploaded-account-recovery.ts`).
  const uploadedRecoveries = uploadedAccountRecoveries((id, connectionId) => {
    const connectionIds = { [id]: connectionId };
    return HOSTED_MODE
      ? authorizeBatch(caller, bearerNow(bearerToken), projectId, [id], {
          connectionIds,
          accessScope: options?.accessScope,
          scenarioId: options?.scenarioId,
          accessVersion: options?.accessVersion,
        })
      : authorizeBatchLocal(null, bearerNow(bearerToken), projectId, [id], undefined, {
          connectionIds,
        });
  });
  const connectionsByServerId: Record<string, McpToolConnection[]> = {};
  for (const [serverId, auth] of Object.entries(batch.results)) {
    const storedName = auth.ok ? auth.serverConfig.name : auth.serverName;
    if (!serverNamesById[serverId] && storedName?.trim()) {
      serverNamesById[serverId] = storedName.trim();
    }
  }
  if (options?.multiConnection) {
    for (const [id, auth] of Object.entries(batch.results)) {
      if (auth.ok) {
        // A member's only login on a server arrives as the default credential,
        // not as an account list (the backend lists two or more). Without a
        // group its calls carry no connection, so a sign-in continuation binds
        // to nothing and its resume cannot prove the credential it replays on.
        // Same rails as the stored-token path below: OAuth or discover only,
        // never XAA or a bearer header, whose tokens the group would override.
        if (
          !auth.oauthConnections &&
          auth.oauthCredentialId &&
          (auth.oauthAccessToken || isHostedProxied(auth.oauthDelivery)) &&
          auth.accessLevel === "project_member" &&
          ["oauth", "discover"].includes(
            resolveEffectiveAuthMethod(auth.serverConfig, options?.xaaPolicy),
          )
        ) {
          const implicit: AuthorizedOAuthConnection & UploadedAccountFlag = {
            connectionId: auth.oauthCredentialId,
            accessToken: auth.oauthAccessToken,
            credentialAuthorizedAt: auth.oauthCredentialAuthorizedAt,
            isDefault: true,
            implicit: true,
            boundOrigins: auth.oauthBoundOrigins,
            accountKind: auth.oauthAccountKind,
            accountUploaded: auth.oauthAccountUploaded,
            delivery: auth.oauthDelivery,
          };
          auth.oauthConnections = [implicit];
        }
        const live = (auth.oauthConnections ?? []).filter(
          (c) => (c.accessToken || isHostedProxied(c.delivery)) && !c.needsReauth,
        );
        // A disconnected default must not hide another usable account.
        if (!auth.oauthAccessToken && !isHostedProxied(auth.oauthDelivery)) {
          auth.oauthAccessToken = live[0]?.accessToken;
          auth.oauthDelivery = live[0]?.delivery;
        }
        // Every row dead (no token, or all needing reauthorization) is NOT a
        // multi-connection server. Recording an empty group here would drop
        // the server from the manager entirely, which contradicts the
        // discover/auto path that deliberately allows a tokenless anonymous
        // connection so public tools stay usable and a live 401 can start
        // OAuth.
        if (!live.length) continue;
        // Labelled as a GROUP: two accounts on one email must not read the
        // same, or the model is choosing between identical strings.
        const groupLabels = connectionLabels(live);
        connectionsByServerId[id] = live.map((c, index) => ({
          serverId: id,
          connectionId: c.connectionId,
          key: connectionKey(id, c.connectionId, c.isDefault),
          // An implicit login is the server itself to the user; its sign-in
          // errors name the server, exactly as the ungrouped path does.
          label: c.implicit
            ? displayNameForServer(id, serverNamesById, auth.serverConfig)
            : groupLabels[index],
          profile: c.profile,
          isDefault: c.isDefault,
          ...(c.implicit ? { implicit: true } : {}),
        }));
      }
    }
  }

  for (const [id, set] of Object.entries(options?.connectionIdSets ?? {})) {
    const auth = batch.results[id];
    if (!auth?.ok) continue;
    const group = accountSetGroup({
      serverId: id,
      serverName: displayNameForServer(id, serverNamesById, auth.serverConfig),
      auth,
      set,
      refusal: options?.accountSetRefusal,
    });
    if (group) connectionsByServerId[id] = group;
  }

  // PASS 1 — validate the WHOLE batch before any server does side-effecting
  // work. The mint pass below runs concurrently (Promise.all), so a check
  // living inside it only fails *its own* server: a sibling's XAA mint (a
  // real token issued at the resource AS) would already be in flight by the
  // time this one rejects. Every purely-synchronous configuration verdict
  // therefore belongs here, so "fails before any side effects" holds for the
  // batch, not just per server.
  // Resolved once here and reused by PASS 2, so the two passes provably agree
  // on each server's flow (a re-resolution could drift if the predicate ever
  // gains an input one pass forgets to thread).
  const effectiveAuthByServerId = new Map<string, EffectiveAuthMethod>();
  const authorizedAccountKinds: AuthorizedManagerResult["authorizedAccountKinds"] = {};
  // Servers whose default account's token stays in MCPJam (local apps only).
  const proxiedServers = new Set<string>();
  const toProxy = (
    config: MCPServerConfig,
    serverId: string,
    connectionId: string | undefined,
  ) =>
    pointAtSharedProxy(
      config as HttpServerConfig,
      { projectId, serverId, serverName: serverNamesById[serverId] ?? serverId, connectionId },
      options?.refreshBearer ?? bearerToken,
    );
  // Servers whose authorization server only this machine can reach. Collected
  // in PASS 1, refreshed in PASS 1b, consumed by PASS 2.
  const privateAuthorizationServerRecoveries: Array<{
    serverId: string;
    displayServerName: string;
    required: boolean;
    /** Where the connection will send the token; a token bound elsewhere is refused. */
    targetOrigin: string | null;
  }> = [];
  const recoveredOAuthTokens: Record<string, string> = {};
  /** The account each recovered token came from, so its refreshes are pinned. */
  const recoveredCredentialIds: Record<string, string> = {};
  let confidentialCimdProviderForOrg: ReturnType<
    typeof getConfidentialCimdProviderForOrg
  > = undefined;
  let confidentialCimdProviderForOrgResolved = false;
  const refusedServers: Record<string, unknown> = {};
  for (const serverId of uniqueServerIds) {
    try {
      const auth = batch.results[serverId];
      // Both refusals name the server, like the credential refusals below.
      if (!auth) {
        throw new WebRouteError(
          500,
          ErrorCode.INTERNAL_ERROR,
          `Authorization response is missing result for server "${serverId}"`,
          { serverId },
        );
      }
      if (!auth.ok) {
        throw new WebRouteError(
          auth.status,
          auth.code as ErrorCode,
          auth.message,
          {
            serverId,
            serverName: serverNamesById?.[serverId] ?? null,
            refusalReason: auth.refusalReason,
          },
        );
      }
      const displayServerName = displayNameForServer(
        serverId,
        serverNamesById,
        auth.serverConfig,
      );
      if (auth.oauthUnavailableReason === "account_choice_required") {
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          `Choose an account for ${displayServerName} in Connected accounts and try again.`,
        );
      }
      const effectiveAuth = resolveEffectiveAuthMethod(
        auth.serverConfig,
        options?.xaaPolicy,
      );
      effectiveAuthByServerId.set(serverId, effectiveAuth);
      authorizedAccountKinds[serverId] = auth.oauthAccountKind;
      const isHttp = auth.serverConfig.transportType === "http";
      // Never a way around the reason checks below.
      const callerToken = callerOAuthTokenUnlessRefused(
        auth,
        effectiveAuth,
        oauthTokens?.[serverId],
      );

      // Enterprise policy, unconfigured `auto` server: never silently downgrade
      // to the discover ladder. "Not configured" (no stored client registration
      // at the resource authorization server), NOT "not enrolled" — enrollment
      // verdicts belong to the future issuer-policy evaluator.
      if (
        isHttp &&
        xaaPolicyRequiresConfiguration(auth.serverConfig, options?.xaaPolicy)
      ) {
        throw new WebRouteError(
          409,
          ErrorCode.XAA_CONNECTION_NOT_CONFIGURED,
          `Server "${displayServerName}" has no XAA client registration configured. This host requires enterprise-managed authorization — add the server's client registration in its auth settings, or set an explicit auth method to override the host policy.`,
          {
            serverId,
            serverName: serverNamesById?.[serverId] ?? null,
            reason: "xaa_connection_not_configured",
          },
        );
      }

      // Backend-resolved identity failure (legacy partial per-server override):
      // a distinct configuration error, surfaced before any mint AND before the
      // issuer guard, so a surface that has no issuer to pass (a claim loop on
      // a deployment with no public URL) still gets this actionable 400 rather
      // than the caller-contract 500. Gated on the same XAA selection the mint
      // pass uses. No silent fallback to the demo identity, no silent XAA→OAuth
      // fallback.
      //
      // Framed like every other connect-time XAA failure: the backend's sentence
      // is written for the server's auth form, and on its own ("Complete or
      // clear the server identity override") it names neither the server nor the
      // surface. It is kept verbatim as the reason clause.
      if (
        isHttp &&
        effectiveAuth === "xaa" &&
        auth.serverConfig.xaaIdentityError
      ) {
        throw toXaaConnectFailure(
          new WebRouteError(
            400,
            ErrorCode.VALIDATION_ERROR,
            auth.serverConfig.xaaIdentityError,
          ),
          {
            serverId,
            serverName: displayServerName,
            ...(auth.serverConfig.url
              ? { serverUrl: auth.serverConfig.url }
              : {}),
          },
        );
      }

      if (isHttp && effectiveAuth === "xaa") {
        const registrationMode = resolveXaaConnectRegistrationMode(
          auth.serverConfig.registrationMode,
        );
        if (
          registrationMode === "cimd" &&
          auth.serverConfig.xaaClientAuth === "private_key_jwt"
        ) {
          if (batch.isAnonymous !== false) {
            throw new WebRouteError(
              403,
              ErrorCode.FORBIDDEN,
              "Confidential CIMD requires a signed-in organization member",
            );
          }
          if (!batch.organizationId) {
            throw new WebRouteError(
              409,
              ErrorCode.FEATURE_NOT_SUPPORTED,
              "Confidential CIMD requires an organization-owned project",
            );
          }
          if (!confidentialCimdProviderForOrgResolved) {
            confidentialCimdProviderForOrg =
              getConfidentialCimdProviderForOrg();
            confidentialCimdProviderForOrgResolved = true;
          }
          if (!confidentialCimdProviderForOrg) {
            throw new WebRouteError(
              409,
              ErrorCode.FEATURE_NOT_SUPPORTED,
              "Confidential CIMD is not enabled on this inspector deployment",
            );
          }
        }
      }

      // No token arrives here, so nothing below applies to it.
      if (
        isHttp &&
        effectiveAuth !== "xaa" &&
        isHostedProxied(auth.oauthDelivery)
      ) {
        proxiedServers.add(serverId);
        continue;
      }

      // A credential EXISTS but the backend cannot refresh it: its authorization
      // server is on an address only this machine can reach. Not a verdict at
      // all — in local mode it is recoverable, so it is deferred to the recovery
      // pass below rather than decided here. Hosted, it is a real refusal, but
      // "go to the Connect tab to complete the OAuth flow" is the wrong thing to say to someone who
      // already did; the recovery pass raises the actionable message instead.
      const privateAuthorizationServer =
        auth.oauthUnavailableReason === "private_authorization_server" &&
        !(auth.oauthAccessToken ?? callerToken);
      if (
        privateAuthorizationServer &&
        (effectiveAuth === "oauth" || effectiveAuth === "discover")
      ) {
        privateAuthorizationServerRecoveries.push({
          serverId,
          displayServerName,
          required: effectiveAuth === "oauth",
          targetOrigin: HOSTED_MODE
            ? null
            : credentialOrigin(auth.serverConfig.url),
        });
        continue;
      }

      // The organization's policy withholds a credential that EXISTS. That holds
      // for an auto-discovery server as much as an explicit-OAuth one: dialing
      // it without the token would fall into a discovery flow that mints a
      // token the same policy withholds, so both answer with the policy.
      if (
        auth.oauthUnavailableReason === "credential_export_denied" &&
        !(auth.oauthAccessToken ?? callerToken) &&
        (effectiveAuth === "oauth" || effectiveAuth === "discover")
      ) {
        // A hosted-only account is refused by its own rule, which no admin
        // can change, so the copy names that rule instead of the policy.
        const hostedOnly = auth.oauthUnavailablePolicy === "hostedOnlyAccount";
        throw new WebRouteError(
          403,
          ErrorCode.FORBIDDEN,
          hostedOnly
            ? (auth.oauthUnavailableMessage ??
                `"${displayServerName}" uses an account that only MCPJam-hosted runs can use, so its token can't be used from here. Run it as a hosted run, or connect a separate account for local use.`)
            : `Your organization keeps saved credentials for "${displayServerName}" inside MCPJam-hosted connections, so they can't be used from here. ${CREDENTIAL_EXPORT_SETTING_HINT}`,
          {
            exportDenied: true,
            policy: hostedOnly ? "hostedOnlyAccount" : "credentialExportPolicy",
            ...(hostedOnly && auth.oauthUnavailableCause
              ? { cause: auth.oauthUnavailableCause }
              : {}),
            serverId,
            serverName: serverNamesById?.[serverId] ?? null,
            serverUrl: auth.serverConfig.url,
          },
        );
      }

      // Explicit-OAuth server with no stored token: also a synchronous verdict,
      // so it belongs here — leaving it in the concurrent pass let a configured
      // XAA sibling start minting a real token while this one rejected.
      //
      // When the backend named a reason for withholding the token, that reason
      // decides the answer. Only `credential_origin_mismatch` is about the
      // user's authorization; the default would send the other two off to
      // complete an OAuth flow that was never the problem.
      if (
        effectiveAuth === "oauth" &&
        !(auth.oauthAccessToken ?? callerToken)
      ) {
        const errorDetails = {
          oauthUnavailableReason: auth.oauthUnavailableReason,
          serverId,
          serverName: displayServerName,
          serverUrl: auth.serverConfig.url,
        };
        switch (auth.oauthUnavailableReason) {
          // The server's URL was repointed. The stored credential belongs to the
          // old destination, so the backend refuses to send it to the new one —
          // a real reauthorize, but the user has to be told which destination
          // they are authorizing and why the old grant stopped counting.
          case "credential_origin_mismatch":
            throw new WebRouteError(
              401,
              ErrorCode.UNAUTHORIZED,
              `Server "${displayServerName}" now points at a different destination, so its saved credentials no longer apply. Authorize it again for the new destination.`,
              { oauthRequired: true, ...errorDetails },
            );
          // The credential is intact; the authorization server never answered.
          // Authorizing again means talking to the same unreachable host, so
          // saying "reconnect" would send the user in a circle.
          case "authorization_server_unreachable":
            throw new WebRouteError(
              503,
              ErrorCode.SERVER_UNREACHABLE,
              `The authorization server for "${displayServerName}" did not respond, so its access token could not be refreshed. Authorizing again will not change that. Try again shortly.`,
              errorDetails,
            );
          // Another refresh holds the lease. Refusing here would be a regression
          // from a retry: the token this connect wants is being minted right
          // now, and the backend says how long that takes.
          case "refresh_in_progress": {
            const retryAfterMs =
              typeof auth.oauthRetryAfterMs === "number" &&
              Number.isFinite(auth.oauthRetryAfterMs) &&
              auth.oauthRetryAfterMs > 0
                ? auth.oauthRetryAfterMs
                : null;
            const retryAfterSeconds =
              retryAfterMs === null ? null : Math.ceil(retryAfterMs / 1000);
            const error = new WebRouteError(
              429,
              ErrorCode.RATE_LIMITED,
              `Credentials for "${displayServerName}" are being refreshed by another request.${
                retryAfterSeconds === null
                  ? " Try again shortly."
                  : ` Try again in ${retryAfterSeconds} second${
                      retryAfterSeconds === 1 ? "" : "s"
                    }.`
              }`,
              errorDetails,
            );
            throw retryAfterSeconds === null
              ? error
              : error.withHeaders({ "Retry-After": String(retryAfterSeconds) });
          }
          // The sign-in is gone and only the user can get a new one. Say which
          // way it went so the user knows whether to talk to the server's admin.
          case "refresh_token_unavailable":
            throw new WebRouteError(
              401,
              ErrorCode.UNAUTHORIZED,
              `Your sign-in to "${displayServerName}" expired, and its server doesn't let MCPJam renew it. Reconnect "${displayServerName}" to continue.`,
              { oauthRequired: true, ...errorDetails },
            );
          case "refresh_token_invalid":
            throw new WebRouteError(
              401,
              ErrorCode.UNAUTHORIZED,
              `"${displayServerName}" rejected MCPJam's saved sign-in. Reconnect "${displayServerName}" to continue.`,
              { oauthRequired: true, ...errorDetails },
            );
          default:
            throw new WebRouteError(
              401,
              ErrorCode.UNAUTHORIZED,
              `Server "${displayServerName}" requires OAuth authentication. Go to the Connect tab to complete the OAuth flow and try again.`,
              { oauthRequired: true, ...errorDetails },
            );
        }
      }
    } catch (error) {
      nameServerRefusal(
        error,
        serverId,
        serverNamesById?.[serverId] ?? serverId,
      );
      if (!isServerRefusal(error, serverId, tolerate)) throw error;
      refusedServers[serverId] = error;
    }
  }

  // PASS 1b — recover the credentials PASS 1 deferred, still before PASS 2
  // does anything side-effecting, so "the batch fails before any server mints"
  // continues to hold.
  //
  // This is the same pre-connect refresh `resolveLocalServerForConnect`
  // performs for /api/mcp. Without it the local fallback only ever covered a
  // mid-session 401, and the FIRST connect after expiry still failed on every
  // surface routed through this builder.
  //
  // Sequential on purpose: the servers here share one force-refresh budget per
  // subject, and each recovery is a network round trip to the user's own
  // machine. There is rarely more than one.
  for (const recovery of privateAuthorizationServerRecoveries) {
    try {
      recoveredOAuthTokens[recovery.serverId] =
        await refreshHostedOAuthAccessTokenWithLocalFallback(
          bearerNow(bearerToken),
          projectId,
          recovery.serverId,
          {
            accessScope: options?.accessScope,
            scenarioId: options?.scenarioId,
            accessVersion: options?.accessVersion,
            serverName: recovery.displayServerName,
            targetOrigin: recovery.targetOrigin,
            onDelivered: ({ credentialId }) => {
              if (credentialId) {
                recoveredCredentialIds[recovery.serverId] = credentialId;
              }
            },
          },
        );
    } catch (error) {
      // A "discover" server was only ever going to try its luck: connecting
      // unauthenticated is the documented fallback, and a live 401 escalates
      // client-side from there. Only an explicit-OAuth server has to fail —
      // or any server whose credential was refused rather than unavailable.
      if (!recovery.required && !isCredentialRefusalError(error)) {
        logger.debug(
          "[connect] private authorization server refresh unavailable; connecting unauthenticated",
          {
            serverId: recovery.serverId,
            error: parseErrorMessage(error),
          },
        );
        continue;
      }
      nameServerRefusal(error, recovery.serverId, recovery.displayServerName);
      if (isServerRefusal(error, recovery.serverId, tolerate)) {
        refusedServers[recovery.serverId] = error;
        continue;
      }
      throw error;
    }
  }

  // Plugin bundle leases acquired by the stdio divert below. Held per
  // MANAGER, not in the process-wide registry: two concurrent turns on the
  // same plugin server must each pin the bundle independently (the
  // registry's replace-on-retain would let the second turn unpin the
  // first's still-running child), and this batch releases its own leases at
  // teardown. Drained (not just iterated) so a double disconnect can't
  // double-release.
  const pluginLeaseReleases: Array<() => void> = [];
  const releasePluginLeases = () => {
    while (pluginLeaseReleases.length > 0) {
      pluginLeaseReleases.pop()!();
    }
  };

  // Revealed stored headers, per server: which header names carry them and
  // the origins the backend bound them to (filled in PASS 2, applied to the
  // per-server transport below).
  const credentialBindings = new Map<string, CredentialHeaderBinding>();
  // Tokens the backend delivered, by connection key. In local mode they stay
  // in this process: held to their bound origins and never replayed.
  const deliveredTokens = new Map<string, { token: string; bound: unknown; accountKind?: string; accountUploaded?: boolean }>();

  // PASS 2 — connect/mint concurrently. Every server reaching this point has
  // already cleared the batch-wide validation above.
  const admittedServerIds = uniqueServerIds.filter(
    (serverId) => !Object.hasOwn(refusedServers, serverId),
  );
  const reconstructibleHeaderServers = new Set<string>();
  const configEntries = await Promise.all(
    admittedServerIds.map(async (serverId) => {
      try {
        // Non-null: PASS 1 threw for a missing or failed authorize result.
        const auth = batch.results[serverId] as Extract<
          (typeof batch.results)[string],
          { ok: true }
        >;

        // Resolved in PASS 1 (canonical authMethod wins; "auto" selects XAA
        // when configured or when the host policy forces it, "discover"
        // otherwise; legacy rows fall back to the boolean pair). Reused rather
        // than re-resolved so both passes agree by construction. Must match the
        // local resolver's dispatch (hosted/local/swarm parity).
        const effectiveAuth = effectiveAuthByServerId.get(
          serverId,
        ) as EffectiveAuthMethod;
        // `recoveredOAuthTokens` first: it is the freshest, minted moments ago
        // by PASS 1b for a credential the backend could not refresh itself.
        const storedOAuthToken = recoveredOAuthTokens[serverId] ?? auth.oauthAccessToken;
        const oauthToken =
          storedOAuthToken ??
          callerOAuthTokenUnlessRefused(
            auth,
            effectiveAuth,
            oauthTokens?.[serverId],
          );
        if (auth.serverConfig.transportType === "http" &&
            (typeof storedOAuthToken === "string" || !oauthToken)) {
          reconstructibleHeaderServers.add(serverId);
        }
        const displayServerName = displayNameForServer(
          serverId,
          serverNamesById,
          auth.serverConfig,
        );

        const effectiveInitializePins = resolveEffectiveInitializePinsForServer(
          serverId,
          options?.initializePins,
          options?.mcpProtocolVersionsByServerId,
          auth.serverConfig,
        );
        // Per-server timeout: a pinned `requestTimeoutOverride` (threaded by the
        // swarm runner) wins over the batch-uniform host default. Guard against a
        // malformed snapshot value falling through to a non-positive timeout.
        const perServerTimeout = options?.requestTimeoutByServerId?.[serverId];
        const effectiveTimeoutMs =
          typeof perServerTimeout === "number" &&
          Number.isFinite(perServerTimeout) &&
          perServerTimeout > 0
            ? perServerTimeout
            : timeoutMs;

        // LOCAL RUNTIME stdio divert. When this /api/web deployment IS the
        // local binary (npx/desktop), a stdio server — an ordinary one or a
        // plugin's local component — CAN spawn here: this is the same process
        // the /api/mcp engine spawns stdio children from. The hosted authorize
        // batch strips command/args/env by contract, so the local resolver
        // re-reads the full config through /web/authorize-batch-local (same
        // bearer — authorization is re-checked, not assumed), applies runtime
        // secrets, and materializes plugin bundles before building the SDK
        // config. HOSTED deployments keep the `toHttpConfig` 400 below: there
        // is genuinely no local process to spawn into (until stdio-in-computer
        // execution lands).
        if (auth.serverConfig.transportType !== "http" && !HOSTED_MODE) {
          const config = await resolveLocalStdioServerConfig(
            bearerNow(bearerToken),
            projectId,
            serverId,
            {
              timeoutMs: effectiveTimeoutMs,
              clientCapabilities,
              serverDisplayName: displayServerName,
              clientInfo: effectiveInitializePins?.clientInfo,
              supportedProtocolVersions:
                effectiveInitializePins?.supportedProtocolVersions,
              firstPageOnly: effectiveInitializePins?.firstPageOnly,
              supportsMrtr: effectiveInitializePins?.supportsMrtr,
              // Only the drop half reaches a stdio child: there is no GET
              // listen stream on stdio for `suppressListenChannel` to refuse.
              dropToolListChanged: effectiveInitializePins?.dropToolListChanged,
              // Era-scoped, not transport-scoped: a 2026 stdio connection
              // cancels with `notifications/cancelled` exactly as a 2025 one
              // does, so a host that cancels on neither must be honored here as
              // well. `resolveLocalStdioServerConfig` has accepted this since
              // the knob shipped; only the hand-off was missing.
              toolCallCancellation:
                effectiveInitializePins?.toolCallCancellation,
              xaaPolicy: options?.xaaPolicy,
              // The local reread + secret reveal must carry the same scope and
              // delegated identity as the hosted mint path below — a harness
              // caller's bearer is deliberately empty (workos_api_key supplies
              // the service-token exchange), and a scenario-scoped caller's
              // reveal is gated on scenarioId/accessVersion.
              accessScope: options?.accessScope,
              scenarioId: options?.scenarioId,
              accessVersion: options?.accessVersion,
              workosApiKeyActingAs: orgBoundActingAs(caller),
              onPluginLease: (release) => pluginLeaseReleases.push(release),
            },
          );
          return [serverId, config] as const;
        }

        // HOSTED stdio divert. There is still no process here to spawn into, so
        // a plugin's local component runs inside the caller's OWN computer behind
        // the in-VM shim and this connection reaches it as an ordinary remote
        // Streamable-HTTP server. `null` covers every reason that cannot happen
        // (not a data plane, no box, an ordinary non-plugin stdio row, a bundle
        // that will not verify, a session record that did not land) and leaves
        // the `toHttpConfig` refusal below exactly as it was.
        let pluginRuntime: PluginStdioHttpTarget | undefined;
        if (
          options?.pluginComputerRuntime === true &&
          canColocatePluginStdio() &&
          auth.serverConfig.transportType !== "http" &&
          auth.serverConfig.pluginComponent === true
        ) {
          pluginRuntime =
            (await resolvePluginStdioHttpTarget({
              bearerToken: bearerNow(bearerToken),
              projectId,
              serverId,
              serverDisplayName: displayServerName,
              accessScope: options?.accessScope,
              scenarioId: options?.scenarioId,
              accessVersion: options?.accessVersion,
              // From THIS batch's own authorize response, not from the request:
              // it is what decides whether the caller has a membership the spec
              // reread can run under.
              isAnonymous: batch.isAnonymous,
              // The turn's scope, so the computer reservation resolves the SAME
              // box the rest of the turn runs on. Without it a host-funded swarm
              // or guest turn would fall back to a project-only reserve and could
              // wake a second, unrelated machine purely because a plugin was
              // pinned.
              executionScope: options?.executionScope,
            })) ?? undefined;
        }

        const usesOAuthFlow = effectiveAuth === "oauth";
        const proxied = proxiedServers.has(serverId) && !hasDirectAccount(auth);
        // "discover" (non-XAA auto) rides the OAuth rails only when a stored
        // token exists; tokenless discover connects unauthenticated instead of
        // failing pre-connect — a live 401 then surfaces from the connect
        // itself (mapRuntimeError gives it a 401 status; only the interactive
        // validate route tags it oauthRequired for client escalation).
        const usesStoredTokenFlow =
          usesOAuthFlow || (effectiveAuth === "discover" && !!oauthToken);
        // Locally, pinned to the account that answered: a refresh after the
        // server moved must not come back with another's token, so a token
        // whose account is unknown gets no refresh at all.
        const refreshConnectionId =
          options?.connectionIds?.[serverId] ??
          (HOSTED_MODE && !options?.swarmMcpTraffic
            ? undefined
            : (auth.oauthCredentialId ?? recoveredCredentialIds[serverId]));
        const onUnauthorized =
          usesStoredTokenFlow &&
          (auth.oauthAccessToken || recoveredOAuthTokens[serverId]) &&
          (HOSTED_MODE || refreshConnectionId)
            ? buildHostedOAuthUnauthorizedHandler({
                bearerToken: options?.refreshBearer ?? bearerToken,
                projectId,
                serverId,
                connectionId: refreshConnectionId,
                ...(HOSTED_MODE
                  ? {}
                  : { targetOrigin: credentialOrigin(auth.serverConfig.url) }),
                serverName: displayServerName,
                accessScope: options?.accessScope,
                shareToken: (options as { shareToken?: string })?.shareToken,
                scenarioId: options?.scenarioId,
                accessVersion: options?.accessVersion,
                uploaded: uploadedRecoveries.for({
                  account: auth,
                  token: storedOAuthToken,
                  connectionId:
                    options?.connectionIds?.[serverId] ?? auth.oauthCredentialId,
                  serverId,
                  serverName: displayServerName,
                }),
                // Same reasoning as the local resolver's own handler: in local
                // mode THIS process is the one that can reach a private
                // authorization server. Without it every surface routed through
                // here — chat-v2, evals, environments, swarm runs, harness-mcp —
                // still dies at the first mid-session token expiry against a
                // localhost OAuth server, while the Servers tab (which goes
                // through /api/mcp) succeeds against the same server.
                allowPrivateAuthorizationServerFallback: !HOSTED_MODE,
              })
            : undefined;

        if (usesStoredTokenFlow && auth.serverConfig.url) {
          oauthServerUrls[serverId] = auth.serverConfig.url;
        }
        // (An explicit-OAuth server with no stored token is rejected batch-wide
        // in PASS 1 — before any sibling can mint.)

        // Cross-App Access: mint the resource access token server-side (MCPJam as
        // the test IdP) and inject it through the same `oauthAccessToken` channel
        // that sets the Bearer header. The effective method is a hard selection
        // (auto picked XAA because the server is XAA-configured, or the row says
        // xaa) — it can never collide with the OAuth branch above. The XAA token
        // always overrides whatever the authorize batch returned: a server
        // converted from OAuth still has a stored OAuth token, and reusing it
        // would inject the wrong credential.
        let connectToken = oauthToken;
        let connectOnUnauthorized = onUnauthorized;
        const useXaa =
          auth.serverConfig.transportType === "http" && effectiveAuth === "xaa";
        // (No client-side origin check for a preregistered/DCR secret: the mint
        // resolves it with this server's URL as the declared target, and the
        // backend refuses a secret saved for another origin.)
        if (useXaa) {
          // (`xaaIdentityError` is validated batch-wide in PASS 1 — before any
          // sibling server can mint.)
          if (!options?.xaaIssuer) {
            // Caller-contract violation: a `useXaa` server reached a manager
            // builder that didn't thread the issuer. A claim loop lands here
            // when the deployment configures no public URL
            // (`MCPJAM_INSPECTOR_PUBLIC_URL`, see `resolveConfiguredXaaIssuer`).
            // Fail loud here rather than connecting tokenless and surfacing a
            // confusing downstream 401.
            //
            // Always MCPJam's own bug, so it is declared ours: the origin it
            // carries reaches `http.request.failed`, where the MCPJam-fault
            // monitor alerts on it.
            const missingIssuer = new WebRouteError(
              500,
              ErrorCode.INTERNAL_ERROR,
              `Missing XAA issuer for server "${displayServerName}". This connect surface must pass options.xaaIssuer.`,
            );
            missingIssuer.origin = reportRouteFailure(
              "[xaa] connect surface did not pass the issuer",
              missingIssuer,
              { source: "web.auth.xaa-issuer-missing", hop: "mcpjam_internal" },
            ).origin;
            throw missingIssuer;
          }
          let confidentialCimdProvider: ConfidentialCimdProvider | undefined;
          if (
            resolveXaaConnectRegistrationMode(
              auth.serverConfig.registrationMode,
            ) === "cimd" &&
            auth.serverConfig.xaaClientAuth === "private_key_jwt"
          ) {
            try {
              confidentialCimdProvider = confidentialCimdProviderForOrg!(
                batch.organizationId!,
              );
            } catch (error) {
              logger.error(
                "[XAA connect] confidential CIMD provider preparation failed",
                error,
                {
                  serverId,
                  connectionId: options?.connectionIds?.[serverId],
                  serverName: displayServerName,
                  resource: auth.serverConfig.url,
                  projectId,
                  organizationId: batch.organizationId,
                },
              );
              throw new WebRouteError(
                500,
                ErrorCode.INTERNAL_ERROR,
                "Could not prepare the confidential CIMD client identity",
              );
            }
          }
          const mintArgs = buildXaaMintArgs({
            issuer: options.xaaIssuer,
            hostedMode: HOSTED_MODE,
            serverConfig: auth.serverConfig,
            serverId,
            projectId,
            bearerToken,
            resolveServerSecret: fetchServerClientSecret,
            organizationId: batch.organizationId,
            isAnonymous: batch.isAnonymous,
            confidentialCimdProvider,
          });
          const xaaFailureTarget = {
            serverId,
            serverName: displayServerName,
            ...(auth.serverConfig.url
              ? { serverUrl: auth.serverConfig.url }
              : {}),
          };
          try {
            connectToken = (await mintXaaAccessToken(mintArgs)).accessToken;
          } catch (error) {
            reportXaaMintFailure(error, {
              serverId,
              connectionId: options?.connectionIds?.[serverId],
              serverName: displayServerName,
              resource: auth.serverConfig.url,
            });
            // Re-framed AFTER the report above, so the debugger-worded
            // original is what reaches Sentry/Axiom (as `cause`) while the
            // caller gets the connect-context sentence.
            throw toXaaConnectFailure(error, xaaFailureTarget);
          }
          // Bounded re-mint: the SDK invokes this once on a 401 and retries; a
          // second 401 surfaces rather than looping mint→401→mint.
          let reMinted = false;
          connectOnUnauthorized = async () => {
            if (reMinted) {
              throw new WebRouteError(
                401,
                ErrorCode.UNAUTHORIZED,
                `Server "${displayServerName}" rejected the cross-app access token. Reconnect to retry.`,
              );
            }
            reMinted = true;
            try {
              // An exchanged token can have run out since the first mint.
              const fresh = await options?.refreshBearer?.();
              const args = fresh
                ? { ...mintArgs, bearerToken: fresh }
                : mintArgs;
              return {
                accessToken: (await mintXaaAccessToken(args)).accessToken,
              };
            } catch (error) {
              throw toXaaConnectFailure(error, xaaFailureTarget);
            }
          };
        }

        // Tokenless "discover" (non-XAA auto): connect unauthenticated, and if
        // the target answers 401, convert it into the same tagged oauthRequired
        // shape the pre-connect throw produces. The SDK invokes onUnauthorized
        // exactly when a request 401s, which is the one moment we have both the
        // per-server identity and proof the server actually demands auth —
        // interactive clients escalate into the OAuth flow on this shape, and
        // the non-interactive chat surfaces already render it as their
        // "complete OAuth first" affordance.
        if (effectiveAuth === "discover" && !connectToken) {
          connectOnUnauthorized = async ({ error }: { error?: unknown } = {}) => {
            // A 401 on a PROTECTED OPERATION mid-session (lazy authentication)
            // carries its parsed challenge; a connect-time 401 does not. The
            // first is a per-call sign-in request, answered like every other
            // upstream auth failure (403 UPSTREAM_AUTH_FAILED, never 401, which
            // `authFetch` would answer with a guest-session retry) and WITHOUT
            // `oauthRequired`, which several surfaces escalate on by
            // themselves. The challenge rides along so the client can offer a
            // consented sign-in for this call.
            const challenge = extractAuthChallenge(error);
            if (challenge?.source === "http_401") {
              const failure = new WebRouteError(
                403,
                ErrorCode.UPSTREAM_AUTH_FAILED,
                `Server "${displayServerName}" asked for sign-in to complete this request.`,
                {
                  upstreamAuthRequired: true,
                  authChallenge: stampAuthChallenge(challenge, "discover"),
                  serverId,
                  serverName: serverNamesById?.[serverId] ?? null,
                },
              );
              throw markAuthRefreshDeclined(failure);
            }
            const failure = new WebRouteError(
              401,
              ErrorCode.UNAUTHORIZED,
              `Server "${displayServerName}" requires authorization.`,
              {
                oauthRequired: true,
                serverId,
                serverName: serverNamesById?.[serverId] ?? null,
                serverUrl: auth.serverConfig.url,
              },
            ).withSetupFailureSource("authorization_required");
            throw markAuthRefreshDeclined(failure);
          };
        }

        // The reveal sends the URL this connection will dial; the backend
        // refuses it when the stored headers were saved for another origin, and
        // answers with the origins they are bound to — which the transport then
        // holds them to, hop by hop (see `credentialBindings` below).
        const revealed =
          !proxied &&
          auth.serverConfig.hasHeaders === true &&
          !hasNonEmptyStringRecord(auth.serverConfig.headers)
            ? await fetchRuntimeServerSecrets({
                expectedTargetUrl: auth.serverConfig.url,
                bearerToken: bearerNow(bearerToken),
                projectId,
                serverId,
                accessScope: options?.accessScope,
                scenarioId: options?.scenarioId,
                accessVersion: options?.accessVersion,
                // When the caller authed via WorkOS API key, secret
                // reveal must use the same delegated-identity exchange
                // as `authorizeBatch` — otherwise Convex would see the
                // service token without an acting-as user.
                workosApiKeyActingAs: orgBoundActingAs(caller),
              })
            : null;
        if (revealed?.headers && auth.serverConfig.transportType === "http") {
          credentialBindings.set(serverId, {
            headerNames:
              revealed.credentialHeaderNames ?? Object.keys(revealed.headers),
            boundOrigins: revealed.boundOrigins ?? [],
          });
        } else if (!revealed && auth.serverConfig.transportType === "http") {
          // Stored headers the authorize response carried inline: no reveal
          // ran, but they are held to an origin on the wire all the same.
          const binding = bindingForAuthorizedHeaders(auth.serverConfig);
          if (binding) credentialBindings.set(serverId, binding);
        }
        if (!HOSTED_MODE && auth.serverConfig.transportType === "http") {
          registerStoredHeaders(
            revealed?.headers ?? auth.serverConfig.headers,
            credentialBindings.get(serverId)?.headerNames,
          );
        }
        const authForConfig = revealed
          ? {
              ...auth,
              serverConfig: {
                ...auth.serverConfig,
                headers: {
                  ...(auth.serverConfig.headers ?? {}),
                  ...(revealed.headers ?? {}),
                },
              },
            }
          : auth;

        // Spec (MCP enterprise-managed authorization): a client whose access is
        // enterprise-managed MUST advertise the extension in initialize. Merged
        // — never overwriting — into the caller-configured capabilities.
        // Advertised when the connection actually uses XAA (the backstop) or
        // whenever the host's enterprise policy is on — declare-support is
        // host-wide, including on servers whose explicit auth method overrides
        // the policy.
        const perServerCapabilities =
          useXaa || options?.xaaPolicy != null
            ? withXaaExtensionCapability(clientCapabilities)
            : clientCapabilities;
        if (connectToken && connectToken === storedOAuthToken) {
          deliveredTokens.set(serverId, {
            token: connectToken,
            bound: auth.oauthBoundOrigins,
            accountKind: auth.oauthAccountKind,
            accountUploaded: auth.oauthAccountUploaded,
          });
        }

        const config = toHttpConfig(
          authForConfig,
          effectiveTimeoutMs,
          connectToken,
          perServerCapabilities,
          connectOnUnauthorized,
          effectiveInitializePins,
          pluginRuntime,
          mockDialFor(serverId),
        );
        return [serverId, config] as const;
      } catch (error) {
        nameServerRefusal(
          error,
          serverId,
          serverNamesById?.[serverId] ?? serverId,
        );
        if (!isServerRefusal(error, serverId, tolerate)) throw error;
        refusedServers[serverId] = error;
        return undefined;
      }
    }),
  ).catch((error) => {
    // A sibling server's throw (OAuth-required, XAA mint failure, …) aborts
    // the whole batch — leases already acquired by other servers' diverts
    // must not outlive the manager that will now never exist.
    releasePluginLeases();
    throw error;
  });
  // A refused server has no transport, so it has no account group either.
  for (const serverId of Object.keys(refusedServers)) {
    delete connectionsByServerId[serverId];
  }

  const connectionEntries = configEntries
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    .flatMap<readonly [string, MCPServerConfig]>(([serverId, config]) => {
      const group = connectionsByServerId[serverId];
      const auth = batch.results[serverId] as ConvexBatchAuthorizeSuccess;
      if (!group?.length) {
        if (!proxiedServers.has(serverId)) return [[serverId, config] as const];
        const account = options?.connectionIds?.[serverId] ?? auth.oauthCredentialId;
        return [[serverId, toProxy(config, serverId, account)] as const];
      }
      return group.map((connection) => {
        const credential = auth.oauthConnections!.find(
          (c) => c.connectionId === connection.connectionId,
        )!;
        if (isHostedProxied(credential.delivery)) {
          return [connection.key, toProxy(config, serverId, connection.connectionId)] as const;
        }
        const requestHeaders = new Headers(
          (config as HttpServerConfig).requestInit?.headers,
        );
        requestHeaders.set("Authorization", `Bearer ${credential.accessToken}`);
        if (credential.accessToken) {
          deliveredTokens.set(connection.key, {
            token: credential.accessToken,
            bound: credential.boundOrigins,
            accountKind: credential.accountKind,
            accountUploaded: credential.accountUploaded,
          });
        }
        return [
          connection.key,
          {
            ...(config as HttpServerConfig),
            requestInit: {
              ...(config as HttpServerConfig).requestInit,
              headers: requestHeaders,
            },
            onUnauthorized: buildHostedOAuthUnauthorizedHandler({
              bearerToken: options?.refreshBearer ?? bearerToken,
              projectId,
              serverId,
              connectionId: connection.connectionId,
              serverName: connection.label,
              accessScope: options?.accessScope,
              scenarioId: options?.scenarioId,
              accessVersion: options?.accessVersion,
              allowPrivateAuthorizationServerFallback: !HOSTED_MODE,
              ...(HOSTED_MODE
                ? {}
                : {
                    targetOrigin: credentialOrigin(
                      (config as HttpServerConfig).url,
                    ),
                  }),
              uploaded: uploadedRecoveries.for({
                account: credential,
                token: credential.accessToken,
                connectionId: connection.connectionId,
                serverId,
                serverName: serverNamesById[serverId] ?? serverId,
                accountName: connection.label,
              }),
            }),
          },
        ] as const;
      });
    });

  // Each server owns its capture even when two configs use the same URL.
  // Install before construction: the manager starts connecting eagerly.
  const connectionsByKey = new Map(
    Object.values(connectionsByServerId)
      .flat()
      .map((connection) => [connection.key, connection]),
  );
  const swarmTraffic = new Map<string, SwarmMcpTrafficScope>();
  const swarmScope = options?.swarmMcpTraffic;
  const swarmQueueBudget =
    swarmScope && swarmQueueBudgetMs(swarmScope.requestsPerMinute);
  const observedConfigs = Object.fromEntries(
    connectionEntries.flatMap(([id, config]) => {
      const connection = connectionsByKey.get(id);
      const serverId = connection?.serverId ?? id;
      const authorization = batch.results[serverId];
      let baseFetch = config.baseFetch ?? hostedMcpBaseFetch();
      try {
        if (swarmScope && config.preferSSE) {
          throw new WebRouteError(
            400,
            ErrorCode.VALIDATION_ERROR,
            "MCP request limits require Streamable HTTP. Change the server or clear the request limits.",
          );
        }
        if (
          authorization?.ok &&
          authorization.accessLevel === "project_member" &&
          authorization.serverConfig.transportType === "http"
        ) {
          const connectionId =
            connection?.connectionId ??
            options?.connectionIds?.[serverId] ??
            (swarmScope
              ? authorization.oauthCredentialId ?? recoveredCredentialIds[serverId]
              : undefined);
          if (swarmScope) {
            swarmTraffic.set(id, { ...swarmScope, connectionId });
          }
          baseFetch = hostedMcpBackpressureFetch({
            fetch: baseFetch,
            projectId,
            serverId,
            userId: authorizedUserId,
            ...(swarmScope
              ? {
                  swarmRunId: swarmScope.swarmRunId,
                  swarmGeneration: swarmScope.swarmGeneration,
                  queueBudgetMs: swarmQueueBudget,
                }
              : {}),
            connectionId,
          });
        } else if (swarmScope) {
          throw new WebRouteError(
            400,
            ErrorCode.VALIDATION_ERROR,
            "MCP request limits work only with this project's Streamable HTTP servers. Change the server or clear the request limits.",
          );
        }
      } catch (error) {
        releasePluginLeases();
        throw error;
      }
      // The transport rule wraps the egress-guarded fetch, so every redirect
      // hop is guarded before the stored headers are (or are not) attached.
      // The observer goes OUTSIDE it: the challenge capture is keyed to the
      // fetch the transport is actually given, and records the final response.
      const binding = isSharedProxyConnection(config)
        ? undefined
        : credentialBindings.get(serverId);
      const delivered = HOSTED_MODE ? undefined : deliveredTokens.get(id);
      let fetchFn = binding
        ? bindCredentialHeaders(
            baseFetch,
            delivered ? withoutAuthorization(binding) : binding,
          )
        : baseFetch;
      let connectionConfig: MCPServerConfig = config;
      if (delivered && config.url !== undefined) {
        try {
          ({ config: connectionConfig, fetchFn } = deliveredConnection({
            config,
            fetchFn,
            delivered,
            target: { serverId, serverName: serverNamesById[serverId] },
          }));
        } catch (error) {
          if (isServerRefusal(error, serverId, tolerate)) {
            refusedServers[serverId] = error;
            return [];
          }
          releasePluginLeases();
          throw error;
        }
      }
      // A local exchange log reaches the page as captured, so it redacts
      // stored headers by name. Hosted capture already drops their values.
      if (binding && !HOSTED_MODE && connectionConfig.url !== undefined) {
        connectionConfig = {
          ...connectionConfig,
          credentialHeaderNames: binding.headerNames,
        };
      }
      // A fallback to legacy SSE would connect with an unpaced GET. Time a
      // request waits for its turn stays out of the host's own timeout.
      if (swarmScope && connectionConfig.url !== undefined) {
        connectionConfig = {
          ...connectionConfig,
          preferSSE: false,
          disableSseFallback: true,
          ...(swarmQueueBudget ? { admissionWaitMs: swarmQueueBudget } : {}),
        };
      }
      return [
        [
          id,
          {
            ...connectionConfig,
            // A mock dialed at its address marks its calls on a response header.
            baseFetch: carryMockTransport(
              config,
              observeConnectionFetch(
                observeMockAnswered(withServerCheckSignal(fetchFn)),
              ),
            ),
          },
        ],
      ];
    }),
  );
  // A server refused just above keeps none of its accounts.
  for (const [id] of connectionEntries) {
    const serverId = connectionsByKey.get(id)?.serverId ?? id;
    if (Object.hasOwn(refusedServers, serverId)) delete observedConfigs[id];
  }
  for (const serverId of Object.keys(refusedServers)) {
    delete connectionsByServerId[serverId];
  }
  const mrtrCollectorsByConnection = new Map<string, MrtrInputCollector>();
  if (options?.markMrtrUnsupportedWithoutCollector) {
    for (const [id] of connectionEntries) {
      const config = observedConfigs[id];
      if (!config) continue;
      const serverId = connectionsByKey.get(id)?.serverId ?? id;
      const collector = options.mrtrInputCollectorForServer
        ? options.mrtrInputCollectorForServer(serverId, batch.organizationId, id)
        : options.inputAnswers?.collectorFor(id, pluginForms);
      if (collector) mrtrCollectorsByConnection.set(id, collector);
      const modernClientCapabilities = collector
        && config.supportsMrtr !== false
        ? options.modernClientCapabilitiesForServer?.(serverId, collector, id)
        : undefined;
      observedConfigs[id] = withMrtrCollectorSupport(
        config,
        collector,
        modernClientCapabilities,
      );
    }
  }
  const authorizedServerIdentities = Object.fromEntries(
    Object.entries(batch.results).flatMap(([serverId, auth]) => {
      if (!auth.ok || Object.hasOwn(refusedServers, serverId)) return [];
      return [
        [
          serverId,
          {
            serverId,
            config: auth.serverConfig,
            credentialId: auth.oauthCredentialId ?? null,
            credentialAuthorizedAt: auth.oauthCredentialAuthorizedAt ?? null,
          },
        ],
      ];
    }),
  );
  const manager: MCPClientManager = new MCPClientManager(observedConfigs, {
    ...(options?.lazyConnect ? { lazyConnect: true } : {}),
    defaultTimeout: timeoutMs,
    rpcLogger: options?.rpcLogger,
    // Observed server features, filed under each connection's own context.
    ...(options?.observeFeatures
      ? {
          featureObserver: hostedFeatureObserver(
            projectId,
            bearerNow(bearerToken),
            () => manager,
            authorizedUserId,
          ),
        }
      : {}),
    httpLogger: options?.httpLogger,
    // Sends a progress token with each tool call, and hands what comes back to the call's card.
    ...(options?.ownsProgress
      ? {}
      : { progressHandler: (event) => void reportToolProgress(event) }),
    retryPolicy: INSPECTOR_MCP_RETRY_POLICY,
    extensionRequestHandlers: pluginForms
      ? { ...pluginForms.extensionRequestHandlers([
          ...connectionEntries.map(([id]) => id),
          ...(options?.pluginForms?.localServerNames ?? []),
        ]), ...options?.extensionRequestHandlers }
      : options?.extensionRequestHandlers,
    // THE FIX FOR MJ-001. Every server in this batch carries a URL a caller
    // stored, and without this the transport dialled `globalThis.fetch`:
    // loopback and RFC1918 reachable, redirects followed unchecked. A MANAGER
    // DEFAULT rather than a per-server field, so it also covers servers
    // attached later and cannot be dropped by a future `toHttpConfig` branch;
    // a deliberate per-server `baseFetch` still wins over it.
    baseFetch: hostedMcpBaseFetch(),
    ...(options?.advertiseSkillsExtension
      ? { defaultCapabilities: withSkillsExtensionCapability({}) }
      : {}),
    // Auto-negotiation outcome telemetry (always-on negotiation).
    negotiationOutcomeLogger: negotiationTelemetryLogger("hosted-direct"),
    ...(options?.elicitationTimeoutExtensionMs !== undefined
      ? { elicitationTimeoutExtensionMs: options.elicitationTimeoutExtensionMs }
      : {}),
  });
  uploadedRecoveries.bind(manager);
  if (pluginLeaseReleases.length > 0) {
    // Every ephemeral-manager teardown path (withManager, web-chat-turn
    // cleanup, manual-connection callers) funnels through
    // `disconnectAllServers`, so decorating the instance releases this
    // batch's plugin bundle leases on ALL of them without threading a new
    // return value to every caller. The drain makes a second call a no-op.
    const disconnect = manager.disconnectAllServers.bind(manager);
    manager.disconnectAllServers = async () => {
      try {
        await disconnect();
      } finally {
        releasePluginLeases();
      }
    };
  }
  // SYNCHRONOUS, before any `await` — the constructor above queued its connects
  // as microtasks, and `buildCapabilities` (which decides whether `elicitation`
  // survives onto the initialize wire) runs inside them. Registering here always
  // wins that race; registering after an await never does.
  if (options?.elicitationCallback) {
    manager.setElicitationCallback(options.elicitationCallback);
  } else if (options?.inputAnswers) {
    manager.setElicitationCallback(options.inputAnswers.elicitationCallback);
    registerInputAnswerResolver(manager, options.inputAnswers);
  }
  if (options?.inputAnswers && !options.mrtrInputCollectorForServer) {
    const names: Record<string, string> = {};
    for (const [serverId] of connectionEntries) {
      const collector = options.markMrtrUnsupportedWithoutCollector
        ? mrtrCollectorsByConnection.get(serverId)
        : options.inputAnswers.collectorFor(serverId, pluginForms);
      if (collector) manager.setMrtrInputCollector(serverId, collector, pluginForms?.mrtrOptions(serverId));
      const baseServerId =
        Object.entries(connectionsByServerId).find(([, group]) =>
          group.some((connection) => connection.key === serverId),
        )?.[0] ?? serverId;
      names[serverId] = serverNamesById[baseServerId] ?? baseServerId;
    }
    options.inputAnswers.useServerNames(names);
  }
  // ALSO synchronous, same microtask-race discipline: register each server's
  // MRTR collector before the constructor's connects run, so `buildCapabilities`
  // advertises `elicitation` on the initialize wire for MRTR-capable servers.
  if (options?.mrtrInputCollectorForServer) {
    for (const [serverId] of connectionEntries) {
      const baseServerId =
        Object.entries(connectionsByServerId).find(([, group]) =>
          group.some((connection) => connection.key === serverId),
        )?.[0] ?? serverId;
      const collector = options.markMrtrUnsupportedWithoutCollector
        ? mrtrCollectorsByConnection.get(serverId)
        : options.mrtrInputCollectorForServer(
            baseServerId,
            batch.organizationId,
            serverId,
          );
      if (collector) {
        manager.setMrtrInputCollector(
          serverId,
          collector,
          options.mrtrInputOptionsForServer?.(baseServerId),
        );
      }
    }
  }
  // Every connection's effective auth method, for the stamp a sign-in
  // challenge carries back to the browser (see `connection-effective-auth`).
  for (const [serverId, effectiveAuth] of effectiveAuthByServerId) {
    recordConnectionEffectiveAuth(manager, serverId, effectiveAuth);
    for (const connection of connectionsByServerId[serverId] ?? []) {
      recordConnectionEffectiveAuth(manager, connection.key, effectiveAuth);
    }
  }
  if (Object.keys(connectionsByServerId).length)
    setManagerConnections(manager, connectionsByServerId);
  setManagerAuthorizedCredentials(manager, Object.fromEntries(Object.entries(batch.results).flatMap(([serverId, auth]) => auth.ok && auth.oauthCredentialId ? [[serverId, auth.oauthCredentialId]] : [])));
  const resourceSnapshots = new Map<string, ManagerResourceSnapshot>();
  // Warm reuse needs the organization the backend verified (`admitWarmChatManager`).
  const bindWarmAccounts = Boolean(batch.organizationId);
  for (const [key, config] of connectionEntries) {
    const connection = connectionsByKey.get(key);
    const serverId = connection?.serverId ?? key;
    const auth = batch.results[serverId];
    if (!auth?.ok || Object.hasOwn(refusedServers, serverId)) continue;
    const account = connection ? auth.oauthConnections?.find(c => c.connectionId === connection.connectionId) : undefined;
    const credentialAuthorizedAt = account ? account.credentialAuthorizedAt ?? account.authorizedAt : auth.oauthCredentialAuthorizedAt ?? null;
    if (bindWarmAccounts) bindWarmApprovalConnection(manager, key, {
      serverId, credentialId: connection?.connectionId ?? auth.oauthCredentialId ?? undefined,
      updatedAt: auth.serverConfig.updatedAt, authorizedAt: credentialAuthorizedAt,
      defaultAccount: connection?.isDefault, profileId: connection?.profile?.id,
    }, "url" in config ? config.requestInit?.headers : undefined);
    if (auth.serverConfig.updatedAt === undefined || auth.serverConfig.httpVariant === "sse") continue;
    if (connection && !connection.implicit && credentialAuthorizedAt === undefined) continue;
    resourceSnapshots.set(key, {serverUpdatedAt: auth.serverConfig.updatedAt, credentialAuthorizedAt: credentialAuthorizedAt ?? null, credentialId: connection?.connectionId ?? auth.oauthCredentialId ?? undefined, headersReconstructible: !!connection || reconstructibleHeaderServers.has(serverId)});
  }
  setManagerResourceSnapshots(manager, resourceSnapshots);
  if (swarmScope) {
    swarmMcpTrafficByManager.set(manager, swarmTraffic);
  }
  setManagerServerLabels(manager, serverNamesById);
  setManagerOrganization(manager, batch.organizationId);
  registerInputAnswerConnection(manager, async (inputAnswers, _ids, forms) => {
    const connection = await createAuthorizedManager(
      caller, bearerToken, projectId, serverIds, timeoutMs, oauthTokens, clientCapabilities,
      { ...options, inputAnswers, ...(forms ? { pluginForms: forms } : {}) },
    );
    return connection.manager;
  });
  const ownerScope = taskOwnerScope(projectId, authorizedUserId);
  if (ownerScope)
    setManagerTaskOwnerScope(manager, Object.keys(observedConfigs), ownerScope);
  return {
    manager,
    ...(pluginForms ? { pluginForms } : {}),
    ...(options?.lazyConnect
      ? { authorizedServerConfigs: observedConfigs, authorizedServerIdentities, authorizedAccountKinds }
      : {}),
    ...(Object.keys(connectionsByServerId).length
      ? { connectionsByServerId }
      : {}),
    oauthServerUrls,
    serverNamesById,
    authenticatedUserId: authorizedUserId,
    ...(options?.tolerateServerRefusals ? { refusedServers } : {}),
  };
}

export async function withManager<T>(
  managerPromise: Promise<MCPClientManager> | Promise<AuthorizedManagerResult>,
  fn: (manager: MCPClientManager) => Promise<T>,
): Promise<T> {
  const result = await managerPromise;
  const manager =
    "manager" in result ? result.manager : (result as MCPClientManager);
  try {
    return await fn(manager);
  } finally {
    await manager.disconnectAllServers();
  }
}

export async function handleRoute<T>(
  c: any,
  handler: () => Promise<T>,
  successStatus = 200,
) {
  try {
    const result = await handler();
    return c.json(result, successStatus);
  } catch (error) {
    // The same mapper as the router-wide `onError`, so a structured backend
    // refusal gets its own status whether a handler returns through here or
    // throws past it.
    const routeError = mapWebBoundaryError(error);
    return webErrorFromRoute(c, routeError);
  }
}

// ── Ephemeral Connection Helper ──────────────────────────────────────

/**
 * Resolve server IDs and OAuth tokens from parsed request body.
 *
 * Supports two shapes:
 *   - Single-server: { serverId, serverName?, oauthAccessToken? }
 *   - Multi-server:  { serverIds, serverNames?, oauthTokens? }
 */
function resolveConnectionParams(body: Record<string, unknown>): {
  serverIds: string[];
  oauthTokens: Record<string, string> | undefined;
  serverNames: string[] | undefined;
} {
  if (Array.isArray(body.serverIds)) {
    return {
      serverIds: body.serverIds as string[],
      oauthTokens: body.oauthTokens as Record<string, string> | undefined,
      serverNames: Array.isArray(body.serverNames)
        ? (body.serverNames as string[])
        : undefined,
    };
  }
  return {
    serverIds: [body.serverId as string],
    oauthTokens: buildSingleServerOAuthTokens(
      body.serverId as string,
      body.oauthAccessToken as string | undefined,
    ),
    serverNames:
      typeof body.serverName === "string" && body.serverName.trim()
        ? [body.serverName]
        : undefined,
  };
}

export function extractMcpInitializeOptions(raw: Record<string, unknown>): {
  initializePins?: {
    clientInfo?: { name?: string; version?: string } & Record<string, unknown>;
    supportedProtocolVersions?: string[];
    mcpProtocolVersion?: McpProtocolVersion;
    mirrorToolParamHeaders?: boolean;
    firstPageOnly?: boolean;
    supportsMrtr?: boolean;
    suppressListenChannel?: boolean;
    dropToolListChanged?: boolean;
    toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  };
  mcpProtocolVersionsByServerId?: Record<string, McpProtocolVersion>;
} {
  // Extract mcpProfile.initialize.* pins so they flow into every
  // HttpServerConfig created by createAuthorizedManager. Defensive shape
  // gating: malformed fields silently fall back to SDK defaults rather
  // than failing the whole route.
  const rawClientInfo = raw.clientInfo;
  const initializeClientInfo =
    rawClientInfo &&
    typeof rawClientInfo === "object" &&
    !Array.isArray(rawClientInfo)
      ? (rawClientInfo as { name?: string; version?: string } & Record<
          string,
          unknown
        >)
      : undefined;
  const rawSupportedVersions = raw.supportedProtocolVersions;
  const initializeSupportedVersions =
    Array.isArray(rawSupportedVersions) &&
    rawSupportedVersions.every((v) => typeof v === "string" && v.length > 0)
      ? (rawSupportedVersions as string[])
      : undefined;
  const rawProtocolVersion = raw.mcpProtocolVersion;
  const initializeWireMode: McpProtocolVersion | undefined =
    typeof rawProtocolVersion === "string" &&
    isKnownProtocolVersion(rawProtocolVersion)
      ? rawProtocolVersion
      : undefined;
  // Only an explicit `false` opts into the non-conforming simulation; every
  // other value (including a stray `true`) falls back to mirroring.
  const suppressParamMirroring = raw.mirrorToolParamHeaders === false;
  // Same one-explicit-value rule for the sibling knobs.
  const truncatePagination = raw.firstPageOnly === true;
  const disableMrtr = raw.supportsMrtr === false;
  const suppressListenChannel = raw.suppressListenChannel === true;
  const dropToolListChanged = raw.dropToolListChanged === true;
  const rawCancellation =
    raw.toolCallCancellation && typeof raw.toolCallCancellation === "object"
      ? (raw.toolCallCancellation as { legacy?: unknown; modern?: unknown })
      : undefined;
  const cancellationLeaves: { legacy?: boolean; modern?: boolean } = {};
  if (rawCancellation?.legacy === false) cancellationLeaves.legacy = false;
  if (rawCancellation?.modern === false) cancellationLeaves.modern = false;
  const disableCancellation = Object.keys(cancellationLeaves).length > 0;
  const initializePins =
    initializeClientInfo ||
    initializeSupportedVersions ||
    initializeWireMode ||
    suppressParamMirroring ||
    truncatePagination ||
    disableMrtr ||
    suppressListenChannel ||
    dropToolListChanged ||
    disableCancellation
      ? {
          ...(initializeClientInfo ? { clientInfo: initializeClientInfo } : {}),
          ...(initializeSupportedVersions
            ? { supportedProtocolVersions: initializeSupportedVersions }
            : {}),
          ...(initializeWireMode
            ? { mcpProtocolVersion: initializeWireMode }
            : {}),
          ...(truncatePagination ? { firstPageOnly: true } : {}),
          ...(disableMrtr ? { supportsMrtr: false } : {}),
          ...(suppressListenChannel ? { suppressListenChannel: true } : {}),
          ...(dropToolListChanged ? { dropToolListChanged: true } : {}),
          ...(disableCancellation
            ? { toolCallCancellation: cancellationLeaves }
            : {}),
          ...(suppressParamMirroring ? { mirrorToolParamHeaders: false } : {}),
        }
      : undefined;

  const rawProtocolVersionsByServerId = raw.mcpProtocolVersionsByServerId;
  const mcpProtocolVersionsByServerId:
    Record<string, McpProtocolVersion> | undefined =
    rawProtocolVersionsByServerId &&
    typeof rawProtocolVersionsByServerId === "object" &&
    !Array.isArray(rawProtocolVersionsByServerId)
      ? (() => {
          const filtered: Record<string, McpProtocolVersion> = {};
          for (const [serverId, value] of Object.entries(
            rawProtocolVersionsByServerId as Record<string, unknown>,
          )) {
            if (
              typeof serverId === "string" &&
              serverId.length > 0 &&
              typeof value === "string" &&
              isKnownProtocolVersion(value)
            ) {
              filtered[serverId] = value;
            }
          }
          return Object.keys(filtered).length > 0 ? filtered : undefined;
        })()
      : undefined;

  return {
    ...(initializePins ? { initializePins } : {}),
    ...(mcpProtocolVersionsByServerId ? { mcpProtocolVersionsByServerId } : {}),
  };
}

/**
 * Stateless per-request lifecycle: authorize → connect → execute → disconnect.
 *
 * Creates an ephemeral MCPClientManager scoped to a single request. Connections
 * are always torn down in `finally`, even on error. This is the hosted-mode
 * counterpart to the persistent singleton manager used by local /api/mcp routes.
 *
 * Handles the full request pipeline:
 *   1. Extract bearer token from Authorization header
 *   2. Parse + validate request body against the given Zod schema
 *   3. Resolve server IDs and OAuth tokens from the parsed body
 *   4. Authorize each server via Convex and create ephemeral MCP connections
 *   5. Execute `fn` with the live manager and parsed body
 *   6. Disconnect all servers (finally)
 *   7. Return JSON response (or structured error)
 *
 * Guest users and signed-in users both flow through Convex authorization. The
 * bearer token determines which backend actor owns the requested project.
 *
 * Not suitable for streaming routes (chat-v2) — those need manual lifecycle
 * management via `onStreamComplete` because the Response is returned before
 * the stream finishes.
 */
/**
 * Connection-layer core, extracted from `withEphemeralConnection` so the
 * public `/v1/*` adapters can reuse the exact same authorize -> connect -> run
 * pipeline against a body they synthesize from path params, then format the
 * result/error into the public envelope themselves. Takes an already-read
 * `rawBody`, runs `fn` against the live manager, and returns the raw result (or
 * throws a `WebRouteError`). It does NOT touch the HTTP response — callers own
 * success/error formatting (internal `webError` vs the v1 envelope).
 */
export async function runEphemeralConnection<S extends z.ZodTypeAny, T>(
  c: any,
  rawBody: Record<string, unknown>,
  schema: S,
  fn: (
    manager: InstanceType<typeof MCPClientManager>,
    body: z.infer<S>,
    /** See `createAuthorizedManager`'s `tolerateServerRefusals`. */
    refusedServers: Record<string, unknown>,
  ) => Promise<T>,
  options?: {
    timeoutMs?: number;
    /** False forbids personal plugin placement even when the host has a Computer. */
    pluginComputerRuntime?: boolean;
    guestUnsupportedMessage?: string;
    tolerateServerRefusals?: boolean;
    rpcLogger?: ReturnType<typeof createHostedRpcLogCollector>["rpcLogger"];
    httpLogger?: ReturnType<typeof createHostedRpcLogCollector>["httpLogger"];
    /** See `createManualHostedConnection`'s option of the same name. */
    hostConfigForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<Record<string, unknown> | undefined>;
    /** See `createManualHostedConnection`'s option of the same name. */
    accountSetRefusal?: string;
    connectionIdSetsForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<ConnectionIdSets | undefined>;
    /** See `createManualHostedConnection`'s option of the same name. */
    inputAnswersForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<InputAnswerResolver | undefined>;
    /** See `createAuthorizedManager`'s option of the same name. */
    observeFeatures?: boolean;
  },
): Promise<T> {
  const { manager, body, refusedServers } = await createManualHostedConnection(
    c,
    rawBody,
    schema,
    options,
  );

  const signal = serverCheckScope.getStore();
  let disconnecting: Promise<void> | undefined;
  const disconnect = () => (disconnecting ??= manager.disconnectAllServers());
  const onAbort = () => {
    void disconnect().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    return await fn(manager, body, refusedServers ?? {});
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await disconnect();
  }
}

/**
 * Authorize and create a hosted ephemeral MCP manager without binding it to the
 * HTTP response lifecycle. Use only when the caller will keep the manager alive
 * after returning a Response, and will explicitly disconnect it when background
 * work settles.
 */
export async function createManualHostedConnection<S extends z.ZodTypeAny>(
  c: any,
  rawBody: Record<string, unknown>,
  schema: S,
  options?: {
    runBearer?: RunBearer;
    mockPin?: { mockServerId: string; mockVersion: number };
    journeyBinding?: MockRunBinding;
    journeyReferencePin?: { serverId: string; version: string };
    /** See `createAuthorizedManager`; no MCP initialization before authorization. */
    lazyConnect?: boolean;
    timeoutMs?: number;
    /** False forbids personal plugin placement even when the host has a Computer. */
    pluginComputerRuntime?: boolean;
    guestUnsupportedMessage?: string;
    rpcLogger?: ReturnType<typeof createHostedRpcLogCollector>["rpcLogger"];
    httpLogger?: ReturnType<typeof createHostedRpcLogCollector>["httpLogger"];
    /**
     * Per-server MRTR (`input_required`) collector factory (MCP 2026-07-28
     * §12.5). Threaded to `createAuthorizedManager` so a hosted DIRECT op
     * (tools/execute, prompts/get, resources/read) can suspend a modern
     * `input_required` round to the durable continuation store instead of
     * blocking the worker. Registered SYNCHRONOUSLY at construction (same
     * microtask discipline as `elicitationCallback`) so `buildCapabilities`
     * advertises `elicitation` on the initialize wire. Omit to leave the
     * connection on today's non-MRTR path.
     */
    extensionRequestHandlers?: NonNullable<
      ConstructorParameters<typeof MCPClientManager>[1]
    >["extensionRequestHandlers"];
    mrtrInputCollectorForServer?: (
      serverId: string,
      organizationId?: string | null,
      connectionId?: string,
    ) => MrtrInputCollector | undefined;
    mrtrInputOptionsForServer?: (
      serverId: string,
    ) => Parameters<MCPClientManager["setMrtrInputCollector"]>[2];
    /** See `createAuthorizedManager`'s option of the same name. */
    advertiseSkillsExtension?: boolean;
    /**
     * The host config this connection executes under, when the caller knows it.
     *
     * AUTHORITATIVE over the body's pins, field by field — the same rule the
     * chat path applies to a scenario turn. An eval body carries pins derived
     * from whichever host is ACTIVE in the browser, which is not necessarily
     * the host the run executes under (an environment pins its own), so
     * without this a run could negotiate one protocol version while its tool
     * visibility came from another host entirely.
     *
     * Absent leaves today's behavior exactly as it was: the body's pins stand.
     */
    hostConfig?: Record<string, unknown>;
    /**
     * Same thing, for callers that only learn WHICH host from the body — and
     * cannot read it themselves, because the body is a stream this helper
     * consumes. Ignored when `hostConfig` is supplied. Returning `undefined`
     * means "this request names no host", which keeps the body's pins.
     */
    hostConfigForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<Record<string, unknown> | undefined>;
    accountSetRefusal?: string;
    /** The accounts each server runs with, for a launcher that has a saved choice. */
    connectionIdSetsForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<ConnectionIdSets | undefined>;
    /** An eval's replies to a server's questions, loaded before any server is connected. */
    inputAnswersForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<InputAnswerResolver | undefined>;
    /** See `createAuthorizedManager`'s option of the same name. */
    tolerateServerRefusals?: boolean;
    /** See `createAuthorizedManager`'s option of the same name. */
    observeFeatures?: boolean;
  },
): Promise<{
  manager: InstanceType<typeof MCPClientManager>;
  body: z.infer<S>;
  convexAuthToken: string;
  serverNamesById?: Record<string, string>;
  /** See `createAuthorizedManager`'s `tolerateServerRefusals`. */
  refusedServers?: Record<string, unknown>;
  authorizedServerConfigs?: Record<string, MCPServerConfig>;
  authorizedServerIdentities?: Record<string, unknown>;
}> {
  // Both guest and signed-in actors flow through the same Convex
  // authorization path: the bearer token (guest JWT or WorkOS bearer) is
  // forwarded to /web/authorize-batch, which dispatches to the right
  // authorize* query based on the JWT issuer. Routes that legitimately
  // gate guests out (e.g. evals) opt in via `guestUnsupportedMessage`.
  if (options?.guestUnsupportedMessage && c.get("guestId")) {
    throw new WebRouteError(
      403,
      ErrorCode.FEATURE_NOT_SUPPORTED,
      options.guestUnsupportedMessage,
    );
  }

  // Under WorkOS API-key auth the raw `sk_` bearer is useless against
  // Convex's JWT-only surfaces (`/web/oauth/force-refresh` inside the
  // 401-refresh closure, reveal-secrets fallback). Swap in the short-lived
  // delegated JWT so every bearer-forwarding path downstream of
  // `createAuthorizedManager` works for API-key callers. JWT callers get
  // their original bearer back unchanged. `authorizeBatch` is unaffected
  // either way — `buildConvexAuthHeaders` branches on `authMethod`, not on
  // this value.
  const bearerToken = options?.runBearer
    ? bearerNow(options.runBearer)
    : await getConvexBearerForRequest(c);
  // The manager can outlive an exchanged token, so its 401 refresh resolves
  // the bearer again when it runs.
  const refreshBearer = exchangedBearerResolver(c);
  const body = parseWithSchema(schema, rawBody);
  // Cast for internal plumbing — all web schemas include projectId + serverId(s).
  // The strongly-typed `body` is passed through to `fn` unchanged.
  const raw = body as Record<string, unknown>;
  const { serverIds, oauthTokens, serverNames } = resolveConnectionParams(raw);
  // A request pinned to one saved account (a task) connects only that server.
  const pinnedSets =
    typeof raw.connectionId === "string" && typeof raw.serverId === "string"
      ? { [raw.serverId]: [raw.connectionId] }
      : undefined;
  if (pinnedSets && serverIds.some((id) => !pinnedSets[id])) {
    throw new WebRouteError(403, ErrorCode.FORBIDDEN, SAVED_ACCOUNT_UNAVAILABLE);
  }
  const chosenSets = pinnedSets
    ? undefined
    : await options?.connectionIdSetsForBody?.(rawBody);
  const inputAnswers = await options?.inputAnswersForBody?.(rawBody);
  const timeoutMs = options?.timeoutMs ?? WEB_CALL_TIMEOUT_MS;
  const accessScope =
    raw.accessScope === "project_member" || raw.accessScope === "chat_v2"
      ? raw.accessScope
      : undefined;
  const scenarioId =
    typeof raw.scenarioId === "string" && raw.scenarioId.trim()
      ? raw.scenarioId
      : undefined;
  const accessVersion =
    typeof raw.accessVersion === "number" && Number.isFinite(raw.accessVersion)
      ? raw.accessVersion
      : undefined;
  const { initializePins, mcpProtocolVersionsByServerId } =
    extractMcpInitializeOptions(raw);

  // Enterprise-managed authorization policy. Scenario-scoped connections are
  // share-token-reachable, so the policy is read from the SERVER-side
  // scenario host config (fail closed on fetch failure — connecting with an
  // unknown policy could downgrade an unconfigured auto server onto the
  // discover/OAuth ladder). All other manual connections are the caller's
  // own session; the strictly-validated body value is self-tampering only.
  let xaaPolicy: XaaEnterprisePolicy | undefined;
  if (scenarioId) {
    const runtime = await fetchScenarioRuntimeConfig({
      scenarioId,
      bearer: bearerToken,
    });
    if (!runtime.ok) {
      throw new WebRouteError(
        runtime.status >= 500 ? 502 : runtime.status,
        ErrorCode.INTERNAL_ERROR,
        `Couldn't load this scenario's settings, so the connection was stopped to avoid running with the wrong authorization policy. ${runtime.error}`,
      );
    }
    xaaPolicy = xaaPolicyFromMcpProfile(runtime.config.mcpProfile);
  } else {
    // Read from the PRE-PARSE raw body, not the schema-parsed `raw`: most
    // route schemas are stripping z.objects, and a schema that forgot to
    // declare xaaPolicy would silently drop enforcement (fail-open). The
    // strict gate below still 409s on anything malformed.
    xaaPolicy = parseXaaPolicyValue(rawBody.xaaPolicy);
  }

  // The run's own host, when the caller resolved one, is authoritative over
  // whatever pins the body carried — see `options.hostConfig`. Nothing changes
  // for a caller that passes none.
  const runHostConfig =
    options?.hostConfig ??
    (options?.hostConfigForBody
      ? await options.hostConfigForBody(rawBody)
      : undefined);
  const hostPins = runHostConfig
    ? buildHostConnectionPins(runHostConfig, timeoutMs)
    : undefined;
  // A host that declares enterprise-managed authorization decides it for the
  // run, exactly as the scenario branch above lets a published host decide it.
  // Reading it from the body instead would let a browser pointed at a
  // different client downgrade this run onto the discover/OAuth ladder — the
  // one connection fact where losing the host's word is a security question
  // rather than a fidelity one. Only a host that ASKS for it overrides; an
  // absent policy leaves the body's value alone.
  if (runHostConfig) {
    xaaPolicy =
      xaaPolicyFromMcpProfile(
        (runHostConfig as { mcpProfile?: unknown }).mcpProfile,
      ) ?? xaaPolicy;
  }
  // REPLACE, not merge — see the note in `host-connection-pins.ts`. A body pin
  // the run's host is silent about is still active-host drift.
  const merged = hostPins
    ? {
        initializePins: hostPins.initializePins,
        mcpProtocolVersionsByServerId: hostPins.mcpProtocolVersionsByServerId,
      }
    : { initializePins, mcpProtocolVersionsByServerId };
  // The conformance knobs are suppression switches, so a host wanting the full
  // behavior has to REMOVE a body pin rather than merely not set one — which
  // is what these two overlays do, and why they are not part of the merge
  // above. Same pair the chat path applies to a scenario turn.
  // Typed as the MANAGER's own pin shape: the conformance overlays below add
  // suppression switches a host-derived pin object has no field for, and
  // inferring their generic from the narrow type drops every knob they were
  // called to apply.
  const basePins: NonNullable<
    Parameters<typeof createAuthorizedManager>[7]
  >["initializePins"] = merged.initializePins;
  const effectiveInitializePins = runHostConfig
    ? applyHostConformanceKnobs(
        applyHostParamMirroring(
          basePins,
          mirrorToolParamHeadersFromMcpProfile(runHostConfig.mcpProfile),
        ),
        conformanceKnobsFromMcpProfile(runHostConfig.mcpProfile),
      )
    : merged.initializePins;

  const {
    manager,
    refusedServers,
    serverNamesById,
    authorizedServerConfigs,
    authorizedServerIdentities,
  } = await createAuthorizedManager(
    callerContextFromHono(c),
    bearerToken,
    raw.projectId as string,
    serverIds,
    hostPins?.timeoutMs ?? timeoutMs,
    oauthTokens,
    // The run's host wins, for the same reason its protocol pins do: the body's
    // capabilities come from whichever host the browser had active. Falls back
    // to the body when the host declares none, so a caller that legitimately
    // sends its own set (an ad-hoc connection with no host) is unaffected.
    (runHostConfig ? hostClientCapabilities(runHostConfig) : undefined) ??
      (raw.clientCapabilities as Record<string, unknown> | undefined),
    {
      ...(options?.mockPin && { mockPin: options.mockPin }),
      ...(options?.journeyBinding && { journeyBinding: options.journeyBinding }),
      ...(options?.journeyReferencePin && { journeyReferencePin: options.journeyReferencePin }),
      pluginComputerRuntime:
        options?.pluginComputerRuntime !== false && !!runHostConfig?.computer,
      ...(options?.lazyConnect ? { lazyConnect: true } : {}),
      ...(pinnedSets
        ? { connectionIdSets: pinnedSets, accountSetRefusal: SAVED_ACCOUNT_UNAVAILABLE }
        : chosenSets
          ? { connectionIdSets: chosenSets, accountSetRefusal: options?.accountSetRefusal }
          : {}),
      accessScope,
      ...(refreshBearer ? { refreshBearer } : {}),
      scenarioId,
      accessVersion,
      ...(options?.advertiseSkillsExtension
        ? { advertiseSkillsExtension: true }
        : {}),
      rpcLogger: options?.rpcLogger,
      httpLogger: options?.httpLogger,
      serverNames,
      initializePins: effectiveInitializePins,
      mcpProtocolVersionsByServerId: merged.mcpProtocolVersionsByServerId,
      ...(hostPins?.requestTimeoutByServerId
        ? { requestTimeoutByServerId: hostPins.requestTimeoutByServerId }
        : {}),
      xaaPolicy,
      // Resolve the XAA issuer here (we hold the request `Context`) so the
      // manager builder can mint Cross-App Access tokens for `useXaa` servers.
      xaaIssuer: resolveXaaIssuer(c, HOSTED_MODE),
      // MRTR direct-op suspend collector (PR4). Registered synchronously with
      // the same microtask discipline as `elicitationCallback` so `elicitation`
      // is advertised before the constructor's connects run.
      extensionRequestHandlers: options?.extensionRequestHandlers,
      ...(inputAnswers
        ? {
            inputAnswers,
            pluginForms: await evalPluginForms(
              bearerToken,
              runHostConfig,
              raw.hostConfigOverride as Record<string, unknown> | undefined,
            ),
          }
        : {}),
      ...(options?.mrtrInputCollectorForServer
        ? { mrtrInputCollectorForServer: options.mrtrInputCollectorForServer }
        : {}),
      mrtrInputOptionsForServer: options?.mrtrInputOptionsForServer,
      ...(options?.tolerateServerRefusals
        ? { tolerateServerRefusals: true }
        : {}),
      ...(options?.observeFeatures ? { observeFeatures: true } : {}),
    },
  );

  if (typeof runHostConfig?.hostConfigId === "string" && typeof runHostConfig.hostId === "string") setManagerResourceHostConfig(manager, runHostConfig.hostConfigId, runHostConfig.hostId);
  return {
    manager,
    body: body as z.infer<S>,
    convexAuthToken: bearerToken,
    serverNamesById,
    ...(refusedServers ? { refusedServers } : {}),
    ...(authorizedServerConfigs ? { authorizedServerConfigs } : {}),
    ...(authorizedServerIdentities ? { authorizedServerIdentities } : {}),
  };
}

/**
 * Opts a single server into per-request `"debug"` logging for the duration of
 * one ephemeral operation, so its `notifications/message` records land in the
 * hosted RPC log collector.
 *
 * Direct hosted ops (tools/execute, prompts/get, resources/read, ...) are a
 * single request/response — there is no persistent session for a human to
 * flip a log level on later, so per §11.3 "surfacing" this opts the server
 * into the SAME default the legacy auto-`debug` connect gate already applies
 * (`MCPClientManager.connectToServer`): request `"debug"` for this op only
 * (torn down with the ephemeral connection in the route's `finally`, so it
 * never persists).
 *
 * `setPerRequestLogLevel` is called UNCONDITIONALLY — no `getLoggingMechanism`
 * guard — because that guard races the connect lifecycle: the manager
 * constructor kicks off connects in a microtask, so `getLoggingMechanism`
 * evaluated here (before the first manager op) can observe an unpopulated
 * `liveClientStates` and return `"none"`, silently skipping the opt-in for a
 * modern server. Calling unconditionally is safe: `setPerRequestLogLevel` only
 * stores the level (read live once the client exists), so it works before
 * connect, and it is inert on the legacy era — the `LogLevelMetaClient`
 * decorator injects the `_meta` level only when `getProtocolEra() === "modern"`
 * (legacy servers stream via the connect-time gate instead).
 *
 * We do NOT tee `onLogMessage` into the collector: the manager's configured
 * `rpcLogger` (the logging transport wrapper) already records every received
 * `notifications/message` as `{ serverId, direction: "receive", message }`
 * into this same collector, so a tee here would double every log record in
 * `_rpcLogs`. For the modern era those records are delivered inline within the
 * originating request's response, so by the time the route's manager call
 * resolves they have already reached the collector — BEFORE
 * `runEphemeralConnection`'s `finally` disconnects the server.
 */
function forwardLogMessagesInto(
  manager: InstanceType<typeof MCPClientManager>,
  rpcCollector: ReturnType<typeof createHostedRpcLogCollector> | undefined,
) {
  return (serverId: string) => {
    if (!rpcCollector) return;
    manager.setPerRequestLogLevel(serverId, "debug");
  };
}

/**
 * The egress guard's refusal as a 400, when one is anywhere in `error`'s chain.
 *
 * The MCP client wraps a refused dial in its own connect error — the refusal
 * sits on `cause`, or on `streamableCause` when the SSE fallback failed after
 * it — so a check of the top-level error alone would miss the common case.
 * The guard's message is written to be shown to the caller; its `cause` is
 * not, and stays out. A `WebRouteError` is a decision some other layer already
 * made, and keeps it.
 */
function blockedEgressRouteError(error: unknown): WebRouteError | undefined {
  if (error instanceof WebRouteError) return undefined;
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length > 0 && seen.size < 8) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if (current instanceof BlockedEgressTargetError) {
      return new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        current.message,
      );
    }
    try {
      pending.push(
        (current as { cause?: unknown }).cause,
        (current as { streamableCause?: unknown }).streamableCause,
      );
    } catch {
      // A value whose getters throw has no chain worth reading.
    }
  }
  return undefined;
}

/**
 * The route error for a failure of one dialed MCP server: the egress guard's
 * refusal first (400, the caller's to change: MJ-020, MJ-021), then
 * `mapTargetServerError`. `withEphemeralConnection`'s catch and the batch
 * routes that report one server's failure inside a 200 answer through this
 * same function, so a server fails the same way inside a batch as on its own
 * request.
 */
export function mapEphemeralServerFailure(error: unknown): WebRouteError {
  return mapTargetServerError(blockedEgressRouteError(error) ?? error);
}

export async function withEphemeralConnection<S extends z.ZodTypeAny, T>(
  c: any,
  schema: S,
  fn: (
    manager: InstanceType<typeof MCPClientManager>,
    body: z.infer<S>,
    /**
     * Registers log-notification forwarding for one server into this
     * request's hosted RPC log collector. Call before the manager op that
     * may trigger server-side logging (tool execute, resource read, prompt
     * get, ...). No-op when RPC log collection is disabled for this route.
     */
    forwardLogMessages: (serverId: string) => void,
    /**
     * Servers the connection left out, each with the error its own request
     * would have thrown. Empty unless `tolerateServerRefusals` is set; a
     * route that sets it answers for these servers itself.
     */
    refusedServers: Record<string, unknown>,
  ) => Promise<T>,
  options?: {
    connectAttempt?: ConnectAttempt;
    beforeOperation?: (body: z.infer<S>) => Promise<void>;
    timeoutMs?: number;
    /** False forbids personal plugin placement even when the host has a Computer. */
    pluginComputerRuntime?: boolean;
    rpcLogs?: boolean;
    guestUnsupportedMessage?: string;
    /** See `createAuthorizedManager`'s option of the same name. */
    tolerateServerRefusals?: boolean;
    /** See `createAuthorizedManager`'s option of the same name. */
    observeFeatures?: boolean;
    /** See `createManualHostedConnection`'s option of the same name. */
    hostConfigForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<Record<string, unknown> | undefined>;
    /** See `createManualHostedConnection`'s option of the same name. */
    connectionIdSetsForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<ConnectionIdSets | undefined>;
    /** See `createManualHostedConnection`'s option of the same name. */
    inputAnswersForBody?: (
      rawBody: Record<string, unknown>,
    ) => Promise<InputAnswerResolver | undefined>;
    /**
     * Runs on the raw body after it is read and BEFORE it is parsed or any
     * server is connected. The hook an environment launch uses to resolve its
     * closed server set and prime the connection batch from it (it may mutate
     * `rawBody`). A throw is answered like any other failure of the route.
     */
    beforeConnect?: (rawBody: Record<string, unknown>) => Promise<void>;
    /**
     * A further reduction of the log envelope attached to a SUCCESSFUL
     * response, applied after the hosted default (see
     * {@link attachHostedRouteLogs}). The hosted validate route uses it to
     * report received frames by their envelope as well (MJ-001).
     */
    redactSuccessLogs?: (
      logs: Record<string, unknown> | undefined,
    ) => Record<string, unknown> | undefined;
  },
) {
  let rpcCollector: ReturnType<typeof createHostedRpcLogCollector> | undefined;

  try {
    // Read body once — Hono streams can only be consumed once
    const rawBody = await readJsonBody<Record<string, unknown>>(c);
    if (options?.rpcLogs !== false) {
      rpcCollector = createHostedRpcLogCollector(rawBody);
    }
    if (options?.beforeConnect) {
      await options.beforeConnect(rawBody);
    }

    const result = await runEphemeralConnection(
      c,
      rawBody,
      schema,
      async (manager, body, refusedServers) => {
        await options?.beforeOperation?.(body);
        // A failure's sign-in challenge is stamped with the connection's
        // effective auth method here, where the server is known; the error
        // mapping below has no server context.
        return withStampedAuthChallenge(
          manager,
          typeof (body as { serverId?: unknown })?.serverId === "string"
            ? (body as { serverId: string }).serverId
            : undefined,
          () =>
            fn(
              manager,
              body,
              forwardLogMessagesInto(manager, rpcCollector),
              refusedServers,
            ),
        );
      },
      {
        timeoutMs: options?.timeoutMs,
        pluginComputerRuntime: options?.pluginComputerRuntime,
        guestUnsupportedMessage: options?.guestUnsupportedMessage,
        tolerateServerRefusals: options?.tolerateServerRefusals,
        observeFeatures: options?.observeFeatures,
        rpcLogger: rpcCollector?.rpcLogger,
        httpLogger: rpcCollector?.httpLogger,
        hostConfigForBody: options?.hostConfigForBody,
        connectionIdSetsForBody: options?.connectionIdSetsForBody,
        inputAnswersForBody: options?.inputAnswersForBody,
      },
    );

    return c.json(
      attachHostedRouteLogs(result, rpcCollector, options?.redactSuccessLogs),
      200,
    );
  } catch (error) {
    // `mapTargetServerError`, not `mapRuntimeError`: every route built on this
    // helper dials the caller's OWN MCP server, and a connection-class failure
    // left as `502 SERVER_UNREACHABLE` / `504 TIMEOUT` is exactly what the
    // hosted edge replaces with its own error page — discarding the JSON
    // envelope that carries the reason, so the browser was left with a bare
    // "Request failed (502)" and no way to learn why (BB-48). The downgrade to
    // 424 still requires the message to positively name an MCP server, so this
    // helper's other failing hop — `authorizeServer`'s fetch to MCPJam's own
    // Convex deployment — keeps its 5xx and keeps paging us.
    //
    // A target the egress guard refused is the caller's to change, not a
    // connection that failed: 400, with the guard's own message
    // (MJ-020, MJ-021). See `mapEphemeralServerFailure`.
    //
    // Hosted, what the response says about the failure is then reduced for
    // every route on this helper (MJ-001) — see `projectRouteFailure`.
    const projected = projectRouteFailure(
      mapEphemeralServerFailure(error),
      error,
      rpcCollector?.buildEnvelope() as Record<string, unknown> | undefined,
    );
    const attempt = options?.connectAttempt;
    if (attempt && projected.routeError.normalized) {
      projected.routeError.normalized = withConnectFailure(
        projected.routeError.normalized,
        error,
        attempt,
      );
      // The header and request log carry the route verdict separately.
      if (attempt.inProcessMock && projected.routeError.origin === "user_server") {
        projected.routeError.origin = "ambiguous";
      }
    }
    return webErrorFromRoute(c, projected.routeError, projected.logs);
  }
}

/**
 * A successful MCP route's payload with its hosted log envelope attached.
 *
 * Hosted, the HTTP exchanges in that envelope are always reduced (MJ-001):
 * response headers to an allowlist, request header values to the protocol
 * headers — so neither another server's headers nor a value from the stored
 * server config reaches the response. `redact`, when given, reduces the
 * envelope further; it runs after the default and cannot undo it. Outside
 * hosted mode only `redact` applies.
 */
export function attachHostedRouteLogs<T>(
  payload: T,
  collector: ReturnType<typeof createHostedRpcLogCollector> | undefined,
  redact?: (
    logs: Record<string, unknown> | undefined,
  ) => Record<string, unknown> | undefined,
): T {
  const response = attachHostedRpcLogs(payload, collector);
  if (
    response === payload ||
    !response ||
    typeof response !== "object" ||
    (!HOSTED_MODE && !redact)
  ) {
    return response as T;
  }
  const { _rpcLogs, _httpLogs, ...rest } = response as Record<string, unknown>;
  let logs: Record<string, unknown> | undefined = {
    ...(_rpcLogs !== undefined ? { _rpcLogs } : {}),
    ...(_httpLogs !== undefined ? { _httpLogs } : {}),
  };
  if (HOSTED_MODE) logs = projectHostedSuccessLogs(logs);
  if (redact) logs = redact(logs);
  return { ...rest, ...logs } as T;
}

/**
 * A failed MCP route's mapped error and log envelope, as the response may
 * report them. Hosted, through `projectHostedRouteFailure` (MJ-001); outside
 * hosted mode, unchanged. Every route built on `withEphemeralConnection` and
 * the direct-operation helper answers its failures through this.
 */
export function projectRouteFailure(
  routeError: WebRouteError,
  error: unknown,
  logs: Record<string, unknown> | undefined,
): { routeError: WebRouteError; logs: Record<string, unknown> | undefined } {
  return HOSTED_MODE
    ? projectHostedRouteFailure(routeError, error, logs)
    : { routeError, logs };
}

// Re-export commonly used error utilities for convenience
export {
  ErrorCode,
  WebRouteError,
  webError,
  parseErrorMessage,
  mapRuntimeError,
  mapTargetServerError,
  webErrorFromRoute,
  assertBearerToken,
  readJsonBody,
  parseWithSchema,
};
