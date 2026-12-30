/**
 * Did OUR infrastructure fail this trial — and if so, how?
 *
 * A classified trial is recorded `status: "failed"` + `infraError` (see
 * `@/shared/eval-infra-error`), which every reader leaves out of the verdict
 * and the backend refunds. The rules, all fail-closed (unclassified keeps
 * counting, the safe direction):
 *
 *  1. Only producer-typed evidence (`utils/infra-failure-evidence.ts`); prose
 *     is never read, and a status the customer's MCP server or a tool returned
 *     never reaches a producer.
 *  2. A model-layer failure counts only from an endpoint WE or a first-party
 *     hosted provider control. A customer-controlled endpoint (`custom:`,
 *     Ollama, a base-URL deployment) can answer 503 at will.
 *  3. Our backend's codes are an allowlist, read before any status: `/stream`
 *     answers what it could not categorize with `unknown_error` + 500, and its
 *     own response status never stands in for the provider's.
 *  4. The harness model proxy answers its own terminal refusals (lease budget
 *     and call caps, spend, its own failures) with
 *     {@link HARNESS_PROXY_REFUSAL_STATUS}; a lease budget is a turn budget, so
 *     it counts like a turn timeout. Its transient in-flight cap keeps a 429,
 *     which is our own throttle and may classify as `rate_limited`. A refusal
 *     REASON a producer read off the proxy (or the lease start) classifies by
 *     the shared vocabulary (`@/shared/harness-proxy-refusal-reasons`): an
 *     organization's key or policy refusing is `configuration` or `auth`, kept
 *     apart from a provider outage. The two codes it shares with the key
 *     policy read exactly as the policy's own rows.
 *
 * A turn timeout never reaches this: the runner records it as measured first.
 */
import type {
  EvalInfraError,
  EvalInfraErrorClass,
  EvalInfraErrorLayer,
} from "@/shared/eval-infra-error";
import {
  HARNESS_PROXY_REFUSAL_REASONS,
  HARNESS_PROXY_REFUSAL_STATUS,
  isHarnessProxyRefusalReason,
  type HarnessProxyRefusalReason,
} from "@/shared/harness-proxy-refusal-reasons";
import { accountLimitCode } from "@/shared/swarm-attempt-error";
import type {
  InfraFailureEvidence,
  ModelEndpointOwnership,
} from "../../utils/infra-failure-evidence.js";
import { classifyRetry } from "../../utils/run-supervisor/retry.js";

type Row = {
  class: EvalInfraErrorClass;
  layer: EvalInfraErrorLayer;
  retryable: boolean;
};

const MODEL = "model" as const;

/**
 * An account or admission limit, matched exactly against the list in
 * `shared/swarm-attempt-error.ts` — minus `guest_input_too_large`, which the
 * server under test's own oversized output can trip.
 */
function isAccountLimitCode(code: string): boolean {
  return (
    code !== "guest_input_too_large" &&
    accountLimitCode(undefined, code) === code
  );
}

/** Backend codes whose meaning does not depend on a status. */
const BACKEND_CODE_TABLE: Readonly<Record<string, Row>> = {
  // The gateway's upstream throttle; also on the account-limit list, so first.
  mcpjam_rate_limit: { class: "rate_limited", layer: MODEL, retryable: true },
  provider_rate_limit: { class: "rate_limited", layer: MODEL, retryable: true },
  mcpjam_api_error: { class: "auth", layer: MODEL, retryable: false },
  mcpjam_config_error: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  provider_not_allowlisted: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  invalid_model: { class: "configuration", layer: MODEL, retryable: false },
  model_retired: { class: "configuration", layer: MODEL, retryable: false },
  // The organization AI-key policy ("Use your keys for all AI features",
  // `shared/ai-execution-refusal.ts`). Explicit rows, so a configuration
  // refusal is never read by status: a 403 `org_keys_required` is not a
  // credential wall and a 422 is not a request this iteration broke. Permanent
  // until the organization's configuration changes, so never retried — and
  // never `account_limit`: no purchase lifts any of them.
  // `org_keys_required` is the policy itself saying no: the platform's layer,
  // as the harness proxy's row for the same code reads it.
  org_keys_required: {
    class: "configuration",
    layer: "platform",
    retryable: false,
  },
  org_model_unconfigured: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  org_runtime_unsupported: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  ai_scope_unresolved: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  provider_auth_failed: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  // The org connection the selection names is gone or has no key
  // (`/stream/org`).
  credential_missing: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  // The organization has no such provider turned on (`/stream/org`).
  provider_not_configured: {
    class: "configuration",
    layer: MODEL,
    retryable: false,
  },
  // The policy's two transient refusals: the org's provider is throttling or
  // failing, or the backend could not read the policy and failed closed
  // before any model ran (our platform).
  provider_unavailable: {
    class: "provider_unavailable",
    layer: MODEL,
    retryable: true,
  },
  ai_key_policy_unavailable: {
    class: "provider_unavailable",
    layer: "platform",
    retryable: true,
  },
};

