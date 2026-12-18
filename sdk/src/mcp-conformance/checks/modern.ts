/**
 * Modern-era (2026-07-28) MUST checks — Phase 7 §15.3.
 *
 * Everything here is on the RAW evidence path: each check asserts something
 * only the wire can prove — a header the official client refuses to send, a
 * member the client consumes and hides before app code sees it, or an HTTP
 * status the client folds into an in-band error. The client-provable modern
 * evidence lives with the other client checks (`modern-client-handshake` in
 * `core.ts`).
 *
 * Two authoring rules this module follows everywhere:
 *
 *   1. **HTTP status and in-band JSON-RPC code are SEPARATE facts.** On the
 *      modern wire an HTTP 400 arrives WITH a well-formed JSON-RPC error body,
 *      and the SDK surfaces that body in-band as a `ProtocolError` — so
 *      official-client evidence alone cannot tell "400 + -32020" from
 *      "200 + -32020". Checks report both facts independently and only
 *      assert a status when the spec requires one.
 *   2. **Hostile framing never goes through a client.**
 *      `TransportSendOptions.headers` skips reserved header names, so a probe
 *      that needs a wrong `Mcp-Method` / `Mcp-Name` / `MCP-Protocol-Version`
 *      MUST build the request itself (see `raw-http.ts`).
 *
 * The spec's HTTP status mapping for ladder-produced errors (the statuses
 * asserted below) is: -32020 HeaderMismatch ⇒ 400, -32022
 * UnsupportedProtocolVersion ⇒ 400, -32021 MissingRequiredClientCapability ⇒
 * 400, -32601 MethodNotFound ⇒ 404. For a missing resource, the spec requires
 * -32602 without specifying an HTTP status.
 */

import { ownOrShared, progressToolFor } from "../own-probe.js";
import {
  DiscoveryResultError,
  discoveryErrorMessage,
  discoveryFieldProblems,
  requireCompleteDiscovery,
} from "../../discovery-result.js";
import {
  checkTimedOutDetails,
  checkTimedOutMessage,
  isRequestTimeoutError,
} from "../../conformance-timeout.js";
import { READINESS_CATALOG } from "../../conformance-catalog.js";
import { isUnansweredRequest, isUnreachable } from "./request-errors.js";
import type {
  MCPReadinessOutcome,
  MCPCheckSkipReason,
  MCPCheckId,
  MCPCheckResult,
  RawHttpCheckContext,
} from "../types.js";
import { CHECK_ERAS } from "../types.js";
import { legacyInitializeVersion } from "./legacy-initialize-version.js";
import { gradeToolOutputSchemas } from "./tool-output-schema.js";
import { runLegacyToolOutputSchemaCheck } from "./legacy-tool-output-schema.js";
import { readUnsupportedVersionData } from "./unsupported-version-data.js";
import {
  firstTaggedBeforeAck,
  tagMatchesSubscription,
} from "./subscription-ack-order.js";
import {
  SERVER_INFO_META_KEY,
  isWellFormedIdentity,
  readServerIdentity,
} from "../server-identity.js";
import {
  blockedResult,
  errorMessage,
  eraSkipMessage,
  failedResult,
  passedResult,
  couldNotRunResult,
  notApplicableResult,
} from "./helpers.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcResult,
  logRecords,
  mcpParamHeaders,
  MAX_TOOLS_LIST_PAGES,
  modernHeaders,
  modernRequestBody,
  isDispatchedEvent,
  isHeaderMismatch,
  mirroredToolCall,
  rawRequest,
  walkToolsList,
  type ToolsListWalk,
  type ToolsListWalkTermination,
  type JsonRpcErrorShape,
  type RawHttpResult,
} from "../raw-http.js";
import {
  runNoServerRequestsOnStream,
  serverRequest,
} from "./server-requests-on-stream.js";
import { probeStateOnlyRounds } from "../raw-request-state.js";
import {
  needsSetupDetails,
  type ConformanceInputKey,
} from "../../conformance-input.js";
import {
  badToolArgsMessage,
  checkToolArgs,
} from "../../conformance-tool-args.js";
import { scanXMcpHeaderDeclarations } from "../../mcp-client-manager/mcp-header-mirror.js";
import { MCP_TASKS_EXTENSION_ID } from "../../mcp-client-manager/tasks-dispatch.js";
import {
  runResultTypeCheck,
  runResultTypeKnownCheck,
  seenResultTypeFailure,
} from "./result-type.js";
import {
  runInputRequiredMethodsCheck,
  unansweredInputRequiredResult,
} from "./input-required-methods.js";
import {
  templateMayMatch,
  walkResourceTemplates,
  type TemplateListing,
} from "./resource-templates.js";
import { runParamHeaderBase64Check } from "./param-header-base64.js";
import {
  runParamHeaderMissingCheck,
  withoutCustomHeader,
} from "./param-header-missing.js";
import { runParamHeaderNotExpectedWhenAbsentCheck } from "./param-header-not-expected-when-absent.js";
import { runMissingClientCapabilitiesCheck } from "./missing-client-capabilities.js";
import { runMissingEnvelopeStatusCheck } from "./missing-envelope-status.js";
import { runMissingProtocolVersionCheck } from "./missing-protocol-version.js";
import { runMissingMetaCheck } from "./missing-meta.js";
import {
  MISSING_NAME_HEADER,
  runMissingNameHeaderErrorCodeCheck,
} from "./missing-name-header.js";
import {
  gradeProgressValues,
  noProgressProbeResult,
  runLegacyProgressCheck,
  type ProgressGrader,
} from "./progress-values.js";
import { gradeProgressToken } from "./progress-token.js";
import { gradeProgressOrdering } from "./progress-only-while-in-progress.js";
import { runMissingNameHeaderStatusCheck } from "./missing-name-header-status.js";
import {
  MISMATCH_PROBE_REQUEST_ID,
  runParamHeaderMismatchRejectedCheck,
} from "./param-header-mismatch-rejected.js";
import {
  INPUT_REQUEST_CAPABILITIES,
  couldNotRunOnTimeout,
  runInputRequestKindsCheck,
} from "./input-request-kinds.js";
import { runParamHeaderMismatchCheck } from "./param-header-mismatch.js";
import {
  answerRecorder,
  runServerRequestsUseMrtrCheck,
} from "./server-requests-use-mrtr.js";
import {
  replyTo,
  runInputRequestKeysUniqueCheck,
} from "./input-request-keys-unique.js";
import {
  STREAM_NOTIFICATIONS_LOG_LEVEL,
  STREAM_NOTIFICATIONS_PROGRESS_TOKEN,
  runStreamNotificationsCheck,
} from "./stream-notifications.js";
import {
  compareAcknowledgedFilter,
  checkSubscriptionFilter,
  isSubscriptionNotificationMethod,
  observeListenStream,
  subscriptionTagOf,
  LISTEN_METHOD,
  LISTEN_OBSERVATION_WINDOW_MS,
  SUBSCRIPTION_ACK_METHOD,
  type ListenObservation,
  type SubscriptionFilterWire,
  type SubscriptionNotificationMethod,
} from "../raw-listen.js";

/** Wire revision the modern checks frame their probes with when unpinned. */
export const MODERN_WIRE_VERSION = "2026-07-28";

/** A protocol version no server supports — for the unsupported-version probe. */
const UNSUPPORTED_WIRE_VERSION = "1999-01-01";

const HEADER_MISMATCH = -32020;
const MISSING_CLIENT_CAPABILITY = -32021;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/**
 * Methods present in the 2025 registry and ABSENT from the 2026 one, i.e.
 * removed by the revision rather than merely unimplemented. `completion/complete`
 * is deliberately NOT here: it survives into 2026, so a -32601 for it means
 * "not implemented", which is not a conformance failure.
 */
const REMOVED_MODERN_METHODS = [
  "initialize",
  "ping",
  "logging/setLevel",
  "resources/subscribe",
  "resources/unsubscribe",
] as const;

/** Result members every cacheable modern result must carry (SEP-2549). */
const CACHE_HINT_FIELDS = ["ttlMs", "cacheScope"] as const;

/**
 * The SIX operations whose `resultType: "complete"` results MUST carry caching
 * hints, per the 2026-07-28 caching utility. SEP-2549 originally named five;
 * the shipped revision adds `server/discover`, and `resources/templates/list`
 * and `resources/read` were never probed by the original check at all.
 *
 * `capability` is the advertisement that has to be present before the
 * operation is probed — asking a server for a primitive family it never
 * declared produces an error, not an uncached result.
 */
const CACHEABLE_OPERATIONS = [
  { method: "server/discover", capability: undefined, paginated: false },
  { method: "tools/list", capability: "tools", paginated: true },
  { method: "prompts/list", capability: "prompts", paginated: true },
  { method: "resources/list", capability: "resources", paginated: true },
  {
    method: "resources/templates/list",
    capability: "resources",
    paginated: true,
  },
  { method: "resources/read", capability: "resources", paginated: false },
] as const satisfies ReadonlyArray<{
  method: string;
  capability: string | undefined;
  paginated: boolean;
}>;

/**
 * The cacheable operations that PAGINATE, gated on advertised capabilities.
 *
 * Derived from {@link CACHEABLE_OPERATIONS} rather than listed again: the
 * page-consistency check used to keep its own three-method list, so
 * `resources/templates/list` — added to the cacheable set by this very work,
 * paginated (`PaginatedRequestParams`, `nextCursor`) and carrying `cacheScope`
 * — was never walked. A server could flip scope across template pages and pass.
 * One list, one truth.
 */
function paginatedCacheableMethods(
  capabilities: Record<string, unknown>
): string[] {
  return CACHEABLE_OPERATIONS.filter(
    (operation) =>
      operation.paginated &&
      (operation.capability === undefined ||
        capabilities[operation.capability] !== undefined)
  ).map((operation) => operation.method);
}

/**
 * Pages walked when checking cacheScope consistency. Small on purpose: this
 * asserts that the scope does not CHANGE, which two pages already establish,
 * and a run must not walk a large catalogue to say so.
 */
const MAX_CACHE_SCOPE_PAGES = 4;

/** The only two values `cacheScope` may take. */
const CACHE_SCOPES = ["public", "private"] as const;

/**
 * Hints are required on COMPLETE results only. An `input_required` interim
 * result is explicitly "not cacheable and carries no caching hints", and a
 * `task` result belongs to the tasks extension rather than this list — so
 * grading either against the hint requirement would invent one.
 */
const COMPLETE_RESULT_TYPE = "complete";

export type ModernCheckId = keyof typeof MODERN_CHECK_METADATA;

type CheckMeta = Pick<
  MCPCheckResult,
  "id" | "category" | "title" | "description"
>;

