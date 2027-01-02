/**
 * S231 (`error-response-echoes-request-id`), every revision. basic/index.mdx
 * (2025-03-26 :67, 2025-06-18 :70, 2025-11-25 :89, 2026-07-28 :103): a
 * response "MUST include the same ID as the request it corresponds to", and
 * JSON-RPC 2.0 §5 allows `id: null` only when "there was an error in
 * detecting the id in the Request object".
 *
 * The check reads the error the server sends for the unknown-method request
 * that `protocol-invalid-method-error` also grades (one request for both).
 * That request is well formed and carries `id: 99`, so the error must carry
 * `id: 99` too: `null`, no `id` or another value fails.
 *
 * Only a JSON-RPC 2.0 message is the server's error. A body like
 * `{"error":"invalid_token"}` from a login wall or gateway has an `error` key
 * but is not JSON-RPC, so it is graded as an answer from in front of the
 * server. An error that echoes the request's id is the server's even without
 * `jsonrpc`: nothing in front of the server knows that id.
 */

import { isRequestTimeoutError } from "../../conformance-timeout.js";
import type { MCPCheckResult } from "../types.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcMessages,
  unreadPolledAnswerMessage,
  type RawHttpResult,
} from "../raw-http.js";
import type { LegacyHandshakeStop } from "../legacy-handshake.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
  timedOutResult,
} from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** How an `id` reads in a message: a JSON value, or "no id". */
function shownId(message: Record<string, unknown>): string {
  return "id" in message
    ? (JSON.stringify(message.id) ?? "undefined")
    : "no id";
}

export function gradeErrorResponseId(
  meta: CheckMetadata,
  sent: { method: string; id: number },
  response: RawHttpResult | { stop: LegacyHandshakeStop },
  startedAt: number,
  /** The HTTP status the server itself answers this request with, if any. */
  ruleStatus?: number
): MCPCheckResult {
  if ("stop" in response) {
    return couldNotRunResult(
      meta,
      response.stop.message,
      response.stop.details
    );
  }
  const messages = jsonRpcMessages(response)
    .map(asRecord)
    .filter((message): message is Record<string, unknown> => !!message);
  const error = messages.find(
    (message) =>
      "error" in message &&
      (message.jsonrpc === "2.0" || message.id === sent.id)
  );
  const details = { status: response.status, sentId: sent.id };

  if (!error) {
    const unread = unreadPolledAnswerMessage(response.resumed);
    if (unread !== undefined) {
      return couldNotRunResult(meta, unread, details);
    }
    if (answeredInFrontOfServer(response, ruleStatus)) {
      return couldNotRunResult(
        meta,
        inFrontOfServerMessage("The unknown-method request", response),
        details
      );
    }
    if (messages.some((message) => "result" in message)) {
      return notApplicableResult(
        meta,
        `The server answered the unknown method "${sent.method}" with a result, not an error, so there is no error response whose id to check.`,
        details
      );
    }
    return couldNotRunResult(
      meta,
      `The server sent no JSON-RPC answer to the unknown method "${sent.method}" (HTTP ${response.status}), so there is no error response whose id to check.`,
      details
    );
  }

  const graded = { ...details, errorId: error.id ?? null };
  if (error.id === sent.id) {
    return passedResult(meta, Date.now() - startedAt, graded);
  }
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam sent the unknown method "${sent.method}" with id ${sent.id}, a request the server could read. Its error response carries ${shownId(error)} instead of id ${sent.id}. An error response must carry the id of the request it answers; id null is only for a request whose id could not be read.`,
    graded
  );
}

/**
 * The unknown-method request threw instead of being answered: it timed out,
 * or never reached the server. No error response was read, so there is no id
 * to grade and the check could not run.
 */
export function unansweredErrorIdResult(
  meta: CheckMetadata,
  error: unknown,
  checkTimeout: number
): MCPCheckResult {
  if (
    isRequestTimeoutError(error) ||
    (error instanceof Error && error.name === "AbortError")
  ) {
    return timedOutResult(meta, checkTimeout);
  }
  return couldNotRunResult(
    meta,
    `The unknown-method request got no answer, so there is no error response whose id to check: ${error instanceof Error ? error.message : String(error)}`
  );
}
