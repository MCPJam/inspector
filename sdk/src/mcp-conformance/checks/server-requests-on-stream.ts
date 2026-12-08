/**
 * S233 (`modern-no-server-requests-on-stream`), 2026-07-28
 * basic/transports/streamable-http.mdx, Receiving Messages:
 *
 *   "The server **MUST NOT** send independent JSON-RPC _requests_ on this
 *   stream. Server-to-client interactions (sampling, elicitation, list-roots)
 *   are embedded as input requests inside an `InputRequiredResult` per MRTR
 *   (SEP-2322), not delivered as separate requests on this or any other
 *   stream."
 *
 * "This stream" is the SSE stream a server returns for a POST. The same
 * section lets it send notifications before the final response, so only a
 * message with a string `method` and an `id` counts. 2025 servers could send
 * such requests, so the check runs on 2026-07-28 only.
 *
 * The check reads its own `server/discover` answer, then every SSE answer the
 * raw probes and the subscription stream recorded. The client checks record
 * SSE answers head-only, so their frames are not read here.
 */

import type { MCPCheckResult } from "../types.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  type RawHttpResult,
} from "../raw-http.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const CHECK_ID = "modern-no-server-requests-on-stream";
const DISCOVER = "server/discover";
/** Its stream is a long-lived notification stream, not an answer stream. */
const LISTEN = "subscriptions/listen";

type CheckMetadata = Pick<
  MCPCheckResult,
  "id" | "category" | "title" | "description"
>;

export interface ServerRequestOnStream {
  method: string;
  id: unknown;
  /** The method of the request whose SSE answer carried it. */
  answering: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function serverRequest(
  message: unknown,
  answering: string
): ServerRequestOnStream | undefined {
  const record = asRecord(message);
  if (typeof record?.method !== "string" || !("id" in record)) return undefined;
  return { method: record.method, id: record.id, answering };
}

/** With `id`, only the response to that request counts. */
function isResponse(message: unknown, id?: unknown): boolean {
  const record = asRecord(message);
  return (
    record !== undefined &&
    "id" in record &&
    (id === undefined || record.id === id) &&
    record.method === undefined &&
    ("result" in record || "error" in record)
  );
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function named(values: string[]): string {
  const shown = values.slice(0, 3).join(", ");
  return values.length > 3 ? `${shown} and ${values.length - 3} more` : shown;
}

function failureMessage(requests: ServerRequestOnStream[]): string {
  const count = requests.length;
  const answering = unique(requests.map((request) => request.answering));
  return `The server sent ${count} JSON-RPC request${count === 1 ? "" : "s"} (${named(unique(requests.map((request) => request.method)))}) on the SSE stream${answering.length === 1 ? "" : "s"} answering ${named(answering)}. A 2026-07-28 server may send only notifications and the final response on an SSE answer stream; it asks the client for input inside an input_required result instead.`;
}

/** Grade the SSE answer to the check's own `server/discover`. */
export function runNoServerRequestsOnStreamCheck(
  meta: CheckMetadata,
  discover: RawHttpResult,
  startedAt: number
): MCPCheckResult {
  if (answeredInFrontOfServer(discover)) {
    return couldNotRunResult(meta, inFrontOfServerMessage(DISCOVER, discover), {
      httpStatus: discover.status,
    });
  }
  if (!discover.sse) {
    return notApplicableResult(
      meta,
      "The server answered with JSON, not an SSE stream, so there was no stream to check for server requests",
      { sseAnswersSeen: 0, serverRequests: [] }
    );
  }
  const messages = discover.sse
    .filter((event) => event.terminated)
    .map((event) => event.json);
  const requests = messages.flatMap(
    (message) => serverRequest(message, DISCOVER) ?? []
  );
  const details = { sseAnswersSeen: 1, serverRequests: requests };
  if (requests.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      failureMessage(requests),
      details
    );
  }
  const requestId = asRecord(discover.exchange.request.json)?.id;
  if (!messages.some((message) => isResponse(message, requestId))) {
    return couldNotRunResult(
      meta,
      `The SSE stream answering ${DISCOVER} ended before its final response, so the rest of the stream could not be checked`,
      {
        ...details,
        ...(discover.bodyError ? { bodyError: discover.bodyError } : {}),
      }
    );
  }
  return passedResult(meta, Date.now() - startedAt, details);
}

/**
 * After every family has run, add the SSE answers the run recorded to S233's
 * result. Only streams answering a request sent at the run's protocol version
 * count. A request on any of them, the `subscriptions/listen` stream included,
 * fails the check ("this or any other stream"). A clean answer stream turns the
 * JSON-only skip into a pass; the listen stream does not, as it is SSE however
 * the server answers. A could-not-run is only ever turned into a fail.
 * Results without `serverRequests` (a timeout, a gateway answer) stay as they
 * are.
 */
export function withRecordedServerRequestsOnStream(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[],
  protocolVersion: string
): MCPCheckResult[] {
  const index = checks.findIndex((check) => check.id === CHECK_ID);
  const check = checks[index];
  const own = check?.details?.serverRequests;
  if (!check || !Array.isArray(own)) return checks;

  const onStreams = observations.filter(
    (entry) => entry.sseStream?.protocolVersion === protocolVersion
  );
  if (onStreams.length === 0) return checks;
  const seen = new Map<string, ServerRequestOnStream>();
  const add = (request: ServerRequestOnStream) =>
    seen.set(
      `${request.answering}|${request.method}|${JSON.stringify(request.id)}`,
      request
    );
  (own as ServerRequestOnStream[]).forEach(add);
  for (const entry of onStreams) {
    const request = serverRequest(
      entry.message,
      entry.sseStream?.requestMethod ?? entry.origin
    );
    if (request) add(request);
  }
  const requests = [...seen.values()];
  const sseAnswersSeen = Math.max(
    Number(check.details?.sseAnswersSeen ?? 0),
    onStreams.filter(
      (entry) =>
        entry.sseStream?.requestMethod !== LISTEN && isResponse(entry.message)
    ).length
  );
  const details = { ...check.details, sseAnswersSeen, serverRequests: requests };
  const meta = {
    id: check.id,
    category: check.category,
    title: check.title,
    description: check.description,
  };

  let next: MCPCheckResult | undefined;
  if (requests.length > 0) {
    if (check.status === "failed" && requests.length === own.length) {
      return checks;
    }
    const graded: Record<string, unknown> = { ...details };
    delete graded.bodyError;
    next = failedResult(
      meta,
      check.durationMs,
      failureMessage(requests),
      graded
    );
  } else if (check.status === "passed") {
    next = { ...check, details };
  } else if (
    check.status === "skipped" &&
    check.skipReason === "not-applicable" &&
    sseAnswersSeen > 0
  ) {
    next = passedResult(meta, check.durationMs, details);
  }
  if (!next) return checks;
  const out = [...checks];
  out[index] = next;
  return out;
}