const MODERN_CHECK_METADATA = {
  "modern-server-discover": {
    id: "modern-server-discover",
    category: "protocol",
    title: "Modern Server Discovery",
    description:
      "server/discover returns the supported protocol versions, capabilities, and server identity.",
  },
  "modern-result-type-present": {
    id: "modern-result-type-present",
    category: "protocol",
    title: "Modern Result Type",
    description:
      "Every modern result carries the wire member resultType. Tool results the run already got are read too.",
  },
  "modern-result-type-known": {
    id: "modern-result-type-known",
    category: "protocol",
    title: "Known Result Types",
    description:
      "Every modern resultType is a value the server supports: complete or input_required, plus task when it advertises the tasks extension. Tool results the run already got are read too.",
  },
  "modern-input-required-only-on-mrtr-methods": {
    id: "modern-input-required-only-on-mrtr-methods",
    category: "protocol",
    title: "Input Required Only On Supported Requests",
    description:
      "Only prompts/get, resources/read and tools/call are answered with input_required. Results the run already got are read too.",
  },
  "modern-no-server-requests-on-stream": {
    id: "modern-no-server-requests-on-stream",
    category: "protocol",
    title: "No Server Requests On Answer Streams",
    description:
      "An SSE stream answering a request carries only notifications and the final response, never a request from the server. SSE answers the run already got are read too.",
  },
  "modern-cacheable-result-hints": {
    id: "modern-cacheable-result-hints",
    category: "protocol",
    title: "Cacheable Result Hints",
    description: "Cacheable modern results carry ttlMs and cacheScope.",
  },
  "modern-protocol-version-header-mismatch": {
    id: "modern-protocol-version-header-mismatch",
    category: "protocol",
    title: "Protocol Version Header Mismatch",
    description:
      "A MCP-Protocol-Version header disagreeing with the request envelope is rejected with HTTP 400 and JSON-RPC -32020, or -32022 from a server that doesn't support the header's revision.",
  },
  "modern-method-header-mismatch": {
    id: "modern-method-header-mismatch",
    category: "protocol",
    title: "Mcp-Method Header Mismatch",
    description:
      "An Mcp-Method header disagreeing with the body method is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-name-header-mismatch": {
    id: "modern-name-header-mismatch",
    category: "protocol",
    title: "Mcp-Name Header Mismatch",
    description:
      "An Mcp-Name header disagreeing with the body target is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-param-header-base64-decoded": {
    id: "modern-param-header-base64-decoded",
    category: "protocol",
    title: "Base64 Mcp-Param Header Decoded",
    description:
      "A Base64 Mcp-Param header (=?base64?…?=) is decoded before the server compares it with the body, so a correctly encoded value is accepted.",
  },
  "modern-param-header-mismatch": {
    id: "modern-param-header-mismatch",
    category: "protocol",
    title: "Mcp-Param Header Mismatch",
    description:
      "An Mcp-Param header disagreeing with the body argument is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-param-header-missing-rejected": {
    id: "modern-param-header-missing-rejected",
    category: "protocol",
    title: "Missing Mcp-Param Header Rejected",
    description:
      "A tools/call whose Mcp-Param header is missing while the body has the value is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-missing-name-header-error-code": {
    id: "modern-missing-name-header-error-code",
    category: "protocol",
    title: "Missing Mcp-Name Header Error Code",
    description:
      "The server answers JSON-RPC error -32020 when a tool call arrives without the Mcp-Name header.",
  },
  "modern-param-header-not-expected-when-absent": {
    id: "modern-param-header-not-expected-when-absent",
    category: "protocol",
    title: "No Mcp-Param Header for Absent Arguments",
    description:
      "The server does not reject a tool call for omitting an Mcp-Param header when its argument is omitted or null.",
  },
  "progress-values-increase": {
    id: "progress-values-increase",
    category: "protocol",
    title: "Progress Values Increase",
    description:
      "Each progress notification for a request carries a higher progress value than the one before.",
  },
  "progress-token-from-active-request": {
    id: "progress-token-from-active-request",
    category: "protocol",
    title: "Progress Token From Active Request",
    description:
      "Every progress notification uses a progress token that an open request gave.",
  },
  "progress-only-while-in-progress": {
    id: "progress-only-while-in-progress",
    category: "protocol",
    title: "Progress Only While In Progress",
    description:
      "Progress notifications for a tool call stop once the server answers it.",
  },
  "modern-param-header-mismatch-rejected": {
    id: "modern-param-header-mismatch-rejected",
    category: "protocol",
    title: "Mismatched Mcp-Param Header Refused",
    description:
      "The server refuses a tools/call whose Mcp-Param header does not match the same argument in the body.",
  },
  "modern-missing-method-header-rejected": {
    id: "modern-missing-method-header-rejected",
    category: "protocol",
    title: "Missing Mcp-Method Header Rejected",
    description:
      "A request that omits the required Mcp-Method header is rejected with HTTP 400 and JSON-RPC -32020.",
  },
  "modern-missing-name-header-status": {
    id: "modern-missing-name-header-status",
    category: "protocol",
    title: "Missing Mcp-Name Header Answers 400",
    description:
      "The server answers HTTP 400 Bad Request when it refuses a tool call that has no Mcp-Name header.",
  },
  "modern-missing-version-header-rejected": {
    id: "modern-missing-version-header-rejected",
    category: "protocol",
    title: "Missing MCP-Protocol-Version Header Rejected",
    description:
      "A request with no MCP-Protocol-Version header is refused with HTTP 400 and the HeaderMismatch error (-32020), unless the server still serves clients older than 2025-06-18.",
  },
  "modern-missing-envelope-status-400": {
    id: "modern-missing-envelope-status-400",
    category: "protocol",
    title: "Missing _meta Fields Get HTTP 400",
    description:
      "A request that lacks a required _meta field is refused with HTTP 400 Bad Request.",
  },
  "modern-missing-client-capabilities-rejected": {
    id: "modern-missing-client-capabilities-rejected",
    category: "protocol",
    title: "Missing Client Capabilities Rejected",
    description:
      "A request with no client capabilities in its _meta is refused with the Invalid params error (-32602).",
  },
  "modern-missing-meta-rejected": {
    id: "modern-missing-meta-rejected",
    category: "protocol",
    title: "Missing _meta Rejected",
    description:
      "A request with no _meta is refused with the Invalid params error (-32602).",
  },
  "modern-missing-protocol-version-rejected": {
    id: "modern-missing-protocol-version-rejected",
    category: "protocol",
    title: "Missing Protocol Version In _meta Rejected",
    description:
      "A request with no protocol version in its _meta is refused with the Invalid params error (-32602).",
  },
  "modern-header-names-case-insensitive": {
    id: "modern-header-names-case-insensitive",
    category: "protocol",
    title: "Header Names Are Case-Insensitive",
    description:
      "The SEP-2243 standard headers are accepted under any case, as RFC 9110 field names require.",
  },
  "modern-unsupported-version-error": {
    id: "modern-unsupported-version-error",
    category: "protocol",
    title: "Unsupported Envelope Version",
    description:
      "An unsupported envelope protocol version is rejected with HTTP 400 and JSON-RPC -32022, whose data names the supported versions and the requested one.",
  },
  "modern-undeclared-capability-error": {
    id: "modern-undeclared-capability-error",
    category: "protocol",
    title: "Undeclared Client Capability",
    description:
      "A server that needs an undeclared client capability for input_required answers JSON-RPC -32021.",
  },
  "modern-input-requests-known-kinds": {
    id: "modern-input-requests-known-kinds",
    category: "protocol",
    title: "Input Requests Known Kinds",
    description:
      "Each inputRequests value in an input_required answer is an elicitation/create, sampling/createMessage or roots/list request.",
  },
  "modern-server-requests-use-mrtr": {
    id: "modern-server-requests-use-mrtr",
    category: "protocol",
    title: "Server Asks For Input Inside Its Answer",
    description:
      "When a tool needs input, the server asks inside an input_required answer and never sends its own request while answering.",
  },
  "modern-input-request-keys-unique": {
    id: "modern-input-request-keys-unique",
    category: "protocol",
    title: "Input Request Keys Are Unique",
    description:
      "When a tool needs input, each question in the server's input_required answer has its own key, never one used twice.",
  },
  "modern-cache-hint-coverage": {
    id: "modern-cache-hint-coverage",
    category: "protocol",
    title: "Cache Hints On Every Cacheable Operation",
    description:
      "All six operations the caching utility names — server/discover, tools/list, prompts/list, resources/list, resources/templates/list, resources/read — carry ttlMs and cacheScope on a complete result.",
  },
  "modern-cache-hint-values-valid": {
    id: "modern-cache-hint-values-valid",
    category: "protocol",
    title: "Cache Hint Values Valid",
    description:
      'ttlMs is an integer >= 0 and cacheScope is exactly "public" or "private".',
  },
  "modern-cache-scope-stable-across-pages": {
    id: "modern-cache-scope-stable-across-pages",
    category: "protocol",
    title: "Cache Scope Stable Across Pages",
    description:
      "Every page of a paginated list response carries the same cacheScope as the first.",
  },
  "modern-resource-read-no-empty-contents": {
    id: "modern-resource-read-no-empty-contents",
    category: "resources",
    title: "No Empty Contents For A Missing Resource",
    description:
      "Reading a non-existent resource never answers with an empty contents array, which cannot be told apart from an existing but empty resource.",
  },
  "modern-tool-output-schema-conformant": {
    id: "modern-tool-output-schema-conformant",
    category: "tools",
    title: "Tool Output Schema Honored",
    description:
      "For every operator-supplied fixture call whose tool declares an outputSchema, the result's structuredContent validates against that schema.",
  },
  "modern-removed-methods-not-found": {
    id: "modern-removed-methods-not-found",
    category: "protocol",
    title: "Removed Methods Rejected",
    description:
      "Methods removed by the 2026 revision answer JSON-RPC -32601 with HTTP 404.",
  },
  "modern-resource-not-found-invalid-params": {
    id: "modern-resource-not-found-invalid-params",
    category: "resources",
    title: "Resource Not Found",
    description:
      "Reading an unknown resource answers with JSON-RPC error -32602.",
  },
  "modern-logs-require-log-level": {
    id: "modern-logs-require-log-level",
    category: "core",
    title: "Logs Require A Log Level",
    description:
      "No log notifications are emitted for a request that carried no modern log level.",
  },
  "modern-stream-notifications-relate-to-request": {
    id: "modern-stream-notifications-relate-to-request",
    category: "transport",
    title: "Stream Notifications Belong To The Request",
    description:
      "While answering a request over a stream, the server does not send notifications that belong elsewhere: a tool, prompt or resource list change, a resource update, or progress for another request.",
  },
  "modern-subscription-ack-precedes-notifications": {
    id: "modern-subscription-ack-precedes-notifications",
    category: "transport",
    title: "Subscription Acknowledgement Ordering",
    description:
      "A subscriptions/listen stream acknowledges before it sends any other message carrying the subscription's ID.",
  },
  "modern-subscription-filter-and-tagging": {
    id: "modern-subscription-filter-and-tagging",
    category: "transport",
    title: "Subscription Filtering And Tagging",
    description:
      "A subscription emits only the requested notification types and tags every message with the subscription id.",
  },
  "modern-no-requests-on-listen-stream": {
    id: "modern-no-requests-on-listen-stream",
    category: "transport",
    title: "No Server Requests On Subscription Streams",
    description:
      "A subscriptions/listen stream carries notifications and its closing result, never a request from the server.",
  },
  // The one modern check that reads as a `tools-*` check in a report. It lives
  // on the RAW path for the same reason as its neighbours: the official client
  // hides exactly the fact it asserts — `Client.listTools()` EXCLUDES tools
  // whose `x-mcp-header` declarations are invalid (that exclusion is itself a
  // SEP-2243 MUST), so a client-backed check would only ever see the survivors
  // and pass vacuously against the servers it exists to catch.
  "tools-x-mcp-header-declarations-valid": {
    id: "tools-x-mcp-header-declarations-valid",
    category: "tools",
    title: "x-mcp-header Declarations Valid",
    description:
      "Every published tool's SEP-2243 x-mcp-header declarations satisfy the spec's constraints: statically reachable through a chain of `properties`, an RFC 9110 token name, a primitive type, and case-insensitively unique.",
  },
} as const satisfies Record<string, CheckMeta>;

/**
 * The subscription MUST checks share one observed
 * `subscriptions/listen` stream (see `raw-listen.ts`).
 *
 * They are on the raw path for the same reason as their neighbours here: the
 * official client hides exactly the facts they assert. `McpSubscription`
 * surfaces the honored filter and a `closed` promise — not the ORDER of the
 * frames, not the `_meta` subscription-id tag, and not the completion result
 * as a distinct observation. Only the wire proves those.
 */
export const SUBSCRIPTION_CHECK_IDS = [
  "modern-subscription-ack-precedes-notifications",
  "modern-subscription-filter-and-tagging",
  "modern-no-requests-on-listen-stream",
] as const;

function isModernCheckId(id: MCPCheckId): id is ModernCheckId {
  return id in MODERN_CHECK_METADATA;
}

function protocolVersion(ctx: RawHttpCheckContext): string {
  return ctx.config.protocolVersion ?? MODERN_WIRE_VERSION;
}

/** One well-formed modern request, framed exactly as a conforming client would. */
async function modernProbe(
  ctx: RawHttpCheckContext,
  options: {
    id: number;
    method: string;
    params?: Record<string, unknown>;
    name?: string;
    clientCapabilities?: Record<string, unknown>;
    logLevel?: string;
    /** `_meta.progressToken`; absent ⇒ the request carries none. */
    progressToken?: string | number;
    /** `Mcp-Param-*` headers for a `tools/call`. See {@link modernToolCall}. */
    paramHeaders?: Record<string, string>;
    headerOverrides?: Record<string, string>;
    /**
     * SEP-2243 standard headers to leave OFF the request entirely. A header
     * cannot be omitted through `headerOverrides` — there is no value that
     * means absent — and "missing" is a distinct validation-failure condition
     * from "present and wrong".
     */
    omitHeaders?: readonly string[];
    /**
     * Rewrite the standard header NAMES before sending. Node's fetch preserves
     * the casing it is handed on the wire (only `Headers` iteration lowercases
     * it), so this genuinely changes the bytes — which is what makes the
     * case-insensitivity MUST testable through the one guarded transport.
     */
    headerNameTransform?: (name: string) => string;
    envelopeVersion?: string;
    /** Read an SSE answer as it arrives, keeping events before a broken read. */
    observeSse?: boolean;
  }
): Promise<RawHttpResult> {
  const version = protocolVersion(ctx);
  const standard = modernHeaders({
    protocolVersion: version,
    method: options.method,
    name: options.name,
  });
  const omitted = new Set(
    (options.omitHeaders ?? []).map((name) => name.toLowerCase())
  );
  const framed: Record<string, string> = {};
  for (const [name, value] of Object.entries(standard)) {
    if (omitted.has(name.toLowerCase())) continue;
    framed[options.headerNameTransform?.(name) ?? name] = value;
  }
  return await rawRequest(ctx, {
    headers: {
      ...framed,
      ...(options.paramHeaders ?? {}),
      ...(options.headerOverrides ?? {}),
    },
    body: modernRequestBody({
      id: options.id,
      method: options.method,
      params: options.params,
      protocolVersion: options.envelopeVersion ?? version,
      clientCapabilities: options.clientCapabilities,
      logLevel: options.logLevel,
      progressToken: options.progressToken,
    }),
    ...(options.observeSse ? { observeSse: true } : {}),
  });
}

/**
 * Assert the two halves of a ladder-produced rejection independently: the HTTP
 * status the spec's status table assigns, and the in-band JSON-RPC code.
 * Returns the human-readable mismatches (empty ⇒ both facts hold).
 */
function checkRejection(
  result: RawHttpResult,
  expected: { status: number; code: number }
): { problems: string[]; error?: JsonRpcErrorShape } {
  const problems: string[] = [];
  const error = jsonRpcError(result);

  if (result.status !== expected.status) {
    problems.push(
      `expected HTTP ${expected.status}, got HTTP ${result.status}`
    );
  }
  if (!error) {
    problems.push("expected an in-band JSON-RPC error object, got none");
  } else if (error.code !== expected.code) {
    problems.push(
      `expected in-band JSON-RPC code ${expected.code}, got ${error.code}`
    );
  }

  return { problems, error };
}

function rejectionDetails(
  result: RawHttpResult,
  error: JsonRpcErrorShape | undefined
): Record<string, unknown> {
  return {
    httpStatus: result.status,
    jsonRpcCode: error?.code,
    jsonRpcMessage: error?.message,
  };
}

interface ModernRunState {
  /** The `server/discover` probe, run at most once per run. */
  discover?: RawHttpResult;
  /**
   * The single `subscriptions/listen` observation the subscription checks
   * and graceful-close advice share so all three grade the same stream.
   */
  subscription?: Promise<SubscriptionProbe>;
  /**
   * The single read of a non-existent resource the two SEP-2164 checks share.
   * Two probes would use two uris and could disagree about the answer.
   */
  missingResource?: Promise<{ uri: string; result: RawHttpResult }>;
  /**
   * The listed resource templates, read raw when the run had no client
   * listing of them (a pinned run that selected only raw checks).
   */
  resourceTemplates?: Promise<TemplateListing>;
  /** The S123 and S120 tool calls sent so far. See {@link paramHeaderDeps}. */
  paramHeaderCalls?: Map<string, Promise<RawHttpResult>>;
  /** One raw `tools/list` walk, shared by every check that needs tool schemas. */
  toolsWalk?: Promise<ToolsListWalk>;
  /**
   * How many times the tools were listed again after a refused call. Once it
   * is not zero, `toolsWalk` is newer than the client's own snapshot.
   */
  toolsRelisted: number;
  /**
   * Whether the operator's tool fixtures were already sent with the tasks
   * extension declared. Both resultType checks need those answers; one call
   * per fixture is enough for both.
   */
  toolFixturesSentDeclaringTasks?: boolean;
  /** The cacheable results got so far, kept when a later request fails. */
  cacheableSeen?: Array<{ method: string; result: RawHttpResult }>;
}

/** One raw `tools/list` walk, recorded like every other probe. */
function toolsWalk(
  ctx: RawHttpCheckContext,
  startId: number
): Promise<ToolsListWalk> {
  return walkToolsList({
    startId,
    request: ({ id, cursor }) =>
      modernProbe(ctx, {
        id,
        method: "tools/list",
        ...(cursor !== undefined ? { params: { cursor } } : {}),
      }),
  });
}

function walkToolsOnce(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<ToolsListWalk> {
  state.toolsWalk ??= toolsWalk(ctx, 7960);
  return state.toolsWalk;
}

/** Added to a call's JSON-RPC id when it is sent a second time. */
const RETRY_ID_OFFSET = 10_000;

/**
 * A normal `tools/call`, sent the way a conforming client sends it: with the
 * `Mcp-Param-*` headers the tool's `inputSchema` asks for, and retried once
 * after a fresh `tools/list` when the server refuses them (`-32020`).
 *
 * `attempts`, when given, receives each answer in order: the returned one is
 * the last, and a check that must not miss anything the server said on the
 * refused first try reads them all.
 */
async function modernToolCall(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  options: Parameters<typeof modernProbe>[1] & { name: string },
  /** Gets every answer, a header retry's first one too; may throw to stop. */
  attempts?: Pick<RawHttpResult[], "push">
): Promise<RawHttpResult> {
  const toolName = options.name;
  return await mirroredToolCall({
    args: options.params?.arguments,
    inputSchema: () => toolInputSchema(ctx, state, toolName),
    refreshInputSchema: async () => {
      const walk = await toolsWalk(
        ctx,
        7960 + RETRY_ID_OFFSET + state.toolsRelisted * 100
      );
      // Only a listing that was read to the end replaces the one the run
      // already has. A walk that timed out throws above and never gets here; a
      // cut-off or malformed one is used for this retry and then dropped, so
      // later checks keep reading the good listing.
      if (walk.termination === "complete" && !walk.malformedPage) {
        state.toolsWalk = Promise.resolve(walk);
        state.toolsRelisted += 1;
      }
      return walk.tools.find((entry) => entry.name === toolName)?.inputSchema;
    },
    send: async (paramHeaders, attempt) => {
      const result = await modernProbe(ctx, {
        ...options,
        id: options.id + attempt * RETRY_ID_OFFSET,
        paramHeaders,
      });
      attempts?.push(result);
      return result;
    },
  });
}

/**
 * One `tools/call` with the `Mcp-Param-*` headers the listed `inputSchema`
 * asks for, never sent again: no schema refresh, so a header refusal
 * (`-32020`) stands as the answer. For a check whose tool may have side
 * effects and that grades a refusal as could-not-run anyway.
 */
async function modernToolCallOnce(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  options: Parameters<typeof modernProbe>[1] & { name: string }
): Promise<RawHttpResult> {
  return await mirroredToolCall({
    args: options.params?.arguments,
    inputSchema: () => toolInputSchema(ctx, state, options.name),
    refreshInputSchema: async () => undefined,
    send: (paramHeaders) => modernProbe(ctx, { ...options, paramHeaders }),
  });
}

/**
 * The declared `inputSchema` of `toolName`, or undefined when the run cannot
 * find it (never listed, or the listing failed).
 */
async function toolInputSchema(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  toolName: string
): Promise<unknown> {
  // A raw listing this run already read is newer than the client's snapshot,
  // so it wins. Above all the one read again after a refused call: otherwise
  // every later call would build its headers from the stale schema, be
  // refused, and list the tools once more.
  if (state.toolsWalk) {
    try {
      const walk = await state.toolsWalk;
      const entry = walk.tools.find((tool) => tool.name === toolName);
      if (entry) return entry.inputSchema;
      // A complete fresh listing without the tool means the tool is gone.
      if (state.toolsRelisted > 0) return undefined;
    } catch {
      // That walk failed. The client's snapshot below is the next best source.
    }
  }
  const listed = ctx.surface?.tools.find((tool) => tool.name === toolName);
  if (listed) return listed.inputSchema;
  try {
    const walk = await walkToolsOnce(ctx, state);
    return walk.tools.find((entry) => entry.name === toolName)?.inputSchema;
  } catch {
    return undefined;
  }
}

/** Whether the run read the whole tools listing. */
async function toolsListingComplete(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<boolean> {
  try {
    const walk = await walkToolsOnce(ctx, state);
    return walk.termination === "complete" && !walk.malformedPage;
  } catch {
    // A listing that could not be read is not a complete one.
    return false;
  }
}

/**
 * What S123 and S120 share: the operator's tool calls, the listed schemas,
 * and one sender. S120 runs S123 on a tool call S123 may already have sent,
 * so the sender keeps each answer and a call with the same tool, arguments
 * and `Mcp-Param-*` headers goes out once per run.
 */
function paramHeaderDeps(ctx: RawHttpCheckContext, state: ModernRunState) {
  const sent = (state.paramHeaderCalls ??= new Map());
  return {
    fixtures: ctx.config.fixtures.toolCalls,
    inputSchema: (name: string) => toolInputSchema(ctx, state, name),
    listingComplete: async () => {
      try {
        const walk = await walkToolsOnce(ctx, state);
        return walk.termination === "complete" && !walk.malformedPage;
      } catch {
        // A listing that could not be read is not a complete one.
        return false;
      }
    },
    // The probe's Mcp-Param headers win over an operator's custom header of
    // the same name, so the changed value is the one sent.
    send: (
      fixture: { toolName: string; arguments?: Record<string, unknown> },
      paramHeaders: Record<string, string>
    ): Promise<RawHttpResult> => {
      const args = fixture.arguments ?? {};
      const key = JSON.stringify([fixture.toolName, args, paramHeaders]);
      let answer = sent.get(key);
      if (!answer) {
        answer = modernProbe(ctx, {
          id: 8120 + sent.size,
          method: "tools/call",
          params: { name: fixture.toolName, arguments: args },
          name: fixture.toolName,
          paramHeaders,
        });
        sent.set(key, answer);
      }
      return answer;
    },
  };
}

/**
 * The caller's picked tool got arguments its own schema rejects: a setup gap,
 * gray "Not run" at no cost. Undefined when the arguments fit, when the run
 * cannot tell, or on a 401 (then the login is the gap to report).
 */
async function badArgsResult(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  meta: CheckMeta,
  toolName: string,
  args: Record<string, unknown> | undefined,
  input: ConformanceInputKey,
  httpStatus?: number
): Promise<MCPCheckResult | undefined> {
  if (httpStatus === 401) return undefined;
  const verdict = checkToolArgs(
    await toolInputSchema(ctx, state, toolName),
    args ?? {}
  );
  if (verdict.verdict !== "invalid") return undefined;
  const text = badToolArgsMessage(toolName, verdict.message);
  return couldNotRunResult(meta, text, {
    probedTool: toolName,
    argsProblem: verdict.message,
    ...needsSetupDetails(input, text),
  });
}

/**
 * The track's one `server/discover`. The runner sends this same request before
 * a raw-only 2026 pin to learn whether the server refuses the pin, and hands
 * the answer over in `ctx.discover`, so the run asks once.
 */
export function probeServerDiscover(
  ctx: RawHttpCheckContext
): Promise<RawHttpResult> {
  return modernProbe(ctx, { id: 7001, method: "server/discover" });
}

async function discoverOnce(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<RawHttpResult> {
  if (!state.discover) {
    state.discover = ctx.discover ?? (await probeServerDiscover(ctx));
  }
  return state.discover;
}

function advertisedCapabilities(
  discover: RawHttpResult
): Record<string, unknown> {
  const payload = jsonRpcResult(discover);
  if (payload) requireCompleteDiscovery(payload);
  const capabilities = payload?.capabilities;
  return capabilities !== null && typeof capabilities === "object"
    ? (capabilities as Record<string, unknown>)
    : {};
}

/**
 * Cacheable list methods to probe, gated on advertised capabilities.
 * Capability advertisements OMIT empty `{}` objects on the wire, so presence of
 * the KEY is the only signal — never assert an empty capability object exists.
 *
 * DELIBERATELY NARROWER than {@link CACHEABLE_OPERATIONS}, and must stay that
 * way. This feeds the pre-existing SCORED checks (`modern-result-type-present`,
 * `modern-cacheable-result-hints`); widening it to the six would silently
 * re-grade every server already judged under the narrower reading — the
 * profile's own failure mode at a finer grain. The six-operation depth ships as
 * NEW pending checks instead. Use {@link paginatedCacheableMethods} for those.
 */
function cacheableListMethods(capabilities: Record<string, unknown>): string[] {
  const methods: string[] = [];
  if (capabilities.tools !== undefined) methods.push("tools/list");
  if (capabilities.prompts !== undefined) methods.push("prompts/list");
  if (capabilities.resources !== undefined) methods.push("resources/list");
  return methods;
}

async function runServerDiscoverCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-server-discover"];
  const startedAt = Date.now();
  const result = await discoverOnce(ctx, state);
  const payload = jsonRpcResult(result);

  if (result.status !== 200 || !payload) {
    const rpcError = jsonRpcError(result);
    return failedResult(
      meta,
      Date.now() - startedAt,
      discoveryErrorMessage(result.status, rpcError),
      {
        httpStatus: result.status,
        jsonRpcCode: rpcError?.code,
      }
    );
  }

  requireCompleteDiscovery(payload);
  const supportedVersions = payload.supportedVersions;
  const serverInfo = readServerIdentity(payload);
  const problems = discoveryFieldProblems(payload);
  // Identity is a SHOULD (spec PR #3002), not a member of the result: a
  // present-but-malformed stamp is a real defect, an absent one is not.
  if (serverInfo !== undefined && !isWellFormedIdentity(serverInfo)) {
    problems.push(
      `${SERVER_INFO_META_KEY} must carry a string name and a string version`
    );
  }

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `server/discover result is incomplete: ${problems.join("; ")}`,
        { httpStatus: result.status, result: payload }
      )
    : passedResult(meta, Date.now() - startedAt, {
        httpStatus: result.status,
        supportedVersions,
        capabilities: Object.keys(
          payload.capabilities as Record<string, unknown>
        ),
        // Reported either way so a silent server is visible in the artifact
        // without being scored as a failure.
        serverInfo: serverInfo ?? null,
      });
}

/**
 * Probe the cacheable surface once and reuse it for both the `resultType` and
 * the cache-hint checks — the two assertions read different members off the
 * same frames, so probing twice would only double the traffic.
 */
async function collectCacheableResults(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<Array<{ method: string; result: RawHttpResult }>> {
  const discover = await discoverOnce(ctx, state);
  const collected: Array<{ method: string; result: RawHttpResult }> = [
    { method: "server/discover", result: discover },
  ];
  state.cacheableSeen = collected;

  // Check 23 still needs the raw discriminator when the discovery reply is invalid.
  // Its capabilities cannot be used to select follow-up requests.
  const type = jsonRpcResult(discover)?.resultType;
  if (type !== undefined && type !== COMPLETE_RESULT_TYPE) return collected;
  let id = 7100;
  for (const method of cacheableListMethods(advertisedCapabilities(discover))) {
    collected.push({
      method,
      result: await modernProbe(ctx, { id: id++, method }),
    });
  }

  return collected;
}

/**
 * In an explicit run, the resultType checks (23 and S041) send the operator's
 * `toolCalls` fixtures with the tasks extension declared, the one request a
 * server may answer with `resultType: "task"` (tasks.md:61), once per run.
 * The answers are recorded, and both checks grade every recorded result
 * once all families have run (`withRecordedResultTypes`), so a "task" from a
 * server that does not advertise the extension fails S041. A call answered
 * with a task gets one `tasks/get` and then a `tasks/cancel` for it
 * (`readThenCancelTask`). A background run carries no fixtures and sends
 * nothing.
 */
async function callToolFixturesDeclaringTasks(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<void> {
  if (state.toolFixturesSentDeclaringTasks) return;
  state.toolFixturesSentDeclaringTasks = true;
  const clientCapabilities = { extensions: { [MCP_TASKS_EXTENSION_ID]: {} } };
  for (const [index, fixture] of ctx.config.fixtures.toolCalls.entries()) {
    try {
      const call = jsonRpcResult(
        await modernToolCall(ctx, state, {
          id: 7700 + index,
          method: "tools/call",
          params: {
            name: fixture.toolName,
            arguments: fixture.arguments ?? {},
          },
          name: fixture.toolName,
          clientCapabilities,
        })
      );
      if (call?.resultType === "task" && typeof call.taskId === "string") {
        await readThenCancelTask(ctx, call.taskId, 7800 + index * 2);
      }
    } catch {
      // A call that gets no answer leaves nothing to grade; the run goes on.
      ctx.config.signal?.throwIfAborted();
    }
  }
}

/**
 * One `tasks/get` for a task a fixture call started, then a `tasks/cancel`,
 * so the run leaves nothing working on the server (as the tasks suite does).
 * Both answers are results too, graded for `resultType` with the rest; the
 * cancel is best effort. `Mcp-Name` carries the task id, as the client sends
 * it (SEP-2663).
 */
async function readThenCancelTask(
  ctx: RawHttpCheckContext,
  taskId: string,
  id: number
): Promise<void> {
  const request = {
    params: { taskId },
    name: taskId,
    clientCapabilities: { extensions: { [MCP_TASKS_EXTENSION_ID]: {} } },
  };
  try {
    await modernProbe(ctx, { ...request, id, method: "tasks/get" });
  } finally {
    await modernProbe(ctx, {
      ...request,
      id: id + 1,
      method: "tasks/cancel",
    }).catch(() => ctx.config.signal?.throwIfAborted());
  }
}

function runCacheHintsCheck(
  probes: Array<{ method: string; result: RawHttpResult }>,
  startedAt: number
): MCPCheckResult {
  const meta = MODERN_CHECK_METADATA["modern-cacheable-result-hints"];
  const problems: string[] = [];
  const observed: Record<string, unknown> = {};

  for (const { method, result } of probes) {
    const payload = jsonRpcResult(result);
    if (!payload) {
      continue;
    }
    if (method === "server/discover") requireCompleteDiscovery(payload);
    observed[method] = {
      ttlMs: payload.ttlMs,
      cacheScope: payload.cacheScope,
    };
    for (const field of CACHE_HINT_FIELDS) {
      if (payload[field] === undefined) {
        problems.push(`${method} is missing ${field}`);
      }
    }
    if (payload.ttlMs !== undefined && typeof payload.ttlMs !== "number") {
      problems.push(`${method} carries a non-numeric ttlMs`);
    }
    if (
      payload.cacheScope !== undefined &&
      typeof payload.cacheScope !== "string"
    ) {
      problems.push(`${method} carries a non-string cacheScope`);
    }
  }

  if (Object.keys(observed).length === 0) {
    return couldNotRunResult(
      meta,
      "No cacheable modern result could be obtained to inspect"
    );
  }

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Cacheable modern results are missing cache hints: ${problems.join(
          "; "
        )}`,
        { cacheHints: observed }
      )
    : passedResult(meta, Date.now() - startedAt, { cacheHints: observed });
}

/**
 * Probe every cacheable operation the server can actually serve, once, and
 * share the frames with the three caching checks.
 *
 * SEPARATE from `collectCacheableResults`, which the two ALREADY-SCORED checks
 * (`modern-result-type-present`, `modern-cacheable-result-hints`) read. Reusing
 * that one would have widened those checks' coverage from four operations to
 * six as a side effect — silently re-grading every server that was green under
 * the narrower reading, which is exactly what the conformance profile exists to
 * prevent. The old probe keeps its old shape; the new depth is new checks.
 *
 * `resources/read` needs a SUBJECT, and it must be a resource that exists: a
 * missing one answers an error, and grading that against the hint requirement
 * would report every server as defective. A run with no listed resource simply
 * has no `resources/read` frame, which the checks report rather than assume.
 */
async function collectCacheableOperations(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<{
  probes: Array<{ method: string; result: RawHttpResult }>;
  unprobed: Array<{ method: string; reason: string }>;
  /**
   * Operations this server does not HAVE, because the capability behind them is
   * optional and unadvertised. Not a coverage gap: the caching MUST binds the
   * operations a server supports, so there is nothing here left unverified.
   * Kept separate from {@link unprobed}, which is the real gap — a capability
   * the server DOES advertise that this run could not exercise.
   */
  notApplicable: Array<{ method: string; reason: string }>;
}> {
  const discover = await discoverOnce(ctx, state);
  const capabilities = advertisedCapabilities(discover);
  const probes: Array<{ method: string; result: RawHttpResult }> = [
    { method: "server/discover", result: discover },
  ];
  const unprobed: Array<{ method: string; reason: string }> = [];
  const notApplicable: Array<{ method: string; reason: string }> = [];
  // Seeded from the client phase when there was one, but PREFERRED from this
  // walk's own `resources/list` frame below: a raw-only selection never opens a
  // client session, and a check that could only run as part of a full suite
  // would be untestable in isolation.
  let resourceUri = ctx.surface?.resourceUris[0];
  // A `resources/list` that ANSWERED with an empty array, as distinct from one
  // that never produced a result. Only the second leaves a requirement untested.
  let listedNoResources = false;

  let id = 7150;
  for (const operation of CACHEABLE_OPERATIONS) {
    if (operation.method === "server/discover") continue;
    if (
      operation.capability !== undefined &&
      capabilities[operation.capability] === undefined
    ) {
      // NOT a gap. `prompts`, `resources` and `tools` are optional
      // capabilities; a server that advertises none of them has no
      // `prompts/list` to return hints on, so there is no requirement here left
      // untested. Counting it as unprobed forced the whole check to
      // could-not-run and made a tools-only server look unverified for
      // declining to implement features it never claimed.
      notApplicable.push({
        method: operation.method,
        reason: `server does not advertise the ${operation.capability} capability`,
      });
      continue;
    }
    if (operation.method === "resources/read") {
      // Listed after `resources/list` in CACHEABLE_OPERATIONS precisely so the
      // uri discovered there is available here.
      if (!resourceUri) {
        // NOT a gap when the list answered empty, for the same reason an
        // unadvertised capability is not: a server whose resources come only
        // from templates, or are created at runtime, has nothing to read, so
        // nothing about the caching MUST went unverified. Counting it as
        // unprobed held a fully-hinted server at could-not-run forever.
        (listedNoResources ? notApplicable : unprobed).push({
          method: operation.method,
          reason: listedNoResources
            ? "server lists no resources, so there is no resources/read to carry hints"
            : "server lists no resource to read, and probing a missing uri would grade an error response",
        });
        continue;
      }
      probes.push({
        method: operation.method,
        result: await modernProbe(ctx, {
          id: id++,
          method: "resources/read",
          params: { uri: resourceUri },
          name: resourceUri,
        }),
      });
      continue;
    }
    const result = await modernProbe(ctx, {
      id: id++,
      method: operation.method,
    });
    probes.push({ method: operation.method, result });

    if (operation.method === "resources/list") {
      const listResult = jsonRpcResult(result);
      const listed = listResult?.resources;
      // Empty only when the walk is OVER: an empty page that still carries a
      // `nextCursor` (even "") says nothing about the pages after it.
      listedNoResources =
        Array.isArray(listed) &&
        listed.length === 0 &&
        (listResult?.nextCursor === undefined ||
          listResult?.nextCursor === null);
      const first = Array.isArray(listed) ? listed[0] : undefined;
      const uri = (first as { uri?: unknown } | undefined)?.uri;
      if (typeof uri === "string" && uri.length > 0) {
        resourceUri = uri;
      }
    }
  }

  return { probes, unprobed, notApplicable };
}

/** A cacheable payload, or `undefined` when the frame carried none to grade. */
/**
 * Why a cacheable operation produced no hints to grade.
 *
 * `cacheablePayload` returns `undefined` for two unrelated reasons, and
 * collapsing them cost a conforming server its pass: a result the server never
 * sent is a GAP in coverage, while a non-complete result is the extension
 * explicitly saying hints do not apply. Callers that report coverage have to
 * tell them apart.
 */
type UngradedReason = "no-result" | "not-complete";

function whyNotCacheable(result: RawHttpResult): UngradedReason | undefined {
  const payload = jsonRpcResult(result);
  if (!payload) return "no-result";
  return cacheablePayload(result) ? undefined : "not-complete";
}

function cacheablePayload(
  result: RawHttpResult
): Record<string, unknown> | undefined {
  const payload = jsonRpcResult(result);
  if (!payload) return undefined;
  // Hints are required on COMPLETE results only. A server that answered
  // `input_required` was explicitly told not to carry them.
  const resultType = payload.resultType;
  if (
    typeof resultType === "string" &&
    resultType !== COMPLETE_RESULT_TYPE &&
    resultType !== "" &&
    !resultType.includes("/")
  ) {
    return undefined;
  }
  return payload;
}

async function runCacheHintCoverageCheck(
  operations: () => Promise<
    Awaited<ReturnType<typeof collectCacheableOperations>>
  >
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-cache-hint-coverage"];
  const startedAt = Date.now();
  const { probes, unprobed, notApplicable } = await operations();

  const missing: Array<{ method: string; fields: string[] }> = [];
  const observed: Record<string, unknown> = {};

  const unreadable: string[] = [];
  const notComplete: string[] = [];
  for (const { method, result } of probes) {
    const payload = cacheablePayload(result);
    if (!payload) {
      // An operation the server never answered with a result has no hints to
      // read, and skipping it silently shrank the denominator without saying
      // so — the denominator IS this check's product: "5 of 6 cacheable
      // operations carry hints" and "5 of 5, one unreadable" are different
      // claims about the same server.
      //
      // A NON-COMPLETE result is a different fact entirely: the extension says
      // hints do not apply to it, so an `input_required` answer is the server
      // behaving correctly. Counting it as a gap would hold a conforming
      // server at could-not-run for an answer this check already knew not to
      // grade. Recorded, never counted against.
      if (whyNotCacheable(result) === "not-complete") notComplete.push(method);
      else unreadable.push(method);
      continue;
    }
    observed[method] = { ttlMs: payload.ttlMs, cacheScope: payload.cacheScope };
    const absent = CACHE_HINT_FIELDS.filter(
      (field) => payload[field] === undefined
    );
    if (absent.length > 0) {
      missing.push({ method, fields: [...absent] });
    }
  }

  const details = {
    cacheHints: observed,
    unprobed,
    ...(notApplicable.length > 0 ? { notApplicable } : {}),
    ...(unreadable.length > 0 ? { unreadable } : {}),
    ...(notComplete.length > 0 ? { notCacheable: notComplete } : {}),
  };

  if (Object.keys(observed).length === 0) {
    return couldNotRunResult(
      meta,
      "No cacheable result could be obtained to inspect",
      details
    );
  }

  if (missing.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Cacheable results are missing required caching hints: ${missing
        .map((entry) => `${entry.method} (${entry.fields.join(", ")})`)
        .join("; ")}`,
      details
    );
  }

  // A pass over four of six operations is not a pass over six, and saying so is
  // the difference between "this server is clean" and "this server did not
  // expose the rest".
  //
  // `notApplicable` is deliberately NOT a gap here: an operation behind an
  // optional capability the server never advertised does not exist on this
  // server, so nothing about it went unverified. Only an advertised capability
  // this run failed to exercise leaves the requirement untested.
  if (unprobed.length > 0 || unreadable.length > 0) {
    const gaps = [
      ...unprobed.map((entry) => `${entry.method} (${entry.reason})`),
      ...unreadable.map(
        (method) => `${method} (answered with no readable result)`
      ),
    ];
    const graded = probes.length + unreadable.length;
    return couldNotRunResult(
      meta,
      `Hints are present on every cacheable operation this run could read, but ${gaps.length} of the ${graded + unprobed.length} this server supports went ungraded: ${gaps.join("; ")}`,
      details
    );
  }

  return passedResult(meta, Date.now() - startedAt, details);
}

async function runCacheHintValuesCheck(
  operations: () => Promise<
    Awaited<ReturnType<typeof collectCacheableOperations>>
  >
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-cache-hint-values-valid"];
  const startedAt = Date.now();
  const { probes } = await operations();

  const problems: string[] = [];
  const observed: Record<string, unknown> = {};

  for (const { method, result } of probes) {
    const payload = cacheablePayload(result);
    if (!payload) continue;
    const { ttlMs, cacheScope } = payload;
    observed[method] = { ttlMs, cacheScope };

    if (ttlMs !== undefined) {
      if (typeof ttlMs !== "number") {
        problems.push(`${method} ttlMs is ${typeof ttlMs}, not a number`);
      } else if (!Number.isInteger(ttlMs)) {
        // "an integer value in milliseconds" — a fractional TTL has no
        // meaning and a client rounding it would disagree with the server.
        problems.push(`${method} ttlMs is ${ttlMs}, which is not an integer`);
      } else if (ttlMs < 0) {
        // "Servers MUST provide a ttlMs value that is >= 0." Clients are told
        // to ignore a negative value, so a server sending one has silently
        // published a different policy than it thinks.
        problems.push(`${method} ttlMs is ${ttlMs}, which is negative`);
      }
    }

    if (
      cacheScope !== undefined &&
      !CACHE_SCOPES.includes(cacheScope as (typeof CACHE_SCOPES)[number])
    ) {
      problems.push(
        `${method} cacheScope is ${JSON.stringify(cacheScope)}, not one of ${CACHE_SCOPES.join(" | ")}`
      );
    }
  }

  if (Object.keys(observed).length === 0) {
    return couldNotRunResult(
      meta,
      "No cacheable result could be obtained to inspect",
      { cacheHints: observed }
    );
  }

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Caching hints carry values the caching utility does not allow: ${problems.join("; ")}`,
        { cacheHints: observed }
      )
    : passedResult(meta, Date.now() - startedAt, { cacheHints: observed });
}

/**
 * "Servers **MUST** apply the same `cacheScope` to all response pages for a
 * given list request." A list that flips from `public` to `private` mid-walk
 * would have a client caching some pages of one result under sharing rules the
 * server did not intend for the rest.
 *
 * Only observable where a server actually paginates, so the absence of a second
 * page is a SKIP rather than a pass: certifying page consistency over one page
 * would be certifying nothing.
 */
async function runCacheScopePaginationCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-cache-scope-stable-across-pages"];
  const startedAt = Date.now();
  const capabilities = advertisedCapabilities(await discoverOnce(ctx, state));

  const paginated: Array<{ method: string; scopes: unknown[] }> = [];
  const problems: string[] = [];
  let id = 7180;

  for (const method of paginatedCacheableMethods(capabilities)) {
    const scopes: unknown[] = [];
    let cursor: string | undefined;
    // Every cursor already issued, not just the previous one: an `A → B → A`
    // alternation never repeats back-to-back, and `""` needs to be caught on
    // its second appearance now that it no longer ends the walk.
    const seenCursors = new Set<string>();

    // Bounded to a handful of pages: this asserts consistency, not coverage,
    // and a server handing out cursors forever must not hang the run.
    for (let page = 0; page < MAX_CACHE_SCOPE_PAGES; page += 1) {
      const result = await modernProbe(ctx, {
        id: id++,
        method,
        ...(cursor !== undefined ? { params: { cursor } } : {}),
      });
      const payload = jsonRpcResult(result);
      if (!payload) break;
      scopes.push(payload.cacheScope);
      const next = payload.nextCursor;
      // `""` is a valid continuation cursor (MCP 2026-07-28
      // `server/utilities/pagination`), so only a non-string ends the walk.
      // The cycle guard catches a server that reissues any token — `""`
      // included — instead of making progress.
      if (typeof next !== "string" || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }

    if (scopes.length < 2) continue;
    paginated.push({ method, scopes });
    const distinct = new Set(scopes.map((scope) => JSON.stringify(scope)));
    if (distinct.size > 1) {
      problems.push(
        `${method} returned pages with differing cacheScope values: ${scopes
          .map((scope) => JSON.stringify(scope))
          .join(" → ")}`
      );
    }
  }

  if (paginated.length === 0) {
    return notApplicableResult(
      meta,
      "No listing returned a second page, so page-to-page cacheScope consistency has nothing to compare"
    );
  }

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `cacheScope changed between pages of the same list request: ${problems.join("; ")}`,
        { paginated }
      )
    : passedResult(meta, Date.now() - startedAt, { paginated });
}

async function runProtocolVersionHeaderMismatchCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-protocol-version-header-mismatch"];
  const startedAt = Date.now();
  // The envelope claims the negotiated revision; the header names a DIFFERENT
  // one. Only the raw harness can send this — the client transport refuses to
  // let a caller overwrite a reserved header.
  const result = await modernProbe(ctx, {
    id: 7200,
    method: "server/discover",
    headerOverrides: { "MCP-Protocol-Version": "2025-11-25" },
  });

  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(
        "A server/discover with a mismatched MCP-Protocol-Version header",
        result
      ),
      rejectionDetails(result, undefined)
    );
  }

  // PVH-A1 (ruled 18 Dec): a server that supports only the envelope's
  // revision meets the unsupported-version MUST too, and the spec gives no
  // order, so -32022 passes like -32020.
  const { problems, error } = checkRejection(result, {
    status: 400,
    code:
      jsonRpcError(result)?.code === UNSUPPORTED_PROTOCOL_VERSION
        ? UNSUPPORTED_PROTOCOL_VERSION
        : HEADER_MISMATCH,
  });

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Mismatched MCP-Protocol-Version header was not rejected as required (HTTP 400 with -32020, or -32022): ${problems.join(
          "; "
        )}`,
        rejectionDetails(result, error)
      )
    : passedResult(
        meta,
        Date.now() - startedAt,
        rejectionDetails(result, error)
      );
}

async function runMethodHeaderMismatchCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-method-header-mismatch"];
  const startedAt = Date.now();
  const result = await modernProbe(ctx, {
    id: 7300,
    method: "server/discover",
    headerOverrides: { "Mcp-Method": "tools/list" },
  });

  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(
        "A server/discover with a mismatched Mcp-Method header",
        result
      ),
      rejectionDetails(result, undefined)
    );
  }

  const { problems, error } = checkRejection(result, {
    status: 400,
    code: HEADER_MISMATCH,
  });

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Mismatched Mcp-Method header was not rejected as required: ${problems.join(
          "; "
        )}`,
        rejectionDetails(result, error)
      )
    : passedResult(
        meta,
        Date.now() - startedAt,
        rejectionDetails(result, error)
      );
}

/**
 * `Mcp-Name` only applies to a request whose body names a target. The probe
 * deliberately picks a READ-ONLY target (a resource, else a prompt): a
 * conforming server rejects the mismatch pre-dispatch, but a non-conforming one
 * would execute whatever was sent, and a conformance run must not fire
 * arbitrary side-effecting tools at the server under test.
 */
function selectNameHeaderTarget(
  ctx: RawHttpCheckContext,
  discover: RawHttpResult
):
  | { method: string; params: Record<string, unknown>; name: string }
  | undefined {
  const capabilities = advertisedCapabilities(discover);
  const resourceUri = ctx.surface?.resourceUris[0];
  if (resourceUri && capabilities.resources !== undefined) {
    return {
      method: "resources/read",
      params: { uri: resourceUri },
      name: resourceUri,
    };
  }

  const promptName = ctx.surface?.promptNames[0];
  if (promptName && capabilities.prompts !== undefined) {
    return {
      method: "prompts/get",
      params: { name: promptName },
      name: promptName,
    };
  }

  return undefined;
}

async function runNameHeaderMismatchCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-name-header-mismatch"];
  const startedAt = Date.now();
  const target = selectNameHeaderTarget(ctx, await discoverOnce(ctx, state));

  if (!target) {
    // Nothing to test only when the listings were really read. A run that
    // never listed (raw-only) or whose listing failed may be missing the very
    // resource or prompt, so that stays untested rather than excused.
    const surface = ctx.surface;
    const listed =
      surface !== undefined &&
      !(surface.unlisted ?? []).some(
        (listing) => listing === "resources" || listing === "prompts"
      );
    return listed
      ? notApplicableResult(
          meta,
          "The server has no read-only resource or prompt to test with."
        )
      : couldNotRunResult(
          meta,
          "Server exposes no read-only named target (resource or prompt) to probe the Mcp-Name header with"
        );
  }

  const result = await modernProbe(ctx, {
    id: 7400,
    method: target.method,
    params: target.params,
    name: `mcpjam-conformance-mismatch-${target.name}`,
  });

  const { problems, error } = checkRejection(result, {
    status: 400,
    code: HEADER_MISMATCH,
  });

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Mismatched Mcp-Name header was not rejected as required: ${problems.join(
          "; "
        )}`,
        { ...rejectionDetails(result, error), probedMethod: target.method }
      )
    : passedResult(meta, Date.now() - startedAt, {
        ...rejectionDetails(result, error),
        probedMethod: target.method,
      });
}

