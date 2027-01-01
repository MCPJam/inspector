/**
 * One `server_connect_outcome` event per finished connect attempt.
 *
 * `connecting_server` records a click on Connect; nothing recorded how the
 * attempt ended, so connect failures could only be counted by watching replays.
 * Every connect, reconnect and OAuth completion ends in a `CONNECT_SUCCESS` or
 * `CONNECT_FAILURE` dispatch, so wrapping `dispatch` once covers them all
 * without touching the call sites. The reducer is the wrong place: it must stay
 * pure, and StrictMode runs it twice.
 *
 * Cheap on purpose: one `track` (synchronous, batched by posthog-js) at the END
 * of an attempt, and a map entry per server in between. Flat properties only —
 * never a server name, URL or error text.
 */
import type { Dispatch } from "react";
import type { AppAction } from "@/state/app-types";
import {
  describeError,
  isNormalizedError,
  type MCPServerConfig,
} from "@mcpjam/sdk/browser";
import { connectionOrigin, hasMcpTransportResponse } from "./connection-origin";
import { getAnalyticsOrganizationGroup, track } from "@/lib/analytics";
import { HOSTED_MODE } from "@/lib/config";
import { OAUTH_AUTHORIZATION_CANCELLED_MESSAGE } from "@/lib/hosted-oauth-resume";
import {
  CONNECT_ERROR_SLUGS,
  CONNECT_ERROR_TYPES,
  CONNECT_FAILURE_STEPS,
  CONNECT_OUTCOMES,
  SIGN_IN_REASONS,
  addConnectDiagnostics,
  connectErrorType,
  httpStatus,
  resolveConnectStep,
  type ConnectErrorType,
  type ConnectFailureStep,
  type ConnectFailureError,
} from "@/shared/connect-failure";

export type ConnectOutcome = (typeof CONNECT_OUTCOMES)[number];
type ConnectFlow = "connect" | "reconnect" | "background";

// Scoped to one queue job. Its retries each dispatch a new reducer action.
export type QueuedReconnectTiming = {
  startedAt?: number;
  cancelAttempt?: () => void;
};

type PendingAttempt = {
  flow: Exclude<ConnectFlow, "background">;
  startedAt: number;
  transport: "http" | "stdio";
  // The member organization when the attempt began; the user can switch
  // organizations before it ends.
  organizationId: string | null;
};

// A server can echo our setup copy. Only the local resolver can establish
// that no validation ran because the project/server mapping was absent.
export class ServerMappingMissingError extends Error {}
const missingMapping = new WeakSet<ConnectFailureError>();

const TIMEOUT_SLUGS = new Set([
  "transport/etimedout",
  "jsonrpc/request_timeout",
]);
// The client's own connect deadline (`state/mcp-api.ts`,
// `lib/apis/web/servers-api.ts`), which reaches here only as text.
const CLIENT_TIMEOUT = /^Connection attempt timed out\b/;
// The Auto-OAuth prompt the user said no to.
const DECLINED_AUTHORIZATION =
  /requires authorization\. Reconnect to sign in with OAuth\.$/;

function transportOf(config: MCPServerConfig | undefined): "http" | "stdio" {
  return config && "url" in config && config.url ? "http" : "stdio";
}

/**
 * Extract a valid `NormalizedError` from a server response object, a thrown
 * `WebApiError`/Error, or a fallback message string so every `CONNECT_FAILURE`
 * dispatch carries a classified `normalized` block for both telemetry and UI.
 */
export function resolveConnectFailureNormalized(
  source: unknown,
  fallbackMessage?: string,
): ConnectFailureError {
  if (isNormalizedError(source)) return source;
  if (source && typeof source === "object") {
    const candidate = (source as { normalized?: unknown }).normalized;
    if (isNormalizedError(candidate)) return candidate;
  }
  if (source instanceof Error) {
    const normalized = describeError(source, { surface: "mcpServer" });
    if (source instanceof ServerMappingMissingError) {
      const setup = addConnectDiagnostics(normalized, () => ({
        step: "setup",
        errorType: "error",
      }));
      missingMapping.add(setup);
      return setup;
    }
    return addConnectDiagnostics(normalized, () => ({
      errorType: connectErrorType(source),
    }));
  }
  return describeError(
    new Error(
      fallbackMessage || "Couldn't connect to the server. Try connecting again.",
    ),
    {
      surface: "mcpServer",
    },
  );
}

