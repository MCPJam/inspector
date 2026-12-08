/**
 * S233 (`modern-no-server-requests-on-stream`), 2026-07-28
 * basic/transports/streamable-http.mdx, Receiving Messages:
 *
 *   "The server **MUST NOT** send independent JSON-RPC _requests_ on this
 *   stream."
 *
 * The next sentence moves sampling, elicitation and list-roots into an
 * `InputRequiredResult`, "not delivered as separate requests on this or any
 * other stream". "This stream" is the SSE stream a server returns for a POST.
 * The same section lets it send notifications before the final response, so
 * only a message with a string `method` and an `id` counts. 2025 servers could send
 * such requests, so the check runs on 2026-07-28 only.
 *
 * The check reads its own `server/discover` answer, then every SSE answer the
 * raw probes and the subscription stream recorded. The client checks record
 * SSE answers head-only, so their frames are not read here.
 */

import {
  checkTimedOutDetails,
  checkTimedOutMessage,
} from "../../conformance-timeout.js";
import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  type RawHttpResult,
} from "../raw-http.js";
import type {
  ObservedWireMessage,
  SseStreamOrigin,
} from "../wire-observations.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import { isUnansweredRequest, isUnreachable } from "./request-errors.js";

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

/** The probes S233 sends; `modern.ts` frames them. */
export interface NoServerRequestsProbes {
  /** The run's shared `server/discover`. */
  discover(): Promise<RawHttpResult>;
  /** `server/discover` again, keeping the SSE frames read before the deadline. */
  observeDiscover(): Promise<RawHttpResult>;
}

/**
 * The shared `server/discover` is graded as it came back, a JSON-RPC error
 * included. When its SSE body broke off, as it does when the server holds the
 * stream open awaiting a reply to its own request, it is asked again keeping
 * the frames read before the deadline.
 */
export async function runNoServerRequestsOnStream(
  meta: CheckMetadata,
  config: Pick<RawHttpCheckContext["config"], "signal" | "checkTimeout">,
  probes: NoServerRequestsProbes,
  startedAt: number
): Promise<MCPCheckResult> {
  try {
    const shared = await probes.discover();
    const discover =
      shared.sse && shared.bodyError !== undefined
        ? await probes.observeDiscover()
        : shared;
    return runNoServerRequestsOnStreamCheck(meta, discover, startedAt);
  } catch (error) {
    config.signal?.throwIfAborted();
    if (isUnreachable(error)) {
      return couldNotRunResult(
        meta,
        `The server could not be reached: ${errorMessage(error)}`
      );
    }
    if (!isUnansweredRequest(error)) throw error;
    return couldNotRunResult(
      meta,
      checkTimedOutMessage(config.checkTimeout),
      checkTimedOutDetails(config.checkTimeout)
    );
  }
}

/**
 * After every family has run, add the SSE answers the run recorded to S233's
 * result. Only streams answering a request sent at the run's protocol version
 * count. A request on any of them, the `subscriptions/listen` stream included,
 * fails the check ("this or any other stream"), even when the check's own
 * `server/discover` could not be read. An answer stream counts as clean only
 * once it carried the response to its own request: a clean one turns the
 * JSON-only skip into a pass, and with none, one that broke off turns it into
 * a could-not-run. The listen stream does neither, as it is SSE however the
 * server answers.
 */
export function withRecordedServerRequestsOnStream(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[],
  protocolVersion: string
): MCPCheckResult[] {
  const index = checks.findIndex((check) => check.id === CHECK_ID);
  const check = checks[index];
  if (!check) return checks;
  const own = check.details?.serverRequests;
  const ownRequests = Array.isArray(own) ? (own as ServerRequestOnStream[]) : [];
  if (!Array.isArray(own) && check.skipReason !== "could-not-run") return checks;

  const streams = new Map<SseStreamOrigin, ObservedWireMessage[]>();
  for (const entry of observations) {
    const stream = entry.sseStream;
    if (stream?.protocolVersion !== protocolVersion) continue;
    streams.set(stream, [...(streams.get(stream) ?? []), entry]);
  }
  if (streams.size === 0) return checks;
  const seen = new Map<string, ServerRequestOnStream>();
  const add = (request: ServerRequestOnStream) =>
    seen.set(
      `${request.answering}|${request.method}|${JSON.stringify(request.id)}`,
      request
    );
  ownRequests.forEach(add);
  let answered = 0;
  const brokenOff: string[] = [];
  for (const [stream, entries] of streams) {
    const answering = stream.requestMethod ?? entries[0]!.origin;
    for (const entry of entries) {
      const request = serverRequest(entry.message, answering);
      if (request) add(request);
    }
    if (stream.requestMethod === LISTEN) continue;
    if (entries.some((entry) => isResponse(entry.message, stream.requestId))) {
      answered += 1;
    } else {
      brokenOff.push(answering);
    }
  }
  const requests = [...seen.values()];
  const sseAnswersSeen = Math.max(
    Number(check.details?.sseAnswersSeen ?? 0),
    answered
  );
  const details = { sseAnswersSeen, serverRequests: requests };
  const meta = {
    id: check.id,
    category: check.category,
    title: check.title,
    description: check.description,
  };

  let next: MCPCheckResult | undefined;
  if (requests.length > 0) {
    if (check.status === "failed" && requests.length === ownRequests.length) {
      return checks;
    }
    next = failedResult(
      meta,
      check.durationMs,
      failureMessage(requests),
      details
    );
  } else if (check.status === "passed") {
    next = { ...check, details: { ...check.details, ...details } };
  } else if (check.skipReason === "not-applicable" && answered > 0) {
    next = passedResult(meta, check.durationMs, details);
  } else if (check.skipReason === "not-applicable" && brokenOff.length > 0) {
    const answering = unique(brokenOff);
    const one = answering.length === 1;
    next = couldNotRunResult(
      meta,
      `The SSE stream${one ? "" : "s"} answering ${named(answering)} ended before ${one ? "its" : "their"} final response, so no complete SSE answer could be checked for server requests`,
      details
    );
  }
  if (!next) return checks;
  const out = [...checks];
  out[index] = next;
  return out;
}