async function runUnsupportedVersionCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-unsupported-version-error"];
  const startedAt = Date.now();
  // Header and envelope agree on the unsupported version: they must, or the
  // header-mismatch rung (-32020) answers first and the probe never reaches
  // version negotiation.
  let result: RawHttpResult;
  try {
    result = await modernProbe(ctx, {
      id: 7500,
      method: "server/discover",
      envelopeVersion: UNSUPPORTED_WIRE_VERSION,
      headerOverrides: { "MCP-Protocol-Version": UNSUPPORTED_WIRE_VERSION },
    });
  } catch (error) {
    // A cancelled run is not a verdict.
    ctx.config.signal?.throwIfAborted();
    // A timeout or a dropped connection: nothing was answered to judge.
    return couldNotRunResult(
      meta,
      `The request did not complete (${errorMessage(error)}), so no answer to an unsupported version was observed to judge`
    );
  }

  if (answeredInFrontOfServer(result)) {
    return couldNotRunResult(
      meta,
      `server/discover returned HTTP ${result.status} with no JSON-RPC error body, so no MCP-layer response was observed to judge`,
      { httpStatus: result.status }
    );
  }

  // HeaderMismatch is the rung before the version one. This probe sends the
  // same version in the header and the body, so a server that answers it
  // never reached the rule under test (catalog 31.W1).
  if (jsonRpcError(result)?.code === HEADER_MISMATCH) {
    const mismatch = jsonRpcError(result);
    return couldNotRunResult(
      meta,
      "The server answered HeaderMismatch (-32020) before it checked the protocol version, so the unsupported-version rule was not reached. This probe sends the same version in MCP-Protocol-Version and in the body.",
      rejectionDetails(result, mismatch)
    );
  }

  const { problems, error } = checkRejection(result, {
    status: 400,
    code: UNSUPPORTED_PROTOCOL_VERSION,
  });

  // The schema requires both `data.supported` and `data.requested`, and
  // `requested` is the version this probe asked for. Without an error object
  // there is no data to read, and that is already a problem.
  const data = error
    ? readUnsupportedVersionData(error.data, UNSUPPORTED_WIRE_VERSION)
    : undefined;
  problems.push(...(data?.problems ?? []));

  const details = {
    ...rejectionDetails(result, error),
    supportedVersions: data?.supported,
    requestedVersion: data?.requested,
  };

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Unsupported envelope version was not rejected as required: ${problems.join(
          "; "
        )}`,
        details
      )
    : passedResult(meta, Date.now() - startedAt, details);
}

/** S132; the grading lives in `input-request-kinds.ts`. */
async function runInputRequestKinds(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  startedAt: number
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-input-requests-known-kinds"];
  return await couldNotRunOnTimeout(meta, ctx.config, async () => {
    // S132's own tool, else the shared one the other input checks call.
    const probe = ownOrShared(
      ctx.config.inputRequestKindsProbe,
      ctx.config.inputRequiredProbe
    );
    const discover = probe && (await discoverOnce(ctx, state));
    if (discover && jsonRpcResult(discover) === undefined) {
      const reason = `server/discover did not return a usable result (HTTP ${discover.status})`;
      return blamedOnDiscover(couldNotRunResult(meta, reason), state);
    }
    const discovered = discover && jsonRpcResult(discover);
    if (discovered) requireCompleteDiscovery(discovered);
    return await runInputRequestKindsCheck(meta, startedAt, {
      probe,
      capabilities: discovered?.capabilities,
      signal: ctx.config.signal,
      send: (params, round) =>
        modernToolCall(ctx, state, {
          id: 8132 + round * 10,
          method: "tools/call",
          params,
          name: String(params.name),
          clientCapabilities: INPUT_REQUEST_CAPABILITIES,
        }),
      badArgs: (tool, args, status) =>
        badArgsResult(
          ctx,
          state,
          meta,
          tool,
          args,
          "inputRequiredProbe",
          status
        ),
    });
  });
}

/** S500; the grading lives in `input-request-keys-unique.ts`. */
async function runInputRequestKeysUnique(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  startedAt: number
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-input-request-keys-unique"];
  return await couldNotRunOnTimeout(meta, ctx.config, async () => {
    // S500's own tool, else the shared one the other input checks call.
    const probe = ownOrShared(
      ctx.config.inputRequestKeysProbe,
      ctx.config.inputRequiredProbe
    );
    let discover: RawHttpResult | undefined;
    try {
      discover = probe && (await discoverOnce(ctx, state));
    } catch (error) {
      if (!isUnreachable(error)) throw error;
      return couldNotRunResult(
        meta,
        `The server could not be reached, so its inputRequests keys were not seen: ${errorMessage(error)}`
      );
    }
    if (discover && jsonRpcResult(discover) === undefined) {
      const reason = `server/discover did not return a usable result (HTTP ${discover.status})`;
      return blamedOnDiscover(couldNotRunResult(meta, reason), state);
    }
    const discovered = discover && jsonRpcResult(discover);
    if (discovered) requireCompleteDiscovery(discovered);
    return await runInputRequestKeysUniqueCheck(meta, startedAt, {
      probe,
      capabilities: discovered?.capabilities,
      signal: ctx.config.signal,
      // Sent once per round (a `requestState` retry is a new call), and only
      // the reply to that round's id is graded.
      send: async (params, round) => {
        const id = 8500 + round * 10;
        return replyTo(
          await modernToolCallOnce(ctx, state, {
            id,
            method: "tools/call",
            params,
            name: String(params.name),
            clientCapabilities: INPUT_REQUEST_CAPABILITIES,
          }),
          id
        );
      },
      badArgs: (tool, args, status) =>
        badArgsResult(
          ctx,
          state,
          meta,
          tool,
          args,
          "inputRequiredProbe",
          status
        ),
    });
  });
}

/**
 * S501; the grading lives in `server-requests-use-mrtr.ts`. The call keeps
 * the SSE frames read before the deadline, so a request is still seen when
 * the server holds the stream open waiting for its reply.
 */
async function runServerRequestsUseMrtr(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  startedAt: number
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-server-requests-use-mrtr"];
  return await couldNotRunOnTimeout(meta, ctx.config, async () => {
    // S501's own tool, else the shared one the other input checks call.
    const probe = ownOrShared(
      ctx.config.serverRequestsProbe,
      ctx.config.inputRequiredProbe
    );
    let discover: RawHttpResult | undefined;
    try {
      discover = probe && (await discoverOnce(ctx, state));
    } catch (error) {
      if (!isUnreachable(error)) throw error;
      return couldNotRunResult(
        meta,
        `The server could not be reached, so how it asks for input was not seen: ${errorMessage(error)}`
      );
    }
    if (discover && jsonRpcResult(discover) === undefined) {
      const reason = `server/discover did not return a usable result (HTTP ${discover.status})`;
      return blamedOnDiscover(couldNotRunResult(meta, reason), state);
    }
    const discovered = discover && jsonRpcResult(discover);
    if (discovered) requireCompleteDiscovery(discovered);
    const seen: RawHttpResult[] = [];
    return await runServerRequestsUseMrtrCheck(meta, startedAt, {
      probe,
      capabilities: discovered?.capabilities,
      signal: ctx.config.signal,
      seen,
      send: (params, round) =>
        modernToolCall(
          ctx,
          state,
          {
            id: 8501 + round * 10,
            method: "tools/call",
            params,
            name: String(params.name),
            clientCapabilities: INPUT_REQUEST_CAPABILITIES,
            observeSse: true,
          },
          answerRecorder(seen)
        ),
      badArgs: (tool, args, status) =>
        badArgsResult(
          ctx,
          state,
          meta,
          tool,
          args,
          "inputRequiredProbe",
          status
        ),
    });
  });
}

async function runUndeclaredCapabilityCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-undeclared-capability-error"];
  const startedAt = Date.now();
  const probe = ctx.config.inputRequiredProbe;

  if (!probe) {
    return couldNotRunResult(
      meta,
      "No inputRequiredProbe configured: set inputRequiredProbe.toolName to a tool that requests input so the check can prove the -32021 rejection",
      { missingInput: "inputRequiredProbe" }
    );
  }

  // Every round declares no client capabilities. A state-only round can be
  // retried with the original arguments and the server's opaque state.
  const params = { name: probe.toolName, arguments: probe.arguments ?? {} };
  const { result, retries, stateOnly } = await probeStateOnlyRounds(
    (round, requestState) =>
      modernToolCall(ctx, state, {
        id: 7600 + round,
        method: "tools/call",
        params:
          requestState === undefined ? params : { ...params, requestState },
        name: probe.toolName,
        clientCapabilities: {},
      }),
    ctx.config.signal
  );

  // Still refused for its headers, after the retry: the request never
  // reached the tool, so nothing here is about an undeclared capability.
  // Grading it would fail the server with "expected -32021, got -32020".
  if (isHeaderMismatch(result)) {
    const mismatch = jsonRpcError(result);
    return couldNotRunResult(
      meta,
      `The server refused the call to "${probe.toolName}" for its headers (JSON-RPC -32020${
        mismatch?.message ? `: ${mismatch.message}` : ""
      }), so the request never reached the tool and the undeclared-capability path was never exercised`,
      {
        httpStatus: result.status,
        jsonRpcCode: mismatch?.code,
        jsonRpcMessage: mismatch?.message,
      }
    );
  }

  const payload = jsonRpcResult(result);
  if (
    stateOnly ||
    (retries > 0 &&
      payload?.resultType === "complete" &&
      payload.isError !== true)
  ) {
    return couldNotRunResult(
      meta,
      stateOnly
        ? `Tool "${probe.toolName}" kept returning only requestState through ${retries} retries, so the undeclared-capability path was never exercised`
        : `Tool "${probe.toolName}" completed after retrying with requestState, so the undeclared-capability path was never exercised`,
      { httpStatus: result.status, resultType: payload?.resultType, retries }
    );
  }

  if (payload?.resultType === "input_required") {
    return failedResult(
      meta,
      Date.now() - startedAt,
      "Server returned input_required without a valid state-only reply. If it needs a client capability, it must answer JSON-RPC -32021 because the call declared no capabilities",
      { httpStatus: result.status, resultType: payload.resultType }
    );
  }

  if (payload) {
    // A tool error with arguments that fit is the tool failing: the server's.
    if (payload.isError === true) {
      return (
        (await badArgsResult(
          ctx,
          state,
          meta,
          probe.toolName,
          probe.arguments,
          "inputRequiredProbe",
          result.status
        )) ??
        couldNotRunResult(
          meta,
          `Tool "${probe.toolName}" returned a tool error instead of asking for input, so the undeclared-capability path was never exercised`,
          {
            httpStatus: result.status,
            resultType: payload.resultType,
            toolError: true,
          }
        )
      );
    }
    // A tool that never asks for input is the wrong pick for this check: the
    // caller's setup to change, so it costs no point.
    return couldNotRunResult(
      meta,
      `Tool "${probe.toolName}" completed without requesting input, so the undeclared-capability path was never exercised`,
      {
        httpStatus: result.status,
        resultType: payload.resultType,
        ...needsSetupDetails(
          "inputRequiredProbe",
          `Your tool "${probe.toolName}" finished without asking for input, so there was nothing to check. Select a tool that asks for input in setup, then run again.`
        ),
      }
    );
  }

  const { problems, error } = checkRejection(result, {
    status: 400,
    code: MISSING_CLIENT_CAPABILITY,
  });

  // A refusal for bad arguments is about the caller's pick, not about the
  // undeclared capability.
  if (problems.length > 0 && error?.code !== MISSING_CLIENT_CAPABILITY) {
    const badArgs = await badArgsResult(
      ctx,
      state,
      meta,
      probe.toolName,
      probe.arguments,
      "inputRequiredProbe",
      result.status
    );
    if (badArgs) return badArgs;
  }

  const data = error?.data as Record<string, unknown> | undefined;
  if (
    error?.code === MISSING_CLIENT_CAPABILITY &&
    !data?.requiredCapabilities
  ) {
    problems.push("error data must name the requiredCapabilities");
  }

  const details = {
    ...rejectionDetails(result, error),
    requiredCapabilities: data?.requiredCapabilities,
    probedTool: probe.toolName,
  };

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Undeclared client capability was not rejected as required: ${problems.join(
          "; "
        )}`,
        details
      )
    : passedResult(meta, Date.now() - startedAt, details);
}

