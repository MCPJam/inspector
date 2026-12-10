/**
 * Every revision, Streamable HTTP, a POST that holds only a notification:
 * "If the server cannot accept [it], it **MUST** return an HTTP error status
 * code (e.g., 400 Bad Request). The HTTP response body **MAY** comprise a
 * JSON-RPC _error response_ that has no `id`."
 * (2025-03-26 basic/transports.mdx:100, 2025-06-18 :94, 2025-11-25 :98,
 * 2026-07-28 basic/transports/streamable-http.mdx:85)
 *
 * The rule is about how a refusal looks, so a server that accepts the
 * notification has nothing to grade here. Notification POST Accepted grades
 * the accepted answer.
 *
 * On the 2025 revisions the notification is the `notifications/initialized`
 * every session sends, read from the handshake. 2026-07-28 has no handshake
 * and "defines no client-to-server notifications over Streamable HTTP"
 * (streamable-http.mdx:94-103), so the normal client sends none: the check
 * sends the one client notification that revision's schema keeps,
 * `notifications/cancelled`, for a request that already ended.
 */
import { isRequestTimeoutError } from "../../conformance-timeout.js";
import { legacyInitialize } from "../legacy-handshake.js";
import {
  answeredInFrontOfServer,
  DEFAULT_LEGACY_PROTOCOL_VERSION,
  inFrontOfServerMessage,
  jsonRpcMessages,
  modernEnvelope,
  modernHeaders,
  modernRequestBody,
  rawRequest,
  type RawHttpResult,
} from "../raw-http.js";
import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
  timedOutResult,
} from "./helpers.js";
import { terminateSession } from "./transport.js";

export const NOTIFICATION_REFUSAL_METADATA = {
  id: "notification-refusal-http-error",
  category: "transport",
  title: "Notification Refusal Uses HTTP Error",
  description:
    "A server that cannot accept a notification answers with an HTTP error status like 400, not with HTTP 200 and a JSON-RPC error.",
} as const;

const MODERN_PROTOCOL_VERSION = "2026-07-28";

/** The request the 2026-07-28 probe sends first, so there is one to cancel. */
export const NOTIFICATION_REFUSAL_REQUEST_ID = 3701;

/**
 * Statuses that say who may ask or when, not that the server cannot accept
 * the notification: a login wall, a proxy login, a rate limit, or a gateway
 * with no server behind it. With no JSON-RPC body the server never spoke.
 */
const IN_FRONT_STATUSES = new Set([401, 407, 429, 502, 503, 504]);

/** A JSON-RPC message that refuses: it has an `error` object. */
function isJsonRpcError(message: unknown): boolean {
  if (message === null || typeof message !== "object") return false;
  const error = (message as Record<string, unknown>).error;
  return error !== null && typeof error === "object";
}

/** Grade the server's answer to one notification POST. */
export function gradeNotificationAnswer(
  response: RawHttpResult,
  notification: string,
  startedAt: number
): MCPCheckResult {
  const meta = NOTIFICATION_REFUSAL_METADATA;
  const { status } = response;
  const messages = jsonRpcMessages(response);
  const refusedInBody = messages.some(isJsonRpcError);
  const details = { status, notification };

  if (status === 401) {
    // The runner turns this into "log in first".
    return couldNotRunResult(
      meta,
      `The ${notification} notification got HTTP 401, so a login wall answered before the server could accept or refuse it.`,
      details
    );
  }
  if (status >= 400 && status < 600) {
    if (IN_FRONT_STATUSES.has(status) && messages.length === 0) {
      return couldNotRunResult(
        meta,
        inFrontOfServerMessage(`The ${notification} notification`, response),
        details
      );
    }
    return passedResult(meta, Date.now() - startedAt, {
      ...details,
      jsonRpcErrorBody: refusedInBody,
    });
  }
  if (status >= 200 && status < 300) {
    if (refusedInBody) {
      return failedResult(
        meta,
        Date.now() - startedAt,
        `The server refused the ${notification} notification with a JSON-RPC error but HTTP ${status}. A notification the server cannot accept needs an HTTP error status, like 400 Bad Request.`,
        { ...details, bodyPreview: response.bodyText.slice(0, 200) }
      );
    }
    if (response.bodyError !== undefined) {
      return couldNotRunResult(
        meta,
        `The answer to the ${notification} notification could not be read to the end (${response.bodyError}), so whether it was a refusal is unknown.`,
        details
      );
    }
    return notApplicableResult(
      meta,
      `The server did not refuse the ${notification} notification (HTTP ${status}), so there is no refusal to check.`,
      details
    );
  }
  return couldNotRunResult(
    meta,
    `The ${notification} notification got HTTP ${status}, which neither accepts nor refuses it.`,
    details
  );
}

/** 2025 revisions: the handshake's own `notifications/initialized`. */
async function runLegacy(
  ctx: RawHttpCheckContext,
  startedAt: number
): Promise<MCPCheckResult> {
  let sessionId: string | undefined;
  let protocolVersion: string | undefined;
  try {
    const handshake = await legacyInitialize(ctx);
    sessionId = handshake.sessionId;
    protocolVersion =
      handshake.negotiatedVersion ??
      ctx.config.protocolVersion ??
      DEFAULT_LEGACY_PROTOCOL_VERSION;
    if (handshake.stop) {
      return couldNotRunResult(
        NOTIFICATION_REFUSAL_METADATA,
        handshake.stop.message,
        handshake.stop.details
      );
    }
    return gradeNotificationAnswer(
      handshake.initialized.response,
      "notifications/initialized",
      startedAt
    );
  } finally {
    await terminateSession(ctx, sessionId, protocolVersion);
  }
}

/**
 * 2026-07-28: one `server/discover`, then `notifications/cancelled` for it.
 * "This MUST correspond to the ID of a request the client previously issued",
 * and a cancellation "MAY arrive after the request has already finished", so
 * the notification is one a client may send and the server may ignore.
 */
async function runModern(
  ctx: RawHttpCheckContext,
  startedAt: number
): Promise<MCPCheckResult> {
  const meta = NOTIFICATION_REFUSAL_METADATA;
  const protocolVersion = ctx.config.protocolVersion ?? MODERN_PROTOCOL_VERSION;
  const discover = await rawRequest(ctx, {
    headers: modernHeaders({ protocolVersion, method: "server/discover" }),
    body: modernRequestBody({
      id: NOTIFICATION_REFUSAL_REQUEST_ID,
      method: "server/discover",
      protocolVersion,
    }),
  });
  if (answeredInFrontOfServer(discover)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage("server/discover", discover),
      { status: discover.status }
    );
  }
  const method = "notifications/cancelled";
  const response = await rawRequest(ctx, {
    headers: modernHeaders({ protocolVersion, method }),
    body: {
      jsonrpc: "2.0",
      method,
      params: {
        requestId: NOTIFICATION_REFUSAL_REQUEST_ID,
        reason: "MCPJam conformance: the request already ended",
        _meta: modernEnvelope({ protocolVersion }),
      },
    },
  });
  return gradeNotificationAnswer(response, method, startedAt);
}

export async function runNotificationRefusalCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = NOTIFICATION_REFUSAL_METADATA;
  const startedAt = Date.now();
  try {
    return ctx.config.era === "modern"
      ? await runModern(ctx, startedAt)
      : await runLegacy(ctx, startedAt);
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    if (
      isRequestTimeoutError(error) ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      return timedOutResult(meta, ctx.config.checkTimeout);
    }
    const reason = error instanceof Error ? error.message : String(error);
    return couldNotRunResult(
      meta,
      `The notification could not be delivered: ${reason}`
    );
  }
}
