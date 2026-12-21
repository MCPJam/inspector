/**
 * 2025-03-26, 2025-06-18 and 2025-11-25, Cancellation → Timing Considerations:
 * "Both parties **MUST** handle these race conditions gracefully:"
 *
 * Ignoring a late cancellation is allowed. 2026-07-28 uses stream closure
 * instead of a cancellation notification on Streamable HTTP.
 */
import { isRequestTimeoutError } from "../../conformance-timeout.js";
import { legacyInitialize } from "../legacy-handshake.js";
import { sseMessagePayloads } from "../raw-capture.js";
import {
  answeredInFrontOfServer,
  DEFAULT_LEGACY_PROTOCOL_VERSION,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcMessages,
  legacyHeaders,
  rawRequest,
  resumePolledStream,
  unreadPolledAnswerMessage,
  type RawHttpResult,
} from "../raw-http.js";
import {
  CHECK_ERAS,
  type MCPCheckEra,
  type RawHttpCheckContext,
} from "../types.js";
import {
  couldNotRunResult,
  eraSkipMessage,
  failedResult,
  notApplicableResult,
  passedResult,
  timedOutResult,
} from "./helpers.js";
import { terminateSession } from "./transport.js";

export const LATE_CANCELLATION_METADATA = {
  id: "late-cancellation-tolerated",
  category: "protocol",
  title: "Late Cancellation Tolerated",
  description:
    "Checks whether the server still answers requests after receiving a cancellation for a request it already answered.",
} as const;

function hasResult(reply: Record<string, unknown> | undefined) {
  return reply !== undefined && "result" in reply && !("error" in reply);
}

function isReplyTo(
  message: unknown,
  id: number
): message is Record<string, unknown> {
  if (message === null || typeof message !== "object") return false;
  const reply = message as Record<string, unknown>;
  return (
    reply.jsonrpc === "2.0" &&
    reply.id === id &&
    (hasResult(reply) || jsonRpcError({ json: reply }) !== undefined)
  );
}

function responseMessages(response: RawHttpResult, version: string) {
  return response.sse
    ? response.sse.flatMap((event) => sseMessagePayloads(event, version))
    : jsonRpcMessages(response);
}

function matchingReply(response: RawHttpResult, id: number, version: string) {
  return responseMessages(response, version).find(
    (message): message is Record<string, unknown> => isReplyTo(message, id)
  );
}

export async function runLateCancellationCheck(ctx: RawHttpCheckContext) {
  const meta = LATE_CANCELLATION_METADATA;
  const eras: readonly MCPCheckEra[] = CHECK_ERAS[meta.id];
  if (!eras.includes(ctx.config.era)) {
    return notApplicableResult(
      meta,
      eraSkipMessage(ctx.config.era, ctx.config.protocolVersion)
    );
  }

  const startedAt = Date.now();
  let sessionId: string | undefined;
  let protocolVersion: string | undefined;
  let step = "The session handshake";
  try {
    const handshake = await legacyInitialize(ctx);
    sessionId = handshake.sessionId;
    protocolVersion =
      handshake.negotiatedVersion ??
      ctx.config.protocolVersion ??
      DEFAULT_LEGACY_PROTOCOL_VERSION;
    if (handshake.stop) {
      return couldNotRunResult(
        meta,
        handshake.stop.message,
        handshake.stop.details
      );
    }
    const initialized = handshake.initialized.response;
    if (answeredInFrontOfServer(initialized)) {
      return couldNotRunResult(
        meta,
        inFrontOfServerMessage("The initialized notification", initialized),
        { status: initialized.status }
      );
    }
    const headers = legacyHeaders({ sessionId, protocolVersion });
    const ping = async (id: number) => {
      const captured = await rawRequest(ctx, {
        headers,
        body: { jsonrpc: "2.0", id, method: "ping" },
        observeSse: (frame) =>
          sseMessagePayloads(frame, protocolVersion).some((message) =>
            isReplyTo(message, id)
          ),
      });
      const response = captured.sse
        ? { ...captured, sse: captured.sse.filter((event) => event.terminated) }
        : captured;
      return response.bodyTimedOut
        ? response
        : resumePolledStream(ctx, response, {
            sessionId,
            protocolVersion,
            acceptBatchedReplies: true,
          });
    };

    const completedId = 2;
    step = "The first ping";
    const baseline = await ping(completedId);
    if (!hasResult(matchingReply(baseline, completedId, protocolVersion))) {
      if (baseline.bodyTimedOut)
        return timedOutResult(meta, ctx.config.checkTimeout);
      return couldNotRunResult(
        meta,
        unreadPolledAnswerMessage(baseline.resumed) ??
          `The first ping did not return a matching JSON-RPC result (HTTP ${baseline.status}), so there was no completed request to cancel.`,
        { status: baseline.status }
      );
    }

    step = "The late cancellation";
    const cancellation = await rawRequest(ctx, {
      headers,
      body: {
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: completedId },
      },
    });
    const hasCancellationError = responseMessages(
      cancellation,
      protocolVersion
    ).some((message) => jsonRpcError({ json: message }) !== undefined);
    if (
      cancellation.status < 200 ||
      cancellation.status >= 300 ||
      hasCancellationError
    ) {
      return couldNotRunResult(
        meta,
        !hasCancellationError && answeredInFrontOfServer(cancellation)
          ? inFrontOfServerMessage(
              "The cancellation notification",
              cancellation
            )
          : `The server rejected the cancellation notification (HTTP ${cancellation.status}).`,
        { status: cancellation.status }
      );
    }
    if (cancellation.bodyText !== "" || cancellation.bodyError !== undefined) {
      return couldNotRunResult(
        meta,
        `The cancellation notification did not return a confirmed empty acknowledgment (HTTP ${cancellation.status}).`,
        { status: cancellation.status }
      );
    }

    const followUpId = 3;
    step = "The follow-up ping";
    const followUp = await ping(followUpId);
    const reply = matchingReply(followUp, followUpId, protocolVersion);
    const details = { status: followUp.status };
    if (hasResult(reply))
      return passedResult(meta, Date.now() - startedAt, details);
    const error = reply && jsonRpcError({ json: reply });
    if (error) {
      return failedResult(
        meta,
        Date.now() - startedAt,
        "The first ping succeeded, but the next ping returned a JSON-RPC error after the cancellation. Keep answering new requests after a late cancellation.",
        { ...details, errorCode: error.code, errorMessage: error.message }
      );
    }
    if (followUp.bodyTimedOut)
      return timedOutResult(meta, ctx.config.checkTimeout);
    return couldNotRunResult(
      meta,
      unreadPolledAnswerMessage(followUp.resumed) ??
        (answeredInFrontOfServer(followUp)
          ? inFrontOfServerMessage("The follow-up ping", followUp)
          : `The follow-up ping did not return a matching JSON-RPC response (HTTP ${followUp.status}).`),
      details
    );
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    if (
      isRequestTimeoutError(error) ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      return timedOutResult(meta, ctx.config.checkTimeout);
    }
    const reason = error instanceof Error ? error.message : String(error);
    return couldNotRunResult(meta, `${step} got no answer: ${reason}`);
  } finally {
    await terminateSession(ctx, sessionId, protocolVersion);
  }
}