/**
 * SEP-2243 lists a MISSING required standard header as a validation-failure
 * condition alongside a mismatched one, and states the same remedy for both:
 * "servers **MUST** return HTTP status `400 Bad Request` and **MUST** include a
 * JSON-RPC error response" with code `-32020`. So this asserts both halves at
 * MUST strength, exactly like its `*-header-mismatch` siblings.
 *
 * `Mcp-Method` has no carve-out: the spec calls the standard headers "REQUIRED
 * for compliance" flatly, so a server that serves the request anyway fails.
 * A missing `MCP-Protocol-Version` has its own check,
 * `modern-missing-version-header-rejected`, because that header has a
 * documented escape hatch for servers that still support older clients.
 *
 * The probe targets `server/discover`, which is read-only: a NON-conforming
 * server processes whatever it was sent, and a conformance run must never fire
 * a side-effecting tool to find that out.
 */
async function runMissingMethodHeaderCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-missing-method-header-rejected"];
  const startedAt = Date.now();
  const result = await modernProbe(ctx, {
    id: 7250,
    method: "server/discover",
    omitHeaders: ["Mcp-Method"],
  });

  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(
        "A server/discover with no Mcp-Method header",
        result
      ),
      rejectionDetails(result, undefined)
    );
  }

  const { problems, error } = checkRejection(result, {
    status: 400,
    code: HEADER_MISMATCH,
  });

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `A request omitting the required Mcp-Method header was not rejected as required: ${problems.join(
          "; "
        )}`,
        rejectionDetails(result, error)
      )
    : passedResult(
        meta,
        Date.now() - startedAt,
        rejectionDetails(result, error)
      );
}

