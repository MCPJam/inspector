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
  type NormalizedError,
} from "@mcpjam/sdk/browser";
import { track } from "@/lib/analytics";
import { HOSTED_MODE } from "@/lib/config";
import { OAUTH_AUTHORIZATION_CANCELLED_MESSAGE } from "@/lib/hosted-oauth-resume";

export type ConnectOutcome = "success" | "failure" | "timeout" | "cancelled";
type ConnectFlow = "connect" | "reconnect" | "background";

type PendingAttempt = {
  flow: Exclude<ConnectFlow, "background">;
  startedAt: number;
  transport: "http" | "stdio";
};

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
): NormalizedError {
  if (isNormalizedError(source)) return source;
  if (source && typeof source === "object") {
    const candidate = (source as { normalized?: unknown }).normalized;
    if (isNormalizedError(candidate)) return candidate;
  }
  if (source instanceof Error) {
    return describeError(source, { surface: "mcpServer" });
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

function resolveTelemetryError(
  action: Extract<AppAction, { type: "CONNECT_FAILURE" }>,
): { slug: string; rawCode?: number | string } {
  if (typeof action.normalized?.slug === "string" && action.normalized.slug) {
    return {
      slug: action.normalized.slug,
      rawCode: action.normalized.rawCode,
    };
  }
  const derived = action.error
    ? describeError(new Error(action.error), { surface: "mcpServer" })
    : undefined;
  return {
    slug: derived?.slug || "internal/unknown",
    rawCode:
      action.normalized?.rawCode !== undefined
        ? action.normalized.rawCode
        : derived?.rawCode,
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
    DECLINED_AUTHORIZATION.test(error)
  )
    return "cancelled";
  const slug = resolvedSlug ?? action.normalized?.slug;
  if (
    (slug && TIMEOUT_SLUGS.has(slug)) ||
    CLIENT_TIMEOUT.test(error)
  )
    return "timeout";
  return "failure";
}

export function createConnectOutcomeTracker(now: () => number = Date.now) {
  const pending = new Map<string, PendingAttempt>();

  function observe(action: AppAction): void {
    switch (action.type) {
      case "CONNECT_REQUEST":
      case "RECONNECT_REQUEST":
        pending.set(action.name, {
          flow: action.type === "CONNECT_REQUEST" ? "connect" : "reconnect",
          startedAt: now(),
          transport: transportOf(action.config),
        });
        return;
      case "CONNECT_SUCCESS":
      case "CONNECT_FAILURE": {
        const attempt = pending.get(action.name);
        pending.delete(action.name);
        const isSuccess = action.type === "CONNECT_SUCCESS";
        const resolved = isSuccess ? undefined : resolveTelemetryError(action);
        const outcome = isSuccess
          ? "success"
          : classifyConnectFailure(action, resolved?.slug);
        const rawCode = outcome === "cancelled" ? undefined : resolved?.rawCode;
        track("server_connect_outcome", {
          outcome,
          flow: attempt?.flow ?? "background",
          hosted: HOSTED_MODE,
          transport: isSuccess
            ? transportOf(action.config)
            : (attempt?.transport ?? null),
          ...(outcome === "failure" || outcome === "timeout"
            ? { error_slug: resolved!.slug }
            : {}),
          ...(typeof rawCode === "number" ? { http_status: rawCode } : {}),
          ...(attempt ? { duration_ms: now() - attempt.startedAt } : {}),
        });
        return;
      }
      case "DISCONNECT": {
        // The user disconnected mid-attempt: the attempt goes silent (its op
        // token is bumped), so this is how it ended. Not CONNECT_CANCELLED —
        // a queue preemption fires that too and then re-runs the check.
        const attempt = pending.get(action.name);
        if (!attempt) return;
        pending.delete(action.name);
        track("server_connect_outcome", {
          outcome: "cancelled",
          flow: attempt.flow,
          hosted: HOSTED_MODE,
          transport: attempt.transport,
          duration_ms: now() - attempt.startedAt,
        });
        return;
      }
      default:
        return;
    }
  }

  return {
    observe,
    wrapDispatch(dispatch: Dispatch<AppAction>): Dispatch<AppAction> {
      return (action) => {
        dispatch(action);
        try {
          observe(action);
        } catch {
          // Telemetry never breaks a connect.
        }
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