type Failure = Extract<AppAction, { type: "CONNECT_FAILURE" }>;

function knownSlug(value: unknown) {
  return CONNECT_ERROR_SLUGS.find(
    (slug) => slug === value && slug !== "internal/unknown",
  );
}

function resolveTelemetryError(action: Failure) {
  const normalized: ConnectFailureError | undefined = action.normalized;
  const info = normalized?.connectFailure;
  const errorType = CONNECT_ERROR_TYPES.find(
    (type) => info?.errorType === type,
  );
  const step = CONNECT_FAILURE_STEPS.find(
    (step) => (action.failureStep ?? info?.step) === step,
  );
  const inspectorStatus = httpStatus(normalized?.inspectorStatus);
  const upstreamStatus = httpStatus(info?.upstreamStatus);
  // For a combined failure the outer code, slug and messages can all
  // describe the fallback. Even an absent primary status is meaningful.
  if (info?.primaryAttempt === true) {
    return {
      slug: knownSlug(info.causeSlug) ?? "internal/unknown",
      origin: connectionOrigin(normalized),
      errorType,
      step,
      status:
        step === "setup" || normalized?.inspectorOnly ? undefined : upstreamStatus,
      inspectorStatus,
    };
  }
  if (normalized && missingMapping.has(normalized)) {
    return {
      slug: "setup/server_mapping_missing",
      origin: connectionOrigin(normalized),
      errorType,
      step,
    };
  }
  const status = httpStatus(normalized?.rawCode) ?? upstreamStatus;
  let slug = knownSlug(normalized?.slug) ?? knownSlug(info?.causeSlug);
  if (
    slug === "provider/quota" &&
    hasMcpTransportResponse(normalized) &&
    (step === "connect" || step === "list_tools") &&
    status === 429 &&
    upstreamStatus === 429 &&
    !info?.causeSlug
  ) {
    slug = "server/rate_limited";
  }
  let derivedStatus: number | undefined;
  // An Inspector-only 429 can be a throttle or a pending credential
  // refresh. Like a bare 5xx, it cannot establish an upstream cause.
  if (
    normalized?.inspectorOnly &&
    inspectorStatus !== undefined &&
    (inspectorStatus === 429 || (!info && inspectorStatus >= 500))
  ) {
    slug = "inspector/http_error";
  }
  // An unclassified wrapper can hide a specific cause or a client deadline.
  // A hosted internal error includes only a reference ID. Its digits are
  // never evidence of an upstream response.
  if (!slug && !normalized?.requestId) {
    for (const message of [
      normalized?.cause?.message,
      action.error,
      normalized?.rawMessage,
    ]) {
      if (typeof message !== "string" || !message) continue;
      const derived = describeError(new Error(message), {
        surface: "mcpServer",
      });
      slug = knownSlug(derived.slug);
      if (slug) {
        derivedStatus = httpStatus(derived.rawCode);
        break;
      }
    }
  }
  if (!slug && CLIENT_TIMEOUT.test(action.error)) slug = "transport/etimedout";
  if (!slug && upstreamStatus && upstreamStatus >= 400)
    slug = "server/http_error";
  return {
    slug: slug ?? "internal/unknown",
    origin: connectionOrigin(normalized),
    errorType,
    step,
    status: step === "setup" || normalized?.inspectorOnly
      ? undefined
      : (status ?? derivedStatus),
    inspectorStatus,
  };
}

function failureProperties(
  {
    slug,
    origin,
    step,
    errorType,
    status,
    inspectorStatus,
  }: ReturnType<typeof resolveTelemetryError>,
  timeout: boolean,
) {
  let type: ConnectErrorType =
    errorType ?? (inspectorStatus ? "http" : "other");
  let phase: ConnectFailureStep =
    resolveConnectStep(step, slug) ?? (inspectorStatus ? "connect" : "unknown");
  if (slug.startsWith("auth/") || slug.startsWith("oauth/")) type = "auth";
  else if (slug.startsWith("transport/")) type = "network";
  else if (slug.startsWith("jsonrpc/")) type = "jsonrpc";
  else if (status !== undefined) type = "http";
  if (!step || step === "connect") {
    if (slug.startsWith("oauth/") || slug === "auth/oauth_refresh_failed")
      phase = "sign_in";
  }
  return {
    error_slug: slug,
    failure_step: phase,
    failure_origin: origin,
    error_type: timeout ? "timeout" : type,
    ...(status !== undefined ? { http_status: status } : {}),
    ...(inspectorStatus !== undefined
      ? { inspector_http_status: inspectorStatus }
      : {}),
  };
}