/**
 * An upstream status read as a provider failure, or `undefined`.
 *
 * A 402 is the account paying for the call refusing it (OpenRouter's "would
 * exceed your available credits given your current in-flight requests"): on
 * our platform endpoint that account is MCPJam's, so it is our provider
 * failing, retried once in-flight holds settle; on a customer's key it is
 * their own account limit. The server under test never saw the call.
 */
function upstreamStatusRow(
  status: number | undefined,
  endpoint?: ModelEndpointOwnership,
): Row | undefined {
  if (status === 429)
    return { class: "rate_limited", layer: MODEL, retryable: true };
  if (status === 402) {
    if (endpoint === "platform") {
      return { class: "provider_unavailable", layer: MODEL, retryable: true };
    }
    if (endpoint === "byok_hosted") {
      return { class: "account_limit", layer: MODEL, retryable: false };
    }
    return undefined;
  }
  if (status !== undefined && status >= 500) {
    return { class: "provider_unavailable", layer: MODEL, retryable: true };
  }
  return undefined;
}

function classifyBackendModel(
  code: string | undefined,
  status: number | undefined,
  endpoint?: ModelEndpointOwnership,
): Row | undefined {
  if (!code) return undefined;
  const row = BACKEND_CODE_TABLE[code];
  if (row) return row;
  if (isAccountLimitCode(code)) {
    return { class: "account_limit", layer: "platform", retryable: false };
  }
  switch (code) {
    // Minted from message text when the error had no status; a provider error
    // is ours only when the provider itself answered 429/5xx.
    case "provider_overloaded":
    case "streaming_error":
    case "provider_error":
      return upstreamStatusRow(status, endpoint);
    // Thrown only for a failure the backend already judged provider-side
    // (network, 5xx, 401/403/404/408/429) under a no-fallback selection.
    case "fallback_prohibited":
      if (status === 401 || status === 403) {
        return { class: "auth", layer: MODEL, retryable: false };
      }
      if (status === 404) {
        return { class: "configuration", layer: MODEL, retryable: false };
      }
      return (
        upstreamStatusRow(status, endpoint) ?? {
          class: "provider_unavailable",
          layer: MODEL,
          retryable: true,
        }
      );
    default:
      // `unknown_error`, `invalid_request`, and anything unknown.
      return undefined;
  }
}

/** Agent-runtime codes, minted by the bridges from the runtime's own types. */
const HARNESS_CODE_TABLE: Readonly<Record<string, Row>> = {
  claude_code_rate_limit: {
    class: "rate_limited",
    layer: MODEL,
    retryable: true,
  },
  claude_code_server_error: {
    class: "provider_unavailable",
    layer: MODEL,
    retryable: true,
  },
  claude_code_overloaded: {
    class: "provider_unavailable",
    layer: MODEL,
    retryable: true,
  },
  claude_code_authentication_failed: {
    class: "auth",
    layer: MODEL,
    retryable: false,
  },
  claude_code_billing_error: {
    class: "account_limit",
    layer: MODEL,
    retryable: false,
  },
  codex_serverOverloaded: {
    class: "provider_unavailable",
    layer: MODEL,
    retryable: true,
  },
  codex_internalServerError: {
    class: "provider_unavailable",
    layer: MODEL,
    retryable: true,
  },
  codex_unauthorized: { class: "auth", layer: MODEL, retryable: false },
  codex_usageLimitExceeded: {
    class: "account_limit",
    layer: MODEL,
    retryable: false,
  },
};