/** The first protocol version that defined the `MCP-Protocol-Version` header. */
const VERSION_HEADER_INTRODUCED = "2025-06-18";

/**
 * Whether a listed version is from before the header existed. Versions are
 * `YYYY-MM-DD` dates, so they compare as strings.
 */
function isPreHeaderVersion(version: unknown): boolean {
  return (
    typeof version === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(version) &&
    version < VERSION_HEADER_INTRODUCED
  );
}

/**
 * `supportedVersions` from a 2xx `server/discover` result, or `undefined` when
 * discovery failed or listed none.
 */
async function discoveredVersions(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<unknown[] | undefined> {
  let discover: RawHttpResult;
  try {
    discover = await discoverOnce(ctx, state);
  } catch {
    ctx.config.signal?.throwIfAborted();
    return undefined;
  }
  if (discover.status < 200 || discover.status >= 300) return undefined;
  const supported = jsonRpcResult(discover)?.supportedVersions;
  // An empty list says nothing about older clients either.
  return Array.isArray(supported) && supported.length > 0
    ? supported
    : undefined;
}

/**
 * 2026-07-28 Streamable HTTP, Protocol Version Header: "A server that does not
 * support such clients **MUST** reject a request without the header per Server
 * Validation", which is HTTP 400 with JSON-RPC `-32020`. The same paragraph
 * lets a server that still supports clients older than 2025-06-18 treat the
 * request as `2025-03-26`, and nothing on the wire says which kind of server
 * this is. So the check grades only what it can prove:
 *
 * - served normally: the escape hatch may apply, so not applicable;
 * - refused with 400 and -32020: pass;
 * - refused another way: fail, unless `server/discover` itself lists a version
 *   older than 2025-06-18, which says the escape hatch applies; when discovery
 *   cannot be read, the check could not run.
 *
 * The probe is the normal `server/discover` with only the header left out.
 * `server/discover` is read-only, so a server that serves it runs nothing.
 */
async function runMissingVersionHeaderCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-missing-version-header-rejected"];
  const startedAt = Date.now();
  let result: RawHttpResult;
  try {
    // An operator's custom header must not put back the one left out.
    result = await modernProbe(
      withoutCustomHeader(ctx, "MCP-Protocol-Version"),
      {
        id: 7260,
        method: "server/discover",
        omitHeaders: ["MCP-Protocol-Version"],
      }
    );
  } catch (thrown) {
    ctx.config.signal?.throwIfAborted();
    // The server never judged the header. A timeout is handled by the caller.
    if (isUnreachable(thrown)) {
      return couldNotRunResult(
        meta,
        `The server could not be reached: ${errorMessage(thrown)}`
      );
    }
    throw thrown;
  }
  const error = jsonRpcError(result);

  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(
        "A server/discover with no MCP-Protocol-Version header",
        result
      ),
      rejectionDetails(result, error)
    );
  }
  if (result.status === 401) {
    // A login wall that answers with a JSON-RPC body: still no sign of how
    // the server treats the missing header.
    return couldNotRunResult(
      meta,
      "A server/discover with no MCP-Protocol-Version header got HTTP 401, so the server never judged the header",
      rejectionDetails(result, error)
    );
  }

  const { problems } = checkRejection(result, {
    status: 400,
    code: HEADER_MISMATCH,
  });
  if (problems.length === 0) {
    return passedResult(
      meta,
      Date.now() - startedAt,
      rejectionDetails(result, error)
    );
  }

  if (
    result.status >= 200 &&
    result.status < 300 &&
    !error &&
    jsonRpcResult(result)
  ) {
    return notApplicableResult(
      meta,
      `The server answered a request with no MCP-Protocol-Version header (HTTP ${result.status}). The spec allows this for a server that still supports clients older than 2025-06-18.`,
      rejectionDetails(result, error)
    );
  }

  if (result.bodyError !== undefined && !error) {
    // The answer was cut off before any error object was read.
    return couldNotRunResult(
      meta,
      `The answer to a request with no MCP-Protocol-Version header could not be read in full (${result.bodyError}), so its error code is unknown`,
      { ...rejectionDetails(result, error), bodyError: result.bodyError }
    );
  }

  const supported = await discoveredVersions(ctx, state);
  if (supported === undefined) {
    // Unreadable discovery does not prove the escape hatch is absent.
    return couldNotRunResult(
      meta,
      `The server did not refuse a request with no MCP-Protocol-Version header as required (${problems.join(
        "; "
      )}), and server/discover did not list its supported versions, so the check cannot tell whether the server still supports clients older than 2025-06-18`,
      rejectionDetails(result, error)
    );
  }
  if (supported.some(isPreHeaderVersion)) {
    return notApplicableResult(
      meta,
      "The server lists a protocol version older than 2025-06-18, so it may treat a request with no MCP-Protocol-Version header as 2025-03-26.",
      { ...rejectionDetails(result, error), supportedVersions: supported }
    );
  }

  return failedResult(
    meta,
    Date.now() - startedAt,
    `A request with no MCP-Protocol-Version header was not refused as required: ${problems.join(
      "; "
    )}`,
    rejectionDetails(result, error)
  );
}

/**
 * RFC 9110 field names are case-insensitive, and SEP-2243 restates it as a MUST
 * for both sides. This is an ACCEPTANCE check: the server has to answer the
 * same request normally when the header names arrive in a different case.
 *
 * It is testable through the ordinary guarded transport because Node's fetch
 * preserves the header-name casing it is handed on the wire — only `Headers`
 * ITERATION lowercases, which is a red herring. The probe sends deliberately
 * mixed case, so a server doing exact-string matching on `MCP-Protocol-Version`
 * fails while a conforming one is unaffected.
 *
 * NOT TESTED HERE: optional whitespace around header VALUES (RFC 9110
 * `field-line = field-name ":" OWS field-value OWS`), which servers must also
 * accept. `Headers.set` normalizes the value before it reaches the socket, so
 * sending OWS would require a raw-socket transport — and that would bypass
 * `config.fetchFn`, the SSRF guard every probe in this suite deliberately dials
 * through. Trading a hosted-mode network guard for one acceptance assertion is
 * the wrong trade; the gap is recorded here rather than closed unsafely.
 */
async function runHeaderCaseInsensitivityCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-header-names-case-insensitive"];
  const startedAt = Date.now();

  const result = await modernProbe(ctx, {
    id: 7270,
    method: "server/discover",
    headerNameTransform: alternatingCase,
  });

  const payload = jsonRpcResult(result);
  const error = jsonRpcError(result);
  const sentHeaderNames = Object.keys(
    modernHeaders({
      protocolVersion: protocolVersion(ctx),
      method: "server/discover",
    })
  ).map(alternatingCase);

  const details = {
    httpStatus: result.status,
    jsonRpcCode: error?.code,
    jsonRpcMessage: error?.message,
    sentHeaderNames,
  };

  if (result.status === 200 && payload) {
    return passedResult(meta, Date.now() - startedAt, details);
  }

  return failedResult(
    meta,
    Date.now() - startedAt,
    `Server rejected a well-formed request whose standard header names differ only in case (HTTP ${result.status}${
      error ? `, JSON-RPC ${error.code}` : ""
    }); RFC 9110 field names are case-insensitive and SEP-2243 requires case-insensitive comparison`,
    details
  );
}

/**
 * `mCp-PrOtOcOl-VeRsIoN` — neither the canonical spelling nor all-lower, so a
 * server matching either exact string is caught. Deterministic, so a failure
 * report names the exact bytes that were sent.
 */
function alternatingCase(name: string): string {
  let letterIndex = 0;
  return [...name]
    .map((character) => {
      if (!/[a-z]/i.test(character)) return character;
      const upper = letterIndex % 2 === 1;
      letterIndex += 1;
      return upper ? character.toUpperCase() : character.toLowerCase();
    })
    .join("");
}

/**
 * "If an output schema is provided: Servers **MUST** provide structured results
 * that conform to this schema."
 *
 * FIXTURE-GATED, and unavoidably so. The obligation binds a value the server
 * only produces by EXECUTING the tool, and nothing in a tool's advertised
 * metadata says whether executing it is safe — a run that guessed would
 * eventually charge a card or delete a row on somebody's production server. So
 * the operator names the calls that are safe. Without one, the check is NOT
 * APPLICABLE only when no tool declares an `outputSchema` (the MUST binds
 * nothing); when one does, the MUST went unverified, so it could not run, like
 * every other check whose probe tool was not named.
 *
 * The declared schema is validated with the same dialect-aware validator the
 * MCP client uses for tool inputs, so a tool declaring draft-07 (which
 * `zod-to-json-schema` emits by default) is judged under draft-07 rather than
 * rejected for not being 2020-12. A schema in any other dialect cannot be
 * validated at all, so its result is reported as not checked instead of
 * passing unseen.
 */
async function runToolOutputSchemaCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-tool-output-schema-conformant"];
  const startedAt = Date.now();
  const fixtures = ctx.config.fixtures.toolCalls;

  // An unreadable discover answer says nothing about the server's tools, so it
  // cannot make the check not applicable.
  const discover = await discoverOnce(ctx, state);
  if (jsonRpcResult(discover) === undefined) {
    return couldNotRunResult(
      meta,
      `server/discover did not return a usable result (HTTP ${discover.status}), so whether any tool declares an outputSchema is unknown`,
      { httpStatus: discover.status }
    );
  }
  const capabilities = advertisedCapabilities(discover);
  if (capabilities.tools === undefined) {
    return notApplicableResult(
      meta,
      "Server does not advertise the tools capability"
    );
  }

  const { schemas: declared, complete } = await toolOutputSchemas(ctx, state);
  return await gradeToolOutputSchemas(meta, startedAt, {
    signal: ctx.config.signal,
    era: ctx.config.era,
    fixtures,
    declared,
    complete,
    callTool: (fixture, id) =>
      modernToolCall(ctx, state, {
        id,
        method: "tools/call",
        params: {
          name: fixture.toolName,
          arguments: fixture.arguments ?? {},
        },
        name: fixture.toolName,
      }),
    badArgs: (toolName, args, httpStatus) =>
      badArgsResult(
        ctx,
        state,
        meta,
        toolName,
        args,
        "toolCallProbe",
        httpStatus
      ),
  });
}

/**
 * Tool name → declared `outputSchema`, read from the client phase's snapshot
 * when there was one and otherwise from a raw `tools/list` walk. The raw
 * fallback matters: a raw-only check selection opens no client session, and a
 * check that only worked inside a full run would be untestable on its own.
 */
async function toolOutputSchemas(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<{ schemas: Map<string, unknown>; complete: boolean }> {
  const schemas = new Map<string, unknown>();
  for (const tool of ctx.surface?.tools ?? []) {
    const outputSchema = (tool as { outputSchema?: unknown }).outputSchema;
    if (outputSchema !== undefined) schemas.set(tool.name, outputSchema);
  }
  // The client snapshot is one aggregate `listTools` call with no record of
  // whether it read every page, so only a schema it holds is trusted. To show
  // that NO tool declares one, walk the raw listing, which reports completion.
  if (schemas.size > 0) {
    return { schemas, complete: true };
  }

  const walk = await walkToolsOnce(ctx, state);
  for (const entry of walk.tools) {
    if (typeof entry.name === "string" && entry.outputSchema !== undefined) {
      schemas.set(entry.name, entry.outputSchema);
    }
  }
  return {
    schemas,
    complete: walk.termination === "complete" && !walk.malformedPage,
  };
}

/**
 * Render the operator's `prompts/get` fixtures. This asserts nothing on its
 * own — every structural requirement on a `GetPromptResult` is stated by the
 * revision's JSON Schema, and `wire-schema-valid` already grades that. What it
 * does is make the frame EXIST: an unfixtured run never issues a `prompts/get`
 * with real arguments, so `GetPromptResult` is a shape our conformance path has
 * never once looked at. Driving it through the raw harness puts it in the
 * run-wide wire record, where the schema check picks it up.
 */
export async function drivePromptFixtures(
  ctx: RawHttpCheckContext
): Promise<number> {
  const fixtures = ctx.config.fixtures.promptGets;
  if (fixtures.length === 0 || ctx.config.era !== "modern") return 0;

  // Its own discover rather than the modern track's shared one: this is driven
  // by the wire-schema check, which runs after the modern track has finished
  // (and may not have run at all — a run can select the schema check alone).
  const discover = await modernProbe(ctx, {
    id: 7969,
    method: "server/discover",
  });
  if (advertisedCapabilities(discover).prompts === undefined) return 0;

  let id = 7970;
  let driven = 0;
  for (const fixture of fixtures) {
    await modernProbe(ctx, {
      id: id++,
      method: "prompts/get",
      params: {
        name: fixture.promptName,
        ...(fixture.arguments ? { arguments: fixture.arguments } : {}),
      },
      name: fixture.promptName,
    });
    driven += 1;
  }
  return driven;
}

async function runRemovedMethodsCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-removed-methods-not-found"];
  const startedAt = Date.now();
  const problems: string[] = [];
  const unobserved: string[] = [];
  const observed: Record<string, unknown> = {};

  let legacyVersion: string | undefined;
  let id = 7700;
  for (const method of REMOVED_MODERN_METHODS) {
    const requestId = id++;
    const result = await modernProbe(ctx, { id: requestId, method });
    if (method === "initialize") {
      legacyVersion = legacyInitializeVersion(result, requestId);
      if (legacyVersion) {
        observed[method] = {
          httpStatus: result.status,
          protocolVersion: legacyVersion,
        };
        continue;
      }
    }
    if (answeredInFrontOfServer(result, 404)) {
      // A gateway or a login wall answered: this method's rule went unseen,
      // which says nothing about the server's own answer to it.
      unobserved.push(method);
      observed[method] = { httpStatus: result.status };
      continue;
    }
    const { problems: methodProblems, error } = checkRejection(result, {
      status: 404,
      code: METHOD_NOT_FOUND,
    });
    observed[method] = {
      httpStatus: result.status,
      jsonRpcCode: error?.code,
    };
    for (const problem of methodProblems) {
      problems.push(`${method}: ${problem}`);
    }
  }

  const details = { removedMethods: observed };
  if (problems.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Methods removed by the 2026 revision were not rejected as required: ${problems.join("; ")}`,
      details
    );
  }
  if (legacyVersion) {
    return notApplicableResult(
      meta,
      `initialize negotiated legacy MCP ${legacyVersion}`,
      details
    );
  }
  if (unobserved.length > 0) {
    const statuses = [
      ...new Set(
        unobserved.map(
          (method) => (observed[method] as { httpStatus: number }).httpStatus
        )
      ),
    ];
    return couldNotRunResult(
      meta,
      `${unobserved.join(", ")} returned HTTP ${statuses.join("/")} with no JSON-RPC error body, so something in front of the server answered and no MCP-layer response was observed to judge`,
      // One status for every unseen method keeps a 401 recognized as a login.
      statuses.length === 1 ? { ...details, httpStatus: statuses[0] } : details
    );
  }
  return passedResult(meta, Date.now() - startedAt, details);
}

/**
 * The server's resource templates, read raw to the last page and shared by
 * both missing-resource checks. Read only when the probe answered with a
 * result, so a server that answers an error gets no extra request.
 */
async function listedResourceTemplates(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<TemplateListing> {
  state.resourceTemplates ??= walkResourceTemplates(
    (id, cursor) =>
      modernProbe(ctx, {
        id,
        method: "resources/templates/list",
        ...(cursor !== undefined ? { params: { cursor } } : {}),
      }),
    7850
  );
  return await state.resourceTemplates;
}

/**
 * The missing-resource probe answered with a RESULT through a listed template
 * that can match its made-up URI: that URI may name a real resource, so the
 * answer says nothing about a missing one. An error answer is still graded,
 * because then the server itself called the URI missing.
 */
async function readThroughTemplate(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  meta: CheckMeta,
  probe: { uri: string; result: RawHttpResult },
  details: Record<string, unknown>
): Promise<MCPCheckResult | undefined> {
  if (jsonRpcResult(probe.result) === undefined) return undefined;
  const listing = await listedResourceTemplates(ctx, state);
  const template = listing.templates.find((candidate) =>
    templateMayMatch(candidate, probe.uri)
  );
  if (template === undefined) {
    if (listing.complete) return undefined;
    // An unread page may hold a template that serves the URI.
    return couldNotRunResult(
      meta,
      "The server answered the made-up URI " +
        probe.uri +
        " with a result, and resources/templates/list could not be read to the end, so a template on an unread page may serve that URI; the read cannot show how the server treats a missing resource",
      { ...details, templateListingComplete: false }
    );
  }
  return couldNotRunResult(
    meta,
    `The made-up URI ${probe.uri} matches the listed resource template ${template}, and the server answered it with a result, so the URI may name a resource that exists; the read cannot show how the server treats a missing one`,
    { ...details, matchingTemplate: template }
  );
}

/**
 * One read of a resource that does not exist, shared by the two checks that
 * grade the answer. Probing twice would ask the server the same question with
 * two different uris and let the checks disagree about what it said.
 */
async function missingResourceProbe(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<{ uri: string; result: RawHttpResult }> {
  if (!state.missingResource) {
    const uri = `mcpjam-conformance://missing/${Date.now()}`;
    state.missingResource = modernProbe(ctx, {
      id: 7800,
      method: "resources/read",
      params: { uri },
      name: uri,
    }).then((result) => ({ uri, result }));
  }
  return await state.missingResource;
}