/** How a failed attempt ended, from what the failure action carries. */
export function classifyConnectFailure(
  action: Extract<AppAction, { type: "CONNECT_FAILURE" }>,
  resolvedSlug?: string,
): Exclude<ConnectOutcome, "success"> {
  const error = action.error ?? "";
  if (
    error === OAUTH_AUTHORIZATION_CANCELLED_MESSAGE ||
    // A callback description can end with the same text as our prompt.
    (!action.signInReason && DECLINED_AUTHORIZATION.test(error))
  )
    return "cancelled";
  const slug = resolvedSlug ?? action.normalized?.slug;
  if (
    (action.failureStep === "sign_in" && action.signInReason === "expired") ||
    (slug && TIMEOUT_SLUGS.has(slug)) ||
    CLIENT_TIMEOUT.test(error)
  )
    return "timeout";
  return "failure";
}

export function createConnectOutcomeTracker(
  now: () => number = () => Date.now(),
) {
  const pending = new Map<string, PendingAttempt>();

  function safely(record: () => void) {
    try {
      record();
    } catch {
      // Telemetry never breaks a connect or queue cancellation.
    }
  }

  function cancel(name: string, attempt = pending.get(name)) {
    if (!attempt || pending.get(name) !== attempt) return;
    pending.delete(name);
    track("server_connect_outcome", {
      outcome: "cancelled",
      flow: attempt.flow,
      hosted: HOSTED_MODE,
      transport: attempt.transport,
      duration_ms: now() - attempt.startedAt,
    }, attempt.organizationId);
  }

  function observe(action: AppAction, timing?: QueuedReconnectTiming): void {
    switch (action.type) {
      case "CONNECT_REQUEST":
      case "RECONNECT_REQUEST": {
        const { name } = action;
        const attempt: PendingAttempt = {
          flow: action.type === "CONNECT_REQUEST" ? "connect" : "reconnect",
          startedAt: timing ? (timing.startedAt ??= now()) : now(),
          transport: transportOf(action.config),
          organizationId: getAnalyticsOrganizationGroup(),
        };
        pending.set(name, attempt);
        // A delayed cancellation cannot consume a newer attempt for this name.
        if (timing)
          timing.cancelAttempt = () => safely(() => cancel(name, attempt));
        return;
      }
      case "CONNECT_SUCCESS":
      case "CONNECT_FAILURE": {
        const attempt = pending.get(action.name);
        pending.delete(action.name);
        const isSuccess = action.type === "CONNECT_SUCCESS";
        const resolved = isSuccess ? undefined : resolveTelemetryError(action);
        const outcome = isSuccess
          ? "success"
          : classifyConnectFailure(action, resolved?.slug);
        const signInReason =
          !isSuccess && action.failureStep === "sign_in" && outcome !== "cancelled"
            ? SIGN_IN_REASONS.find((reason) => reason === action.signInReason)
            : undefined;
        track("server_connect_outcome", {
          outcome,
          ...(signInReason ? { sign_in_reason: signInReason } : {}),
          flow: attempt?.flow ?? "background",
          hosted: HOSTED_MODE,
          transport: isSuccess
            ? transportOf(action.config)
            : (attempt?.transport ?? null),
          ...(resolved && outcome !== "cancelled"
            ? failureProperties(resolved, outcome === "timeout")
            : {}),
          ...(attempt ? { duration_ms: now() - attempt.startedAt } : {}),
        }, attempt?.organizationId);
        return;
      }
      case "DISCONNECT": {
        // The user disconnected mid-attempt: the attempt goes silent (its op
        // token is bumped), so this is how it ended. Not CONNECT_CANCELLED —
        // a queue preemption fires that too and then re-runs the check.
        return cancel(action.name);
      }
      default:
        return;
    }
  }

  return {
    observe,
    wrapDispatch(dispatch: Dispatch<AppAction>) {
      return (action: AppAction, timing?: QueuedReconnectTiming) => {
        dispatch(action);
        safely(() => observe(action, timing));
      };
    },
  };
}

/**
 * The app's one tracker. Shared so an outcome dispatched outside
 * `useServerState` (the hosted OAuth back-navigation cancel in
 * `use-app-state.ts`) closes the same attempt the hook opened.
 */
export const connectOutcomeTracker = createConnectOutcomeTracker();