/** Codex connection-level variants: decided by their upstream status. */
const CODEX_CONNECTION_CODES = new Set([
  "codex_httpConnectionFailed",
  "codex_responseStreamConnectionFailed",
  "codex_responseStreamDisconnected",
  "codex_responseTooManyFailedAttempts",
]);

/**
 * The key policy's row for a code the harness proxy shares with it, without
 * `retryable`: the proxy's own `x-should-retry` decides that on its surface.
 */
function policyRow(
  code: "org_keys_required" | "ai_key_policy_unavailable",
): Omit<Row, "retryable"> {
  const { class: rowClass, layer } = BACKEND_CODE_TABLE[code]!;
  return { class: rowClass, layer };
}

/**
 * Each refusal of the harness model proxy as the classifier reads it. The
 * organization's own key failing is the model credential's layer, its policy
 * the platform's; `null` — spend, lease caps, a transport limit — is not an
 * infrastructure failure, so the trial keeps counting. Exhaustive over the
 * shared vocabulary: a reason the backend adds is classified here first.
 */
const PROXY_REFUSAL_ROWS: Record<
  HarnessProxyRefusalReason,
  Omit<Row, "retryable"> | null
> = {
  spend_budget_reached: null,
  spending_limit_reached: null,
  wallet_locked: null,
  spend_admission: null,
  pricing_unavailable: null,
  gateway_not_configured: null,
  lease_budget_exhausted: null,
  lease_max_calls: null,
  lease_daily_harness_spend: null,
  lease_daily_harness_calls: null,
  no_billable_usage: null,
  proxy_error: null,
  // The codes the proxy shares with the key policy read as the policy's rows.
  // Only `retryable` differs: the proxy never re-sends a call, so on its
  // surface a policy that could not be read is not retryable.
  org_keys_required: policyRow("org_keys_required"),
  ai_key_policy_unavailable: policyRow("ai_key_policy_unavailable"),
  byok_credential_rejected: { class: "auth", layer: MODEL },
  byok_credential_unavailable: { class: "configuration", layer: MODEL },
  byok_connection_changed: { class: "configuration", layer: MODEL },
  transport_request_too_large: null,
  transport_response_too_large: null,
  upstream_timeout: { class: "provider_unavailable", layer: MODEL },
  upstream_interrupted: { class: "provider_unavailable", layer: MODEL },
  upstream_unreachable: { class: "provider_unavailable", layer: MODEL },
  upstream_redirect: { class: "configuration", layer: MODEL },
};

function classifyProxyRefusal(code: string | undefined): Row | undefined {
  if (!isHarnessProxyRefusalReason(code)) return undefined;
  const row = PROXY_REFUSAL_ROWS[code];
  if (!row) return undefined;
  // The proxy's own `x-should-retry` for the reason: a timed-out or
  // interrupted call may have run on the provider, so it is never re-sent.
  return { ...row, retryable: HARNESS_PROXY_REFUSAL_REASONS[code].retry };
}

function classifyHarnessRuntime(
  code: string | undefined,
  status: number | undefined,
): Row | undefined {
  // The model proxy's own refusal: classified only by its stamped reason.
  if (status === HARNESS_PROXY_REFUSAL_STATUS)
    return classifyProxyRefusal(code);
  if (!code) return undefined;
  const row = HARNESS_CODE_TABLE[code];
  if (row) return row;
  if (!CODEX_CONNECTION_CODES.has(code)) return undefined;
  // No status: the connection itself failed on our provider path.
  if (status === undefined) {
    return { class: "provider_unavailable", layer: MODEL, retryable: true };
  }
  if (status === 401 || status === 403) {
    return { class: "auth", layer: MODEL, retryable: false };
  }
  return upstreamStatusRow(status);
}

function classifyProviderCall(
  status: number | undefined,
  endpoint?: ModelEndpointOwnership,
): Row | undefined {
  if (status === 401 || status === 403) {
    return { class: "auth", layer: MODEL, retryable: false };
  }
  if (status === undefined) return undefined;
  if (status === 402) return upstreamStatusRow(status, endpoint);
  switch (classifyRetry({ statusCode: status }).class) {
    case "rate_limited":
      return { class: "rate_limited", layer: MODEL, retryable: true };
    case "transient":
      return { class: "provider_unavailable", layer: MODEL, retryable: true };
    default:
      return undefined;
  }
}