/**
 * "Servers **MUST NOT** return an empty `contents` array for a non-existent
 * resource. An empty array is ambiguous — it could mean the resource exists but
 * has no content, or that it doesn't exist at all."
 *
 * Distinct from the -32602 check beside it, and not implied by it: a server can
 * answer the right ERROR code on one path and still answer `{ contents: [] }`
 * on another, and a client cannot tell that second answer from a legitimately
 * empty resource. That ambiguity is the whole reason the sentence exists.
 */
async function runResourceEmptyContentsCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-resource-read-no-empty-contents"];
  const startedAt = Date.now();
  const capabilities = advertisedCapabilities(await discoverOnce(ctx, state));

  if (capabilities.resources === undefined) {
    return notApplicableResult(
      meta,
      "Server does not advertise the resources capability"
    );
  }

  const probe = await missingResourceProbe(ctx, state);

  const payload = jsonRpcResult(probe.result);
  const contents = payload?.contents;
  const details = {
    httpStatus: probe.result.status,
    probedUri: probe.uri,
    contents,
  };
  const throughTemplate = await readThroughTemplate(
    ctx,
    state,
    meta,
    probe,
    details
  );
  if (throughTemplate) return throughTemplate;

  if (Array.isArray(contents) && contents.length === 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Reading the non-existent resource ${probe.uri} returned an empty contents array; a client cannot tell that from a resource that exists and is empty, so the spec requires a JSON-RPC error instead`,
      details
    );
  }

  return passedResult(meta, Date.now() - startedAt, details);
}

async function runResourceNotFoundCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta =
    MODERN_CHECK_METADATA["modern-resource-not-found-invalid-params"];
  const startedAt = Date.now();
  const capabilities = advertisedCapabilities(await discoverOnce(ctx, state));

  if (capabilities.resources === undefined) {
    return notApplicableResult(
      meta,
      "Server does not advertise the resources capability"
    );
  }

  const probe = await missingResourceProbe(ctx, state);
  const { uri: missingUri, result } = probe;

  const error = jsonRpcError(result);
  const problems: string[] = [];
  if (!error) {
    problems.push("expected an in-band JSON-RPC error object, got none");
  } else if (error.code !== INVALID_PARAMS) {
    problems.push(
      `expected in-band JSON-RPC code ${INVALID_PARAMS}, got ${error.code}`
    );
  }

  const details = { ...rejectionDetails(result, error), probedUri: missingUri };
  const throughTemplate = await readThroughTemplate(
    ctx,
    state,
    meta,
    probe,
    details
  );
  if (throughTemplate) return throughTemplate;

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Reading an unknown resource was not rejected as required: ${problems.join(
          "; "
        )}`,
        details
      )
    : passedResult(meta, Date.now() - startedAt, details);
}

/** Capture transport failures as missing evidence, not a logging violation. */
async function captureLogProbe(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  meta: CheckMeta,
  options: Parameters<typeof modernProbe>[1]
): Promise<
  | { response: RawHttpResult; attempts: RawHttpResult[] }
  | { unavailable: MCPCheckResult; attempts: RawHttpResult[] }
> {
  // A tool call may be sent twice (refused for its headers, then retried).
  // `attempts` keeps every answer that came back, also when a later try
  // throws; `response` is the last one.
  const attempts: RawHttpResult[] = [];
  try {
    if (options.method === "tools/call" && options.name !== undefined) {
      const response = await modernToolCall(
        ctx,
        state,
        { ...options, name: options.name },
        attempts
      );
      return { response, attempts };
    }
    const response = await modernProbe(ctx, options);
    attempts.push(response);
    return { response, attempts };
  } catch (error) {
    // A cancelled run stops here; it is not a probe the server failed.
    ctx.config.signal?.throwIfAborted();
    return {
      unavailable: couldNotRunResult(
        meta,
        `Could not complete the logging probe: ${errorMessage(error)}`,
        { probedTool: options.name, requestedLogLevel: options.logLevel }
      ),
      attempts,
    };
  }
}

/** A tool error, rejected request, or unfinished body cannot prove silence. */
function unavailableLogProbe(
  meta: CheckMeta,
  response: RawHttpResult,
  probedTool: string
): MCPCheckResult | undefined {
  const result = jsonRpcResult(response);
  if (
    response.bodyError ||
    response.status < 200 ||
    response.status >= 300 ||
    jsonRpcError(response) ||
    !result ||
    result.resultType !== COMPLETE_RESULT_TYPE ||
    result.isError === true
  ) {
    return couldNotRunResult(
      meta,
      "Could not complete the supplied logging tool call",
      {
        probedTool,
        httpStatus: response.status,
        jsonRpcCode: jsonRpcError(response)?.code,
        bodyError: response.bodyError,
        resultType: result?.resultType,
        toolError: result?.isError === true,
      }
    );
  }
  return undefined;
}

async function runLogLevelCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-logs-require-log-level"];
  const startedAt = Date.now();
  const probe = ctx.config.logProbe;

  // First call without opt-in: any log records are a violation, even if the
  // request subsequently fails. Only a completed call can prove silence.
  const silent = await captureLogProbe(
    ctx,
    state,
    meta,
    probe
      ? {
          id: 7900,
          method: "tools/call",
          params: { name: probe.toolName, arguments: probe.arguments ?? {} },
          name: probe.toolName,
        }
      : { id: 7900, method: "server/discover" }
  );
  // Every answer to the silent call counts, a refused first try included: a
  // log on a request that asked for none is the violation, whether or not the
  // request went on to succeed. So the logs are read before an unfinished
  // retry can turn the check into "could not run".
  const unrequested = silent.attempts.flatMap(logRecords);
  if (unrequested.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Server emitted ${unrequested.length} log notification(s) for a request that carried no modern log level`,
      {
        logNotificationCount: unrequested.length,
        probedTool: probe?.toolName,
      }
    );
  }
  if ("unavailable" in silent) return silent.unavailable;

  if (!probe) {
    return couldNotRunResult(
      meta,
      "No logProbe configured, so the run had no request the server is known to log about. Configure a safe tool that produces logs when requested.",
      { logNotificationCount: 0, missingInput: "logProbe" }
    );
  }
  const silentUnavailable = unavailableLogProbe(
    meta,
    silent.response,
    probe.toolName
  );
  if (silentUnavailable) {
    return (
      (await badArgsResult(
        ctx,
        state,
        meta,
        probe.toolName,
        probe.arguments,
        "logProbe",
        silent.response.status
      )) ?? silentUnavailable
    );
  }

  // The same tool asking for logs. What it sends is reported, not graded:
  // with a level the server "MAY send" `notifications/message` (2026-07-28
  // `server/utilities/logging.mdx`), so none at all is allowed. The
  // `readiness-log-level-filtering` advice is where a silent tool shows up.
  const requested = await captureLogProbe(ctx, state, meta, {
    id: 7901,
    method: "tools/call",
    params: { name: probe.toolName, arguments: probe.arguments ?? {} },
    name: probe.toolName,
    logLevel: "debug",
  });
  if ("unavailable" in requested) return requested.unavailable;
  const requestedUnavailable = unavailableLogProbe(
    meta,
    requested.response,
    probe.toolName
  );
  if (requestedUnavailable) {
    return (
      (await badArgsResult(
        ctx,
        state,
        meta,
        probe.toolName,
        probe.arguments,
        "logProbe",
        requested.response.status
      )) ?? requestedUnavailable
    );
  }

  const details = {
    logNotificationCount: 0,
    probedTool: probe.toolName,
    requestedLogLevel: "debug",
    logNotificationCountWithLevel: logRecords(requested.response).length,
  };
  return passedResult(meta, Date.now() - startedAt, details);
}

/** S494; the grading lives in `stream-notifications.ts`. */
async function runStreamNotifications(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta =
    MODERN_CHECK_METADATA["modern-stream-notifications-relate-to-request"];
  const startedAt = Date.now();
  // A call the check's timer ended saw no answer, so it is no failure. The
  // run's own abort still ends the run.
  return await couldNotRunOnTimeout(meta, ctx.config, () =>
    runStreamNotificationsCheck(meta, startedAt, {
      probe: ownOrShared(
        ctx.config.streamNotificationsProbe,
        ctx.config.logProbe
      ),
      inputSchema: (toolName) => toolInputSchema(ctx, state, toolName),
      send: (probe, paramHeaders) =>
        modernProbe(ctx, {
          id: 7910,
          method: "tools/call",
          params: { name: probe.toolName, arguments: probe.arguments ?? {} },
          name: probe.toolName,
          logLevel: STREAM_NOTIFICATIONS_LOG_LEVEL,
          progressToken: STREAM_NOTIFICATIONS_PROGRESS_TOKEN,
          paramHeaders,
          // A stream that breaks after an unrelated notice still showed it.
          observeSse: true,
        }),
      signal: ctx.config.signal,
      badArgs: (tool, args, status) =>
        badArgsResult(ctx, state, meta, tool, args, "logProbe", status),
    })
  );
}

/** S129; the grading lives in `missing-name-header-status.ts`. */
async function runMissingNameHeaderStatus(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  startedAt: number
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-missing-name-header-status"];
  // The capability gate already graded an unusable discovery.
  const capabilities = advertisedCapabilities(await discoverOnce(ctx, state));
  // An operator's custom header must not put back the one left out.
  const bare = withoutCustomHeader(ctx, MISSING_NAME_HEADER);
  // A call the check's timer ended saw no refusal, so it is no failure.
  return await couldNotRunOnTimeout(meta, ctx.config, () =>
    runMissingNameHeaderStatusCheck(meta, startedAt, {
      hasTools: capabilities.tools !== undefined,
      probe: ownOrShared(
        ctx.config.missingNameHeaderStatusProbe,
        ctx.config.fixtures.toolCalls[0]
      ),
      inputSchema: (toolName) => toolInputSchema(ctx, state, toolName),
      listingComplete: () => toolsListingComplete(ctx, state),
      listingStatus: () =>
        walkToolsOnce(ctx, state).then(
          (w) => w.failedPageStatus,
          () => undefined
        ),
      send: (probe, paramHeaders) =>
        modernProbe(bare, {
          id: 8129,
          method: "tools/call",
          params: { name: probe.toolName, arguments: probe.arguments ?? {} },
          name: probe.toolName,
          omitHeaders: [MISSING_NAME_HEADER],
          paramHeaders,
        }),
      signal: ctx.config.signal,
      badArgs: (tool, args, status) =>
        badArgsResult(ctx, state, meta, tool, args, "toolCallProbe", status),
    })
  );
}

/**
 * Outcome of the shared subscription probe: either an observed stream, or a
 * reason none could be observed. A reason is always a SKIP for both
 * checks — "this server has nothing to subscribe to" and "this server would
 * not open a stream" are not violations of the MUSTs asserted here, and
 * a check that failed on them would be reporting a conformance failure it did
 * not observe.
 */
/**
 * Forward the probe's own classification: one call site funnels three distinct
 * unavailable reasons, and only the "nothing subscribable advertised" one is
 * genuinely inapplicable. Hardcoding either value here would mislabel two of
 * the three.
 */
function skippedFromProbe(
  check: Parameters<typeof notApplicableResult>[0],
  reason: string,
  skipReason: MCPCheckSkipReason,
  details?: Record<string, unknown>
): MCPCheckResult {
  return skipReason === "could-not-run"
    ? couldNotRunResult(check, reason, details)
    : notApplicableResult(check, reason, details);
}

type SubscriptionProbe =
  | { kind: "observed"; observation: ListenObservation }
  | {
      kind: "unavailable";
      reason: string;
      /**
       * Why the probe yielded nothing. A server that advertises nothing
       * subscribable has no obligation to test; one that refused to open a
       * stream, or whose stream could not be read, leaves the subscription
       * MUSTs untested.
       */
      skipReason: MCPCheckSkipReason;
      details?: Record<string, unknown>;
      /**
       * The listen answer, when one came back but was not a readable stream.
       * Messages read before a stream broke still count (S493, progress).
       */
      observation?: ListenObservation;
    };

/**
 * The filter to request, derived from what the server ADVERTISES. Asking for
 * a notification type the server never advertised would make the honored
 * filter narrower than the requested one for a legitimate reason, muddying
 * the filtering assertion; asking for exactly the advertised set keeps
 * "requested" and "should be honored" the same thing.
 */
function subscribableFilter(
  ctx: RawHttpCheckContext,
  discover: RawHttpResult
): SubscriptionFilterWire {
  const capabilities = advertisedCapabilities(discover);
  const listChanged = (key: "tools" | "prompts" | "resources"): boolean => {
    const capability = capabilities[key];
    return (
      capability !== null &&
      typeof capability === "object" &&
      (capability as Record<string, unknown>).listChanged === true
    );
  };
  const resources = capabilities.resources as
    Record<string, unknown> | undefined;
  const watchedUri = ctx.surface?.resourceUris[0];

  return {
    ...(listChanged("tools") ? { toolsListChanged: true } : {}),
    ...(listChanged("prompts") ? { promptsListChanged: true } : {}),
    ...(listChanged("resources") ? { resourcesListChanged: true } : {}),
    ...(resources?.subscribe === true && watchedUri
      ? { resourceSubscriptions: [watchedUri] }
      : {}),
  };
}

function isEmptyFilter(filter: SubscriptionFilterWire): boolean {
  return (
    !filter.toolsListChanged &&
    !filter.promptsListChanged &&
    !filter.resourcesListChanged &&
    (filter.resourceSubscriptions?.length ?? 0) === 0
  );
}

async function probeSubscription(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<SubscriptionProbe> {
  const filter = subscribableFilter(ctx, await discoverOnce(ctx, state));
  if (isEmptyFilter(filter)) {
    return {
      kind: "unavailable",
      skipReason: "not-applicable",
      reason: `Server advertises no subscribable notification type (tools/prompts/resources listChanged, or resources.subscribe with a listed resource), so no ${LISTEN_METHOD} stream can be opened`,
    };
  }

  let observation: ListenObservation;
  try {
    observation = await observeListenStream(ctx, {
      id: 8000,
      filter,
      protocolVersion: protocolVersion(ctx),
      maxMs: Math.min(ctx.config.checkTimeout, LISTEN_OBSERVATION_WINDOW_MS),
    });
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    if (!isRequestTimeoutError(error)) throw error;
    return {
      kind: "unavailable",
      skipReason: "could-not-run",
      reason: checkTimedOutMessage(ctx.config.checkTimeout),
      details: checkTimedOutDetails(ctx.config.checkTimeout),
    };
  }

  // Stream frames reach the run-wide record here rather than at the
  // `rawRequest` seam: the listen body is read INCREMENTALLY and legitimately
  // never ends, so the buffering capture that feeds every other raw probe
  // cannot see it. Without this the schema check would silently skip every
  // subscription notification a run observed. Recorded before the outcome
  // checks, so frames read before a stream broke still count.
  ctx.recorder?.recordStreamMessages(observation.messages, {
    origin: `${LISTEN_METHOD} stream`,
    requestMethod: LISTEN_METHOD,
    requestId: observation.subscriptionId,
    sseStream: {
      requestMethod: LISTEN_METHOD,
      protocolVersion: protocolVersion(ctx),
    },
  });

  if (observation.outcome === "not-a-stream") {
    const code = (
      observation.json as { error?: { code?: unknown } } | undefined
    )?.error?.code;
    return {
      kind: "unavailable",
      skipReason: "could-not-run",
      reason: `Server did not open a ${LISTEN_METHOD} stream (HTTP ${observation.status}, content-type "${observation.contentType}"), so the subscription MUSTs could not be observed`,
      details: { httpStatus: observation.status, jsonRpcCode: code },
      observation,
    };
  }
  if (observation.outcome === "stream-error") {
    return {
      kind: "unavailable",
      skipReason: "could-not-run",
      reason: `The ${LISTEN_METHOD} stream could not be read to a stopping point (${observation.streamError}); reported as a skip rather than a conformance failure`,
      details: { httpStatus: observation.status },
      observation,
    };
  }

  return { kind: "observed", observation };
}

function subscriptionOnce(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<SubscriptionProbe> {
  state.subscription ??= probeSubscription(ctx, state);
  return state.subscription;
}

/** The change notifications the stream carried, in wire order. */
function subscriptionNotifications(observation: ListenObservation): Array<{
  index: number;
  method: SubscriptionNotificationMethod;
  message: Record<string, unknown>;
}> {
  return observation.messages.flatMap((message, index) =>
    typeof message.method === "string" &&
    isSubscriptionNotificationMethod(message.method)
      ? [{ index, method: message.method, message }]
      : []
  );
}

/**
 * What every subscription check reports about the stream. The acknowledged
 * filter is compared with the requested one here, as a client SHOULD. A
 * server may honor only part of the request, so a difference is reported and
 * never fails a check.
 */
function observationDetails(
  observation: ListenObservation
): Record<string, unknown> {
  return {
    subscriptionId: observation.subscriptionId,
    requestedFilter: observation.requestedFilter,
    ...compareAcknowledgedFilter(observation),
    messageCount: observation.messages.length,
    streamOutcome: observation.outcome,
    observedMs: observation.observedMs,
  };
}

async function runSubscriptionAckOrderingCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta =
    MODERN_CHECK_METADATA["modern-subscription-ack-precedes-notifications"];
  const startedAt = Date.now();
  const probe = await subscriptionOnce(ctx, state);
  if (probe.kind === "unavailable") {
    return skippedFromProbe(
      meta,
      probe.reason,
      probe.skipReason,
      probe.details
    );
  }

  const { observation } = probe;
  const ackIndex = observation.messages.findIndex(
    (message) => message.method === SUBSCRIPTION_ACK_METHOD
  );
  const notifications = subscriptionNotifications(observation);
  const firstNotification = notifications[0];
  const details = {
    ...observationDetails(observation),
    ackIndex,
    firstNotificationIndex: firstNotification?.index ?? -1,
  };

  // SUB-A1 (strict): a message carrying the subscription's ID that arrives
  // before the acknowledgement breaks the rule, and with no acknowledgement
  // every message came before it.
  const early = firstTaggedBeforeAck(observation, ackIndex);

  if (ackIndex === -1 && notifications.length === 0) {
    if (early) {
      return failedResult(
        meta,
        Date.now() - startedAt,
        `Server sent ${early.method} carrying the subscription's ID but never sent ${SUBSCRIPTION_ACK_METHOD}, so the acknowledgement was not the first message`,
        details
      );
    }
    return couldNotRunResult(
      meta,
      `The ${LISTEN_METHOD} stream carried no acknowledgement and no message carrying the subscription's ID within ${observation.observedMs}ms, so the ordering MUST was never exercised`,
      details
    );
  }
  if (ackIndex === -1) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Server emitted ${notifications.length} subscription notification(s) but never sent ${SUBSCRIPTION_ACK_METHOD}`,
      details
    );
  }
  if (firstNotification && firstNotification.index < ackIndex) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Server emitted ${firstNotification.method} before ${SUBSCRIPTION_ACK_METHOD} (notification at frame ${firstNotification.index}, acknowledgement at frame ${ackIndex})`,
      details
    );
  }

  if (early) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `Server sent ${early.method} carrying the subscription's ID before ${SUBSCRIPTION_ACK_METHOD} (message at frame ${early.index}, acknowledgement at frame ${ackIndex})`,
      details
    );
  }

  return passedResult(meta, Date.now() - startedAt, {
    ...details,
    notificationCount: notifications.length,
  });
}

async function runSubscriptionFilterAndTaggingCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-subscription-filter-and-tagging"];
  const startedAt = Date.now();
  const probe = await subscriptionOnce(ctx, state);
  if (probe.kind === "unavailable") {
    return skippedFromProbe(
      meta,
      probe.reason,
      probe.skipReason,
      probe.details
    );
  }

  const { observation } = probe;
  if (observation.messages.length === 0) {
    return couldNotRunResult(
      meta,
      `The ${LISTEN_METHOD} stream carried no message within ${observation.observedMs}ms, so neither filtering nor tagging could be observed`,
      observationDetails(observation)
    );
  }

  const problems: string[] = [];
  const untagged: Array<{ index: number; method: unknown; tag: unknown }> = [];

  for (const [index, message] of observation.messages.entries()) {
    const tag = subscriptionTagOf(message);
    // A server that stamps the id as a string still identifies the stream
    // unambiguously; only a MISSING or DIFFERENT id is a violation.
    if (!tagMatchesSubscription(tag, observation.subscriptionId)) {
      untagged.push({
        index,
        method: message.method ?? "(result)",
        tag,
      });
    }
  }
  if (untagged.length > 0) {
    problems.push(
      `${untagged.length} message(s) were not tagged with the subscription id ${observation.subscriptionId}`
    );
  }

  const { notificationMethods, unrequested } =
    checkSubscriptionFilter(observation);
  if (unrequested.length > 0) {
    problems.push(
      `${
        unrequested.length
      } notification(s) were of a type the subscription never requested: ${[
        ...new Set(unrequested),
      ].join(", ")}`
    );
  }

  const details = {
    ...observationDetails(observation),
    notificationMethods,
    untaggedMessages: untagged,
  };

  return problems.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        `Subscription stream violated the filtering/tagging MUST: ${problems.join(
          "; "
        )}`,
        details
      )
    : passedResult(meta, Date.now() - startedAt, details);
}

/**
 * S493 (`modern-no-requests-on-listen-stream`), 2026-07-28.
 * basic/patterns/index.mdx: "Servers **MUST NOT** initiate JSON-RPC
 * requests". basic/transports/streamable-http.mdx, Receiving Messages: input
 * requests are "not delivered as separate requests on this or any other
 * stream". This check reads the one stream that answers no single request:
 * the shared `subscriptions/listen` observation. A message with a string
 * `method` and an `id` is a request. A pass means none arrived while the
 * stream was watched.
 */
async function runNoRequestsOnListenStreamCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["modern-no-requests-on-listen-stream"];
  const startedAt = Date.now();
  let probe: SubscriptionProbe;
  try {
    probe = await subscriptionOnce(ctx, state);
  } catch (error) {
    // A listen request that never got an answer saw no message at all.
    ctx.config.signal?.throwIfAborted();
    if (!isUnreachable(error) && !isUnansweredRequest(error)) throw error;
    return couldNotRunResult(
      meta,
      `The ${LISTEN_METHOD} request got no answer, so no stream was opened to check: ${errorMessage(error)}`
    );
  }
  const observation = probe.observation;
  const messages = observation ? dispatchedMessages(observation) : [];
  const requests = messages.flatMap(
    (message) => serverRequest(message, LISTEN_METHOD) ?? []
  );
  // The status lets the runner name a 401 as a login gap.
  const details = {
    ...(observation
      ? { ...observationDetails(observation), httpStatus: observation.status }
      : {}),
    ...(probe.kind === "unavailable" ? probe.details : {}),
    serverRequests: requests,
  };

  // Requests read before a stream broke are still requests on the stream.
  if (requests.length > 0) {
    const count = requests.length;
    const methods = [...new Set(requests.map((request) => request.method))];
    return failedResult(
      meta,
      Date.now() - startedAt,
      `The server sent ${count} JSON-RPC request${count === 1 ? "" : "s"} (${methods.join(", ")}) on the ${LISTEN_METHOD} stream. A 2026-07-28 server may send only notifications and the closing result there; it asks the client for input inside an input_required result instead.`,
      details
    );
  }
  // The server may answer the listen request with an error as an SSE event
  // instead of as JSON. Either way it opened no subscription. The event
  // counts even when the stream broke after it.
  const streamError = observation
    ? listenErrorOnStream(observation.subscriptionId, messages)
    : undefined;
  const errorCode =
    (probe.kind === "unavailable" ? probe.details?.jsonRpcCode : undefined) ??
    streamError?.code;
  // A server that does not implement subscriptions/listen opens no stream,
  // so there is nothing to send a request on.
  if (errorCode === METHOD_NOT_FOUND) {
    return notApplicableResult(
      meta,
      `The server answered ${LISTEN_METHOD} with JSON-RPC ${METHOD_NOT_FOUND} (method not found), so it opened no subscription stream to check`,
      { ...details, jsonRpcCode: errorCode }
    );
  }
  if (probe.kind === "unavailable") {
    return skippedFromProbe(meta, probe.reason, probe.skipReason, details);
  }
  if (streamError) {
    return couldNotRunResult(
      meta,
      `The server answered ${LISTEN_METHOD} with a JSON-RPC error (code ${String(streamError.code)}) on the stream, so no subscription was opened to check`,
      { ...details, jsonRpcCode: streamError.code }
    );
  }
  // An event stream sent with an error status is not an open subscription.
  const { status } = probe.observation;
  if (status < 200 || status >= 300) {
    return couldNotRunResult(
      meta,
      `The server answered ${LISTEN_METHOD} with HTTP ${status}, so no subscription was opened to check`,
      details
    );
  }
  return passedResult(meta, Date.now() - startedAt, details);
}

/**
 * The stream's messages a client dispatches. Only the default `message` event
 * type is JSON-RPC, the same rule `dispatched` uses for answer streams.
 */
function dispatchedMessages(
  observation: ListenObservation
): Array<Record<string, unknown>> {
  return observation.frames.flatMap((frame) =>
    isDispatchedEvent(frame) &&
    frame.json !== null &&
    typeof frame.json === "object"
      ? [frame.json as Record<string, unknown>]
      : []
  );
}

/** The error the server answered the listen request with on its stream, if any. */
function listenErrorOnStream(
  subscriptionId: number,
  messages: Array<Record<string, unknown>>
): { code: unknown } | undefined {
  for (const message of messages) {
    const error = message.error;
    if (
      message.id === subscriptionId &&
      error !== null &&
      typeof error === "object"
    ) {
      return { code: (error as { code?: unknown }).code };
    }
  }
  return undefined;
}

export async function subscriptionCloseAdvice(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPReadinessOutcome | undefined> {
  let probe: SubscriptionProbe;
  try {
    probe = await subscriptionOnce(ctx, state);
  } catch {
    ctx.config.signal?.throwIfAborted();
    // Discovery or the listen request failed before a close could be observed.
    return undefined;
  }
  if (
    probe.kind !== "observed" ||
    probe.observation.status < 200 ||
    probe.observation.status >= 300
  ) {
    return undefined;
  }
  const id = "readiness-subscription-graceful-close";
  if (probe.observation.outcome === "completed") {
    return { id, title: READINESS_CATALOG[id].title, specStrength: "SHOULD" };
  }
  if (probe.observation.outcome !== "stream-ended") return undefined;
  return {
    id,
    title: READINESS_CATALOG[id].title,
    severity: "warning",
    specStrength: "SHOULD",
    message:
      "The subscription stream closed without a final result. Send the subscriptions/listen completion result before closing the stream.",
    details: observationDetails(probe.observation),
  };
}

/** The two checks that grade `resultType`, on every result the run got. */
const RESULT_TYPE_CHECK_IDS = new Set<ModernCheckId>([
  "modern-result-type-present",
  "modern-result-type-known",
]);

/**
 * A check that read nothing because the shared `server/discover` probe got no
 * result names that probe's check: it is where to look first. The status stays
 * in `details`, so a 401 is still recognized as a login to fix.
 */
function blamedOnDiscover(
  result: MCPCheckResult,
  state: ModernRunState
): MCPCheckResult {
  const discover = state.discover;
  if (
    result.status !== "skipped" ||
    result.skipReason !== "could-not-run" ||
    !discover ||
    jsonRpcResult(discover) !== undefined
  ) {
    return result;
  }
  return blockedResult(
    result,
    MODERN_CHECK_METADATA["modern-server-discover"],
    {
      ...result.details,
      httpStatus: discover.status,
      reason: result.error?.message,
    }
  );
}

/**
 * S147; the grading lives in `input-required-methods.ts`. A probe that got no
 * answer leaves its result unseen, so it is graded on what was seen before.
 */
async function runInputRequiredMethods(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  cacheableProbes: () => Promise<
    Array<{ method: string; result: RawHttpResult }>
  >,
  startedAt: number
): Promise<MCPCheckResult> {
  const meta =
    MODERN_CHECK_METADATA["modern-input-required-only-on-mrtr-methods"];
  try {
    const graded = runInputRequiredMethodsCheck(
      meta,
      await cacheableProbes(),
      startedAt
    );
    return blamedOnDiscover(graded, state);
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    const unreachable = isUnreachable(error);
    if (!unreachable && !isUnansweredRequest(error)) throw error;
    return unansweredInputRequiredResult(meta, state.cacheableSeen, startedAt, {
      unreachable: unreachable ? errorMessage(error) : undefined,
      checkTimeout: ctx.config.checkTimeout,
    });
  }
}

// These checks use discovery to decide whether there is anything to test.
const capabilityGatedChecks = new Set<ModernCheckId>([
  "tools-x-mcp-header-declarations-valid",
  "modern-param-header-base64-decoded",
  "modern-cache-scope-stable-across-pages",
  "modern-resource-not-found-invalid-params",
  "modern-subscription-ack-precedes-notifications",
  "modern-subscription-filter-and-tagging",
  "modern-no-requests-on-listen-stream",
  "modern-param-header-mismatch",
  "modern-param-header-missing-rejected",
  "modern-missing-name-header-status",
  "modern-missing-name-header-error-code",
  "modern-param-header-not-expected-when-absent",
  "modern-param-header-mismatch-rejected",
]);

/**
 * A check that calls the operator's progress tool. Every revision has
 * the progress rules; the 2025 ones get a probe that speaks their wire.
 * Ordering observes one call, without retrying it.
 */
async function runProgressCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  meta: CheckMeta,
  grade: ProgressGrader,
  observeCompletion = false
): Promise<MCPCheckResult> {
  if (ctx.config.era === "legacy") {
    return await runLegacyProgressCheck(ctx, meta, grade, observeCompletion);
  }
  const startedAt = Date.now();
  const tool = progressToolFor(ctx.config, meta.id);
  if (!tool) return noProgressProbeResult(meta);
  return await couldNotRunOnTimeout(meta, ctx.config, async () => {
    const discover = await discoverOnce(ctx, state);
    if (advertisedCapabilities(discover).tools === undefined) {
      return notApplicableResult(
        meta,
        "Server does not advertise the tools capability"
      );
    }
    return await grade(
      {
        tool,
        signal: ctx.config.signal,
        checkTimeout: ctx.config.checkTimeout,
        callTool: async (fixture, progressToken, callId, attempts) => {
          const options = {
            id: callId,
            method: "tools/call",
            params: {
              name: fixture.toolName,
              arguments: fixture.arguments ?? {},
            },
            name: fixture.toolName,
            progressToken,
            observeSse: true,
          };
          if (!observeCompletion) {
            return modernToolCall(ctx, state, options, attempts);
          }
          const schema = await toolInputSchema(ctx, state, options.name);
          return modernProbe(ctx, {
            ...options,
            paramHeaders: mcpParamHeaders(schema, options.params.arguments),
          });
        },
        badArgs: (toolName, args, httpStatus) =>
          badArgsResult(
            ctx,
            state,
            meta,
            toolName,
            args,
            "progressProbe",
            httpStatus
          ),
      },
      startedAt
    );
  });
}