const CAPACITY_CODES = new Set(["at_capacity", "sandbox_at_capacity"]);
/** The box itself cannot be used by this trial. */
const SANDBOX_UNAVAILABLE_CODES = new Set([
  "sandbox_not_found",
  "sandbox_expiring",
  "sandbox_asleep",
]);

/**
 * A web client turn that stopped on the vendor's page, by its failure kind: a
 * broken step is the run's failure, never the server's. Two kinds stay
 * unclassified on purpose, since the server under test can cause them: the
 * vendor's app failing to reach the connector (the server is down), and a
 * reply that never finished (a tool call that hangs).
 */
const WEB_CLIENT_ROWS: Record<string, Row> = {
  needs_sign_in: { class: "auth", layer: "platform", retryable: false },
  plan_limit: { class: "account_limit", layer: "platform", retryable: false },
  turn_running: { class: "capacity", layer: "platform", retryable: true },
  // No lease on the run's connectors: the same capacity stop as a busy one.
  grant_refused: { class: "capacity", layer: "platform", retryable: true },
  page_changed: {
    class: "provider_unavailable",
    layer: "platform",
    retryable: false,
  },
  send_ambiguous: {
    class: "provider_unavailable",
    layer: "platform",
    retryable: false,
  },
  driver: { class: "sandbox", layer: "sandbox", retryable: true },
  connector_not_found: {
    class: "configuration",
    layer: "platform",
    retryable: false,
  },
  browser_not_installed: {
    class: "configuration",
    layer: "sandbox",
    retryable: false,
  },
  not_enabled: { class: "configuration", layer: "platform", retryable: false },
};

/**
 * A typed setup failure counts only on a known code or a status that says our
 * side failed (408, 429, 5xx). A 400/403/404/422 from the control plane or the
 * broker is a refusal of this request, not an outage: unclassified.
 */
function classifySetup(
  layer: "sandbox" | "platform",
  code: string | undefined,
  status: number | undefined,
): Row | undefined {
  // A lease start refuses an org selection with the proxy's own vocabulary
  // (the org requires its own keys, its key could not be opened or was
  // replaced) — or names a provider that cannot serve the harness.
  const refusal = classifyProxyRefusal(code);
  if (refusal) return refusal;
  if (code === "provider_mismatch") {
    return { class: "configuration", layer: "platform", retryable: false };
  }
  if (code && CAPACITY_CODES.has(code)) {
    return { class: "capacity", layer, retryable: true };
  }
  if (code && SANDBOX_UNAVAILABLE_CODES.has(code)) {
    return { class: "sandbox", layer: "sandbox", retryable: false };
  }
  if (code && isAccountLimitCode(code)) {
    return { class: "account_limit", layer: "platform", retryable: false };
  }
  if (
    status === 408 ||
    status === 429 ||
    (status !== undefined && status >= 500)
  ) {
    return { class: "sandbox", layer, retryable: true };
  }
  return undefined;
}

/**
 * Classify a failed turn's structured evidence, or `undefined` when it is not
 * (provably) an infrastructure failure.
 */
export function classifyEvalInfraError(
  evidence: InfraFailureEvidence | undefined,
): EvalInfraError | undefined {
  if (!evidence) return undefined;
  const { code, httpStatus, endpoint } = evidence;
  const ourEndpoint = endpoint === "platform" || endpoint === "byok_hosted";
  let row: Row | undefined;
  switch (evidence.source) {
    case "backend_model":
      row = ourEndpoint
        ? classifyBackendModel(code, httpStatus, endpoint)
        : undefined;
      break;
    case "harness_runtime":
      row = ourEndpoint ? classifyHarnessRuntime(code, httpStatus) : undefined;
      break;
    case "provider_call":
      row = ourEndpoint ? classifyProviderCall(httpStatus, endpoint) : undefined;
      break;
    case "sandbox_setup":
      row = classifySetup("sandbox", code, httpStatus);
      break;
    case "platform_setup":
      row = classifySetup("platform", code, httpStatus);
      break;
    case "web_client":
      row = code ? WEB_CLIENT_ROWS[code] : undefined;
      break;
    default:
      return undefined;
  }
  if (!row) return undefined;
  return {
    class: row.class,
    layer: row.layer,
    retryable: row.retryable,
    ...(code ? { code } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
  };
}