async function runModernCheck(
  id: ModernCheckId,
  ctx: RawHttpCheckContext,
  state: ModernRunState,
  cacheableProbes: () => Promise<
    Array<{ method: string; result: RawHttpResult }>
  >,
  cacheableOperations: () => Promise<
    Awaited<ReturnType<typeof collectCacheableOperations>>
  >
): Promise<MCPCheckResult> {
  const startedAt = Date.now();
  if (
    capabilityGatedChecks.has(id) ||
    ((id === "progress-values-increase" ||
      id === "progress-only-while-in-progress" ||
      id === "progress-token-from-active-request") &&
      ctx.config.era === "modern" &&
      progressToolFor(ctx.config, id))
  ) {
    let discover: RawHttpResult;
    try {
      discover = await discoverOnce(ctx, state);
    } catch (error) {
      ctx.config.signal?.throwIfAborted();
      return couldNotRunResult(
        MODERN_CHECK_METADATA[id],
        `server/discover request failed: ${errorMessage(error)}`
      );
    }
    const result = jsonRpcResult(discover);
    if (discover.status < 200 || discover.status >= 300 || !result) {
      return couldNotRunResult(
        MODERN_CHECK_METADATA[id],
        discoveryErrorMessage(discover.status, jsonRpcError(discover)),
        { httpStatus: discover.status }
      );
    }
    const capabilities = result.capabilities;
    if (
      !capabilities ||
      typeof capabilities !== "object" ||
      Array.isArray(capabilities)
    ) {
      return couldNotRunResult(
        MODERN_CHECK_METADATA[id],
        "server/discover did not return a capabilities object",
        { httpStatus: discover.status }
      );
    }
  }
  switch (id) {
    case "modern-server-discover":
      return await runServerDiscoverCheck(ctx, state);
    case "modern-result-type-present": {
      const result = blamedOnDiscover(
        runResultTypeCheck(
          MODERN_CHECK_METADATA["modern-result-type-present"],
          await cacheableProbes(),
          startedAt
        ),
        state
      );
      if (result.status === "passed" || result.status === "failed") {
        await callToolFixturesDeclaringTasks(ctx, state);
      }
      return result;
    }
    case "modern-input-required-only-on-mrtr-methods":
      return await runInputRequiredMethods(
        ctx,
        state,
        cacheableProbes,
        startedAt
      );
    case "modern-no-server-requests-on-stream":
      return await runNoServerRequestsOnStream(
        MODERN_CHECK_METADATA[id],
        ctx.config,
        { discover: () => discoverOnce(ctx, state) },
        startedAt
      );
    case "modern-result-type-known": {
      const result = blamedOnDiscover(
        runResultTypeKnownCheck(
          MODERN_CHECK_METADATA["modern-result-type-known"],
          await cacheableProbes(),
          startedAt
        ),
        state
      );
      if (
        result.status !== "skipped" ||
        result.skipReason !== "could-not-run"
      ) {
        await callToolFixturesDeclaringTasks(ctx, state);
      }
      return result;
    }
    case "modern-cacheable-result-hints":
      return blamedOnDiscover(
        runCacheHintsCheck(await cacheableProbes(), startedAt),
        state
      );
    case "modern-cache-hint-coverage":
      return blamedOnDiscover(
        await runCacheHintCoverageCheck(cacheableOperations),
        state
      );
    case "modern-cache-hint-values-valid":
      return blamedOnDiscover(
        await runCacheHintValuesCheck(cacheableOperations),
        state
      );
    case "modern-cache-scope-stable-across-pages":
      return await runCacheScopePaginationCheck(ctx, state);
    case "modern-protocol-version-header-mismatch":
      return await runProtocolVersionHeaderMismatchCheck(ctx);
    case "modern-method-header-mismatch":
      return await runMethodHeaderMismatchCheck(ctx);
    case "modern-name-header-mismatch":
      return await runNameHeaderMismatchCheck(ctx, state);
    case "modern-param-header-mismatch": {
      // The capability gate above already graded an unusable discovery.
      const meta = MODERN_CHECK_METADATA[id];
      const discover = await discoverOnce(ctx, state);
      if (advertisedCapabilities(discover).tools === undefined) {
        return notApplicableResult(
          meta,
          "Server does not advertise the tools capability"
        );
      }
      // A tool call the check's timer ended shows no answer to judge.
      return await couldNotRunOnTimeout(meta, ctx.config, () =>
        runParamHeaderMismatchCheck(
          meta,
          startedAt,
          paramHeaderDeps(ctx, state)
        )
      );
    }
    case "modern-param-header-base64-decoded": {
      // The capability gate above already graded an unusable discovery.
      const meta = MODERN_CHECK_METADATA[id];
      const discover = await discoverOnce(ctx, state);
      if (advertisedCapabilities(discover).tools === undefined) {
        return notApplicableResult(
          meta,
          "Server does not advertise the tools capability"
        );
      }
      return await couldNotRunOnTimeout(meta, ctx.config, () =>
        runParamHeaderBase64Check(meta, startedAt, {
          ...paramHeaderDeps(ctx, state),
          // S120 runs S123 first, on the same tool call.
          mismatchCheck: MODERN_CHECK_METADATA["modern-param-header-mismatch"],
          badArgs: (fixture, status) =>
            badArgsResult(
              ctx,
              state,
              meta,
              fixture.toolName,
              fixture.arguments,
              "toolCallProbe",
              status
            ),
        })
      );
    }
    case "modern-param-header-missing-rejected": {
      // The capability gate above already graded an unusable discovery.
      const meta = MODERN_CHECK_METADATA[id];
      const discover = await discoverOnce(ctx, state);
      if (advertisedCapabilities(discover).tools === undefined) {
        return notApplicableResult(
          meta,
          "Server does not advertise the tools capability"
        );
      }
      // A tool call the check's timer ended saw no refusal and no result, so
      // it is no failure. The run's own abort still ends the run, and the
      // side-effecting call is not retried.
      return await couldNotRunOnTimeout(meta, ctx.config, () =>
        runParamHeaderMissingCheck(meta, startedAt, {
          fixtures: ctx.config.fixtures.toolCalls,
          inputSchema: (name) => toolInputSchema(ctx, state, name),
          listingComplete: () => toolsListingComplete(ctx, state),
          // An operator's custom header must not put back the one left out.
          send: (fixture, paramHeaders, omitted) =>
            modernProbe(withoutCustomHeader(ctx, omitted), {
              id: 8126,
              method: "tools/call",
              params: {
                name: fixture.toolName,
                arguments: fixture.arguments ?? {},
              },
              name: fixture.toolName,
              paramHeaders,
            }),
        })
      );
    }
    case "modern-missing-name-header-error-code": {
      // The capability gate above already graded an unusable discovery.
      const meta = MODERN_CHECK_METADATA[id];
      const discover = await discoverOnce(ctx, state);
      // A call the check's timer ended saw no answer, so it is no failure.
      // The run's own abort still ends the run, and the call is not retried.
      return await couldNotRunOnTimeout(meta, ctx.config, () =>
        runMissingNameHeaderErrorCodeCheck(meta, startedAt, {
          hasTools: advertisedCapabilities(discover).tools !== undefined,
          toolCall: ownOrShared(
            ctx.config.missingNameHeaderErrorCodeProbe,
            ctx.config.fixtures.toolCalls[0]
          ),
          inputSchema: (name) => toolInputSchema(ctx, state, name),
          listingComplete: () => toolsListingComplete(ctx, state),
          signal: ctx.config.signal,
          // An operator's custom header must not put back the one left out.
          send: (toolCall, paramHeaders) =>
            modernProbe(withoutCustomHeader(ctx, MISSING_NAME_HEADER), {
              id: 8128,
              method: "tools/call",
              params: {
                name: toolCall.toolName,
                arguments: toolCall.arguments ?? {},
              },
              name: toolCall.toolName,
              paramHeaders,
              omitHeaders: [MISSING_NAME_HEADER],
            }),
        })
      );
    }
    case "modern-param-header-not-expected-when-absent": {
      const meta = MODERN_CHECK_METADATA[id];
      const discover = await discoverOnce(ctx, state);
      if (advertisedCapabilities(discover).tools === undefined) {
        return notApplicableResult(
          meta,
          "Server does not advertise the tools capability"
        );
      }
      return await couldNotRunOnTimeout(meta, ctx.config, async () => {
        try {
          const walk = await walkToolsOnce(ctx, state);
          if (walk.failedPageStatus === 401) {
            return couldNotRunResult(meta, "tools/list returned HTTP 401.", {
              httpStatus: walk.failedPageStatus,
            });
          }
          const probe = ctx.config.absentParamHeaderProbe;
          return await runParamHeaderNotExpectedWhenAbsentCheck(
            meta,
            startedAt,
            {
              fixtures:
                probe === undefined
                  ? ctx.config.fixtures.toolCalls
                  : probe
                    ? [probe]
                    : [],
              listing: {
                tools: walk.tools,
                complete:
                  walk.termination === "complete" && !walk.malformedPage,
              },
              send: (id, fixture, paramHeaders, omitted) =>
                modernProbe(omitted.reduce(withoutCustomHeader, ctx), {
                  id,
                  method: "tools/call",
                  params: {
                    name: fixture.toolName,
                    arguments: fixture.arguments ?? {},
                  },
                  name: fixture.toolName,
                  paramHeaders,
                }),
            }
          );
        } catch (error) {
          ctx.config.signal?.throwIfAborted();
          if (!isUnreachable(error)) throw error;
          return couldNotRunResult(
            meta,
            `The server could not be reached: ${errorMessage(error)}`
          );
        }
      });
    }
    case "modern-param-header-mismatch-rejected": {
      // The capability gate above already graded an unusable discovery.
      const meta = MODERN_CHECK_METADATA[id];
      const discover = await discoverOnce(ctx, state);
      if (advertisedCapabilities(discover).tools === undefined) {
        return notApplicableResult(
          meta,
          "Server does not advertise the tools capability"
        );
      }
      const own = ctx.config.paramHeaderMismatchRejectedProbe;
      // A call the check's timer ended saw no refusal and no result, so it is
      // no failure. The side-effecting call is sent once and never retried.
      return await couldNotRunOnTimeout(meta, ctx.config, () =>
        runParamHeaderMismatchRejectedCheck(meta, startedAt, {
          // `null`: no tool for this check, so none of the shared ones either.
          fixtures:
            own === null ? [] : own ? [own] : ctx.config.fixtures.toolCalls,
          inputSchema: (name) => toolInputSchema(ctx, state, name),
          listingComplete: () => toolsListingComplete(ctx, state),
          badArgs: (tool, args) =>
            badArgsResult(ctx, state, meta, tool, args, "toolCallProbe"),
          // Probe headers are set after the operator's custom headers, so the
          // changed value is the one sent even when a custom header has the
          // same name.
          send: (fixture, paramHeaders) =>
            modernProbe(ctx, {
              id: MISMATCH_PROBE_REQUEST_ID,
              method: "tools/call",
              params: {
                name: fixture.toolName,
                arguments: fixture.arguments ?? {},
              },
              name: fixture.toolName,
              paramHeaders,
            }),
        })
      );
    }
    case "modern-missing-method-header-rejected":
      return await runMissingMethodHeaderCheck(ctx);
    case "modern-missing-name-header-status":
      return await runMissingNameHeaderStatus(ctx, state, startedAt);
    case "modern-missing-version-header-rejected":
      // A probe with no answer saw no refusal and no result: no failure.
      return await couldNotRunOnTimeout(
        MODERN_CHECK_METADATA[id],
        ctx.config,
        () => runMissingVersionHeaderCheck(ctx, state)
      );
    case "modern-missing-envelope-status-400":
      return await runMissingEnvelopeStatusCheck(
        MODERN_CHECK_METADATA[id],
        ctx
      );
    case "modern-missing-client-capabilities-rejected":
      return await runMissingClientCapabilitiesCheck(
        MODERN_CHECK_METADATA[id],
        ctx
      );
    case "modern-missing-meta-rejected":
      return await runMissingMetaCheck(MODERN_CHECK_METADATA[id], ctx);
    case "modern-missing-protocol-version-rejected":
      return await runMissingProtocolVersionCheck(
        MODERN_CHECK_METADATA[id],
        ctx
      );
    case "modern-header-names-case-insensitive":
      return await runHeaderCaseInsensitivityCheck(ctx);
    case "modern-unsupported-version-error":
      return await runUnsupportedVersionCheck(ctx);
    case "modern-undeclared-capability-error":
      return await runUndeclaredCapabilityCheck(ctx, state);
    case "modern-input-requests-known-kinds":
      return await runInputRequestKinds(ctx, state, startedAt);
    case "modern-server-requests-use-mrtr":
      return await runServerRequestsUseMrtr(ctx, state, startedAt);
    case "modern-input-request-keys-unique":
      return await runInputRequestKeysUnique(ctx, state, startedAt);
    case "modern-removed-methods-not-found":
      return await runRemovedMethodsCheck(ctx);
    case "modern-resource-not-found-invalid-params":
      return await runResourceNotFoundCheck(ctx, state);
    case "modern-resource-read-no-empty-contents":
      return await runResourceEmptyContentsCheck(ctx, state);
    case "modern-tool-output-schema-conformant":
      // The one check here that also runs on the 2025 revisions, with a probe
      // that speaks their wire.
      return ctx.config.era === "legacy"
        ? await runLegacyToolOutputSchemaCheck(
            ctx,
            MODERN_CHECK_METADATA["modern-tool-output-schema-conformant"]
          )
        : await runToolOutputSchemaCheck(ctx, state);
    case "progress-values-increase": {
      const meta = MODERN_CHECK_METADATA[id];
      return await runProgressCheck(ctx, state, meta, (probe, at) =>
        gradeProgressValues(meta, at, probe)
      );
    }
    case "progress-token-from-active-request": {
      // Progress on the listen stream, which carries no token, counts too.
      const meta = MODERN_CHECK_METADATA[id];
      return await runProgressCheck(ctx, state, meta, async (probe, at) => {
        let listen: SubscriptionProbe | undefined;
        try {
          if (ctx.config.era === "modern") {
            listen = await subscriptionOnce(ctx, state);
          }
        } catch (error) {
          ctx.config.signal?.throwIfAborted();
          if (!isUnreachable(error)) throw error;
          return couldNotRunResult(
            meta,
            `${LISTEN_METHOD} did not reach the server (${errorMessage(error)}), so which progress tokens the server uses is unknown.`
          );
        }
        const messages =
          listen?.kind === "observed"
            ? listen.observation.messages
            : (listen?.observation?.messages ?? []);
        return await gradeProgressToken(meta, at, probe, messages);
      });
    }
    case "progress-only-while-in-progress": {
      const meta = MODERN_CHECK_METADATA[id];
      return await runProgressCheck(
        ctx,
        state,
        meta,
        (probe, at) =>
          gradeProgressOrdering(meta, at, probe, ctx.config.protocolVersion),
        true
      );
    }
    case "modern-logs-require-log-level":
      return await runLogLevelCheck(ctx, state);
    case "modern-stream-notifications-relate-to-request":
      return await runStreamNotifications(ctx, state);
    case "modern-subscription-ack-precedes-notifications":
      return await runSubscriptionAckOrderingCheck(ctx, state);
    case "modern-subscription-filter-and-tagging":
      return await runSubscriptionFilterAndTaggingCheck(ctx, state);
    case "modern-no-requests-on-listen-stream":
      return await runNoRequestsOnListenStreamCheck(ctx, state);
    case "tools-x-mcp-header-declarations-valid":
      return await runXMcpHeaderDeclarationsCheck(ctx, state);
  }
}

/**
 * SEP-2243: `x-mcp-header` declarations are part of a tool DEFINITION's
 * validity, not of any one call — a client "MUST treat the tool definition as
 * invalid" (and exclude it from `tools/list`) when a declaration breaks any
 * constraint. So a server that publishes one has effectively hidden that tool
 * from every conforming client, and no `tools/call` will ever surface it.
 *
 * Raw, and unavoidably so: the official client applies that same exclusion
 * before app code sees the listing, so a check reading `manager.listTools()`
 * would be handed only the survivors and would pass against precisely the
 * servers it exists to catch. The wire is the only place the offenders exist.
 *
 * Read-only by construction: one `tools/list`, no tool is ever called, so this
 * is safe against a server with side-effecting tools. Pagination is walked to
 * the end — an offender on page 3 is just as invisible as one on page 1.
 */
async function runXMcpHeaderDeclarationsCheck(
  ctx: RawHttpCheckContext,
  state: ModernRunState
): Promise<MCPCheckResult> {
  const meta = MODERN_CHECK_METADATA["tools-x-mcp-header-declarations-valid"];
  const startedAt = Date.now();

  const discover = await discoverOnce(ctx, state);
  if (advertisedCapabilities(discover).tools === undefined) {
    return notApplicableResult(
      meta,
      "Server does not advertise the tools capability"
    );
  }

  // Shared with the other full-listing checks: one bounded, cycle-safe walk,
  // so a cursor bug cannot exist in one and not the other.
  const walk = await walkToolsList({
    startId: 7300,
    request: ({ id, cursor }) =>
      modernProbe(ctx, {
        id,
        method: "tools/list",
        ...(cursor !== undefined ? { params: { cursor } } : {}),
      }),
  });

  if (walk.malformedPage && walk.tools.length === 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      "tools/list did not return a tools array",
      { pagesRead: walk.pagesRead }
    );
  }

  const violations: Array<{ tool: string; reason: string }> = [];
  let declaringTools = 0;
  for (const entry of walk.tools) {
    if (entry.inputSchema === undefined) continue;
    const scan = scanXMcpHeaderDeclarations(entry.inputSchema);
    // The shared scanner still admits `number` so the client mirrors what the
    // bundled upstream client lists. The spec does not: "Parameters with type
    // `number` are not permitted", and upstream rejects it from 2.4.0.
    const numberTyped = scan.valid
      ? scan.declarations.find((declaration) => declaration.type === "number")
      : undefined;
    if (!scan.valid || numberTyped !== undefined) {
      violations.push({
        tool: typeof entry.name === "string" ? entry.name : "<unnamed>",
        reason: !scan.valid
          ? scan.reason
          : `${numberTyped!.path.join(".")}: x-mcp-header is only permitted on primitive-typed properties (string, integer, boolean); got number`,
      });
    } else if (scan.declarations.length > 0) {
      declaringTools += 1;
    }
  }
  const toolCount = walk.tools.length;
  const pagesRead = walk.pagesRead;
  // `complete` is the ONLY termination that licenses a pass — the others mean
  // tools were left unread, and certifying a MUST over a partial listing would
  // be a claim the evidence does not support. A malformed page or cursor also
  // terminates as non-`complete` inside the walk, so this needs no adjustment.
  const termination: ToolsListWalkTermination = walk.termination;

  // Violations found on the pages we DID read are real regardless of how the
  // walk ended — report them first, and say the coverage was partial.
  if (violations.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      // The consequence is severe enough to name in the message: a conforming
      // client does not merely skip the header, it drops the whole tool.
      `${violations.length} tool(s) carry invalid x-mcp-header declarations; a conforming client MUST treat those tool definitions as invalid and exclude them from tools/list: ${violations
        .map((entry) => `${entry.tool} (${entry.reason})`)
        .join(", ")}${
        termination === "complete"
          ? ""
          : ` (note: the tools/list walk ended early — ${terminationReason(termination)} — so further tools were not scanned)`
      }`,
      // On failure the count includes the invalid tools, so it is larger than
      // the tool list a conforming client keeps. The distinct key gets its own
      // UI label so the two numbers do not look like they disagree.
      {
        violations,
        toolCountIncludingInvalid: toolCount,
        termination,
        pagesRead,
      }
    );
  }

  if (termination !== "complete") {
    // No violations among the tools we could read, but we did not read them
    // all. "Passed" would certify coverage the run never achieved, and an
    // offender on an unreachable page would be silently blessed. A skip is the
    // honest verdict: the MUST was not established either way.
    return couldNotRunResult(
      meta,
      `Could not enumerate every tool: ${terminationReason(termination)}. The declarations on ${toolCount} scanned tool(s) are valid, but the rest were unreachable.`,
      { toolCount, declaringTools, termination, pagesRead }
    );
  }

  // `x-mcp-header` is optional, so a listing with no declaration has nothing
  // to grade: a pass would certify nothing (catalog 8.S2).
  if (declaringTools === 0) {
    return notApplicableResult(
      meta,
      `No tool declares x-mcp-header (${toolCount} tool(s) listed), so there is no declaration to check`,
      { toolCount, declaringTools }
    );
  }

  return passedResult(meta, Date.now() - startedAt, {
    toolCount,
    declaringTools,
  });
}

function terminationReason(termination: ToolsListWalkTermination): string {
  return termination === "repeated-cursor"
    ? "tools/list reissued a cursor it had already handed out instead of advancing"
    : `the ${MAX_TOOLS_LIST_PAGES}-page walk limit was reached (or a page came back malformed)`;
}

/**
 * Run the selected modern checks. Ordering follows {@link MCP_CHECK_IDS} so a
 * report reads the same way every time; `server/discover` and the cacheable
 * probes are each performed at most once and shared.
 */
export async function runModernChecks(
  ctx: RawHttpCheckContext,
  selectedCheckIds: Set<MCPCheckId>,
  state: ModernRunState = { toolsRelisted: 0 }
): Promise<MCPCheckResult[]> {
  ctx.config.signal?.throwIfAborted();
  const requested = [...selectedCheckIds].filter(isModernCheckId);
  if (requested.length === 0) {
    return [];
  }

  const results: MCPCheckResult[] = [];
  const applicable: ModernCheckId[] = [];
  for (const id of requested) {
    if (CHECK_ERAS[id].includes(ctx.config.era)) {
      applicable.push(id);
    } else {
      // Era gate through CHECK_ERAS, exactly like the other raw runners: on a
      // legacy run every modern check is a deterministic skip and no HTTP is
      // attempted, which is what keeps a legacy report byte-identical.
      results.push(
        notApplicableResult(
          MODERN_CHECK_METADATA[id],
          eraSkipMessage(ctx.config.era, ctx.config.protocolVersion)
        )
      );
    }
  }

  if (applicable.length === 0) {
    return results;
  }

  // One collection per run, failed or not: a check after a failed one grades
  // the same results, not a second probe that may answer differently.
  let cacheable:
    Promise<Array<{ method: string; result: RawHttpResult }>> | undefined;
  const cacheableProbes = () =>
    (cacheable ??= collectCacheableResults(ctx, state));
  let cacheableOps:
    Awaited<ReturnType<typeof collectCacheableOperations>> | undefined;
  const cacheableOperations = async () => {
    cacheableOps ??= await collectCacheableOperations(ctx, state);
    return cacheableOps;
  };

  for (const id of applicable) {
    ctx.config.signal?.throwIfAborted();
    const startedAt = Date.now();
    try {
      results.push(
        await runModernCheck(
          id,
          ctx,
          state,
          cacheableProbes,
          cacheableOperations
        )
      );
    } catch (error) {
      ctx.config.signal?.throwIfAborted();
      if (
        error instanceof DiscoveryResultError &&
        !RESULT_TYPE_CHECK_IDS.has(id)
      ) {
        results.push(
          couldNotRunResult(MODERN_CHECK_METADATA[id], error.message)
        );
        continue;
      }
      // A request the run's timer ended, or one that never reached the
      // server, leaves its resultType unseen; it does not show a wrong one.
      // A wrong value in the results got before it still fails.
      const unreachable = isUnreachable(error);
      if (
        RESULT_TYPE_CHECK_IDS.has(id) &&
        (unreachable || isUnansweredRequest(error))
      ) {
        const meta = MODERN_CHECK_METADATA[id];
        const timeout = ctx.config.checkTimeout;
        results.push(
          seenResultTypeFailure(id, meta, state.cacheableSeen, startedAt) ??
            (unreachable
              ? couldNotRunResult(
                  meta,
                  `The server could not be reached, so no result was seen: ${errorMessage(error)}`
                )
              : couldNotRunResult(
                  meta,
                  checkTimedOutMessage(timeout),
                  checkTimedOutDetails(timeout)
                ))
        );
        continue;
      }
      results.push(
        failedResult(
          MODERN_CHECK_METADATA[id],
          Date.now() - startedAt,
          errorMessage(error),
          undefined,
          error
        )
      );
    }
  }

  return results;
}

export const MODERN_CHECK_IDS = Object.keys(
  MODERN_CHECK_METADATA
) as ModernCheckId[];

export { MODERN_CHECK_METADATA };
