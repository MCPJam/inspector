/**
 * The run-wide record of what actually came off the wire.
 *
 * WHY THIS EXISTS. Before it, "everything this run observed" was not a thing
 * that existed anywhere. The raw check families (`protocol`, `security`,
 * `transport`, `modern`) run concurrently, each building its own requests and
 * reading its own responses. This recorder gives schema checks and header
 * advice a shared view of those responses.
 *
 * TWO FEEDS, NO OVERLAP.
 *   - The raw path records at one seam, inside `rawRequest`, so every raw
 *     probe in every family is covered by construction and a new check cannot
 *     forget to opt in.
 *   - The client path records by wrapping the fetch the official Client dials
 *     through, which is the only place its traffic is visible unnormalized
 *     (by the time a result reaches app code the client has already consumed
 *     the wire-only members a schema check exists to inspect).
 * The two never see the same exchange: `rawRequest` builds its own capturing
 * fetch over `ctx.fetchFn`, and the client wrapper sits on the Client's
 * `baseFetch`. Recording at both levels of one stack would double-count.
 *
 * CORRELATION IS THE POINT. A response validated against the generic
 * `JSONRPCMessage` union is nearly vacuous: the union's `Result` branch
 * carries `additionalProperties: {}` and requires almost nothing, so a
 * `tools/list` result missing `ttlMs` and `cacheScope` sails through. Only
 * knowing that a given response answers `tools/list` selects `ListToolsResult`
 * — which does require them. So each observation carries the METHOD of the
 * request it answers, paired by JSON-RPC id within the exchange that produced
 * it.
 */

import { CLIENT_CAPABILITIES_META_KEY } from "@modelcontextprotocol/client";
import { MCP_TASKS_EXTENSION_ID } from "../mcp-client-manager/tasks-dispatch.js";
import type { RawExchange, RawSseEvent } from "./raw-capture.js";

/** A JSON-RPC id as it appeared on the wire — including illegal values. */
export type ObservedRequestId = string | number | null | undefined;

export interface SseStreamOrigin {
  requestMethod?: string;
  /** The id of the request the stream answers, to find its final response. */
  requestId?: ObservedRequestId;
  protocolVersion?: string;
}

export interface ObservedWireMessage {
  /** The message verbatim, before any normalization. */
  message: unknown;
  /**
   * The method of the request this message answers, when the recorder could
   * pair them. Absent for a notification, for a message whose id matched no
   * request in its exchange, and for anything observed without a request.
   */
  requestMethod?: string;
  /** The id carried by the message itself, for the failure report. */
  id?: ObservedRequestId;
  /**
   * Whether the REQUEST this message answers carried a determinable JSON-RPC
   * id. False for a body that did not parse as JSON, or that parsed without an
   * `id` member.
   *
   * Load-bearing for one narrow case: JSON-RPC 2.0 says an error response's id
   * "MUST be the same as the value of the id member in the Request Object" but
   * that "if there was an error in detecting the id … it MUST be Null". The
   * MCP schemas type `RequestId` as `["string","integer"]` and do not model
   * that null, so a server answering a deliberately malformed frame CORRECTLY
   * would otherwise be reported as violating the schema. Knowing whether the
   * id was detectable is what separates "answered a garbage frame properly"
   * from "dropped an id it had".
   */
  requestIdDeterminable?: boolean;
  /**
   * Set when the message paired with its request only after comparing ids
   * ACROSS types — the request sent `1` and the response echoed `"1"`, or the
   * reverse. Correlation still succeeds (see {@link sameId}), but the echo is
   * wrong: "the response MUST contain the same ID as the request", and `1` and
   * `"1"` are different JSON values. Reported by the wire check so a loose
   * pairing cannot silently absorb a real defect.
   */
  idEchoMismatch?: { sent: string | number; echoed: string | number };
  /**
   * Set when the request this message answers declared the tasks extension in
   * its `_meta` client capabilities. On 2026-07-28 only such a `tools/call`
   * may be answered with `resultType: "task"` (tasks.md:61).
   */
  requestDeclaresTasks?: true;
  /**
   * The `MCP-Protocol-Version` header of the request this message answers.
   * Only a result to a 2026-07-28 request must carry `resultType`.
   */
  requestProtocolVersion?: string;
  /**
   * Set when the message carries a non-null id that is not the id of the
   * request it came back to, including an id on the answer to a frame that
   * had none (a notification). Such a response cannot be tied to the request
   * it answers. A `null` id is left alone: JSON-RPC answers with it when the
   * request id could not be detected.
   */
  unmatchedId?: true;
  /**
   * Set when the message came on an SSE stream answering a POST: the method
   * and `MCP-Protocol-Version` header of that POST. On 2026-07-28 such a
   * stream may not carry a server request.
   */
  sseStream?: SseStreamOrigin;
  /** Human-readable provenance, e.g. `POST tools/list`. Never a verdict. */
  origin: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Whether a request's `_meta` client capabilities declare the tasks extension. */
function declaresTasks(request: Record<string, unknown> | undefined): boolean {
  const meta = asRecord(asRecord(request?.params)?._meta);
  const extensions = asRecord(asRecord(meta?.[CLIENT_CAPABILITIES_META_KEY])?.extensions);
  return extensions !== undefined && MCP_TASKS_EXTENSION_ID in extensions;
}

/**
 * An HTTP error answer to GET or DELETE whose body is not JSON-RPC. Those
 * requests carry no JSON-RPC message, and the spec sets no rule for the body
 * of their error answer ("The server MAY respond to this request with HTTP 405
 * Method Not Allowed", 2025-11-25 transports.mdx:219), so a `{"detail": ...}`
 * there is not a message to grade (catalog 44.P5). A body that says it is
 * JSON-RPC is still graded.
 */
function isNonJsonRpcErrorBody(exchange: RawExchange): boolean {
  const { request, response } = exchange;
  if (request.method !== "GET" && request.method !== "DELETE") return false;
  if (response.status >= 200 && response.status < 300) return false;
  if (response.sse) return false;
  const body = asRecord(response.json);
  return body === undefined || !("jsonrpc" in body);
}

/** Every JSON-RPC message an exchange's response carried, JSON body or SSE. */
function responseMessages(exchange: RawExchange): unknown[] {
  const { response } = exchange;
  if (isNonJsonRpcErrorBody(exchange)) return [];
  if (response.sse) {
    return response.sse
      .filter((event) => event.terminated)
      .map((event) => event.json)
      .filter((json): json is unknown => json !== undefined);
  }
  return response.json === undefined ? [] : [response.json];
}

/**
 * Ids compare by VALUE across types on purpose: JSON-RPC lets a server echo
 * `1` as `"1"`, and refusing to pair those would silently downgrade a
 * method-specific validation to the vacuous generic one — the check would go
 * quiet against exactly the servers that are loosest with the wire.
 */
function sameId(a: ObservedRequestId, b: ObservedRequestId): boolean {
  if (a === undefined || b === undefined) return false;
  // `null` means the id could not be DETECTED, not that it equals anything.
  // Two undeterminable ids are not evidence of one exchange, so treating
  // `null === null` as a match would attach a request's method to a response
  // that may answer something else entirely — and this correlation is the
  // load-bearing half of the wire check.
  if (a === null || b === null) return false;
  return String(a) === String(b);
}

/**
 * The echo the spec actually requires: same value, same type. `sameId` is
 * deliberately looser so correlation survives a sloppy server; this is what
 * decides whether that looseness hid a defect.
 */
function idEchoMismatchOf(
  sent: ObservedRequestId,
  echoed: ObservedRequestId,
): ObservedWireMessage["idEchoMismatch"] {
  if (sent === undefined || echoed === undefined) return undefined;
  if (sent === null || echoed === null) return undefined;
  if (sent === echoed) return undefined;
  return { sent, echoed };
}

/** March 2025 also allows a batch of messages. */
function isRpcPayload(value: unknown): boolean {
  return Array.isArray(value)
    ? value.some((item) => asRecord(item)?.jsonrpc === "2.0")
    : asRecord(value)?.jsonrpc === "2.0";
}

export class WireObservationRecorder {
  // A live stream updates the same flag as more chunks arrive.
  private readonly encodings = new Map<{ invalid: boolean }, string>();

  get invalidUtf8On(): string | undefined {
    for (const [utf8, method] of this.encodings) {
      if (utf8.invalid) return method;
    }
    return undefined;
  }

  private sawEncodedMessage = false;

  get hasUtf8Reply(): boolean {
    return this.sawEncodedMessage;
  }

  // A JSON-RPC error is still a message, even on HTTP 401. An HTML login
  // page is not. Live streams can gain frames after the headers arrive.
  recordEncoding(
    method: string,
    response: {
      utf8?: { invalid: boolean };
      json?: unknown;
      sse?: readonly RawSseEvent[];
      status: number;
      headers?: Record<string, string>;
    }
  ): void {
    const { utf8, json, sse, status, headers } = response;
    if (!utf8) return;
    const isMessage = isRpcPayload(json) || sse?.some((event) => isRpcPayload(event.json));
    if (isMessage) this.sawEncodedMessage = true;
    const jsonBody =
      headers?.["content-type"]?.split(";")[0]?.trim().toLowerCase() ===
      "application/json";
    if (isMessage || (status >= 200 && status < 300 && (jsonBody || sse))) {
      this.encodings.set(utf8, method);
    }
  }

  private readonly entries: ObservedWireMessage[] = [];
  private readonly streams: SseStreamOrigin[] = [];
  private readonly liveStreams = new WeakMap<
    RawExchange,
    { sseStream: SseStreamOrigin; origin?: string }
  >();

  /** First response with a session header. Keep the method, never the ID itself. */
  sessionIdObservedOn?: string;

  recordResponseHeaders(method: string, headers: Record<string, string>): void {
    if (headers["mcp-session-id"] !== undefined) {
      this.sessionIdObservedOn ??= method;
    }
  }

  /**
   * Record one bounded request/response exchange. The request side is read for
   * correlation only — the check judges what the SERVER sent, never what we
   * sent it.
   */
  recordExchange(exchange: RawExchange, origin?: string): void {
    const request = asRecord(exchange.request.json);
    const requestMethod =
      typeof request?.method === "string" ? request.method : undefined;
    this.recordEncoding(requestMethod ?? exchange.request.method, exchange.response);
    this.recordResponseHeaders(requestMethod ?? exchange.request.method, exchange.response.headers);
    const requestId = request?.id as ObservedRequestId;
    const sseStream: SseStreamOrigin | undefined =
      exchange.request.method === "POST" && exchange.response.sse
        ? {
            requestMethod,
            requestId,
            protocolVersion: exchange.request.headers["mcp-protocol-version"],
          }
        : undefined;
    if (sseStream) {
      this.streams.push(sseStream);
      this.liveStreams.set(exchange, { sseStream, origin });
    }
    this.recordMessages(exchange, responseMessages(exchange), sseStream, origin);
  }

  /** A frame read off an SSE answer after its exchange was recorded. */
  recordSseFrame(exchange: RawExchange, frame: RawSseEvent): void {
    const live = this.liveStreams.get(exchange);
    if (exchange.response.utf8 && isRpcPayload(frame.json)) {
      this.sawEncodedMessage = true;
      this.encodings.set(
        exchange.response.utf8,
        live?.sseStream.requestMethod ?? exchange.request.method
      );
    }
    if (!live || frame.json === undefined) return;
    this.recordMessages(exchange, [frame.json], live.sseStream, live.origin);
  }

  private recordMessages(
    exchange: RawExchange,
    messages: readonly unknown[],
    sseStream: SseStreamOrigin | undefined,
    origin: string | undefined
  ): void {
    const request = asRecord(exchange.request.json);
    const requestMethod =
      typeof request?.method === "string" ? request.method : undefined;
    const requestId = request?.id as ObservedRequestId;
    // A body that did not parse, or parsed without an `id`, gives the server
    // nothing to echo. `null` counts as undeterminable too: it is what a
    // client sends when it has no id to state.
    const requestIdDeterminable =
      request !== undefined && requestId !== undefined && requestId !== null;
    const label =
      origin ??
      `${exchange.request.method} ${requestMethod ?? exchange.request.url}`;

    for (const message of messages) {
      const record = asRecord(message);
      const id = record?.id as ObservedRequestId;
      this.entries.push({
        message,
        requestIdDeterminable,
        // A message with no `id` member is a notification: it answers nothing,
        // so attaching the exchange's request method would make the validator
        // grade it as that method's RESULT.
        ...(record !== undefined &&
        "id" in record &&
        sameId(id, requestId) &&
        requestMethod !== undefined
          ? { requestMethod }
          : {}),
        ...(record !== undefined &&
        "id" in record &&
        sameId(id, requestId) &&
        declaresTasks(request)
          ? { requestDeclaresTasks: true as const }
          : {}),
        ...(record !== undefined &&
        "id" in record &&
        sameId(id, requestId) &&
        exchange.request.headers["mcp-protocol-version"] !== undefined
          ? {
              requestProtocolVersion:
                exchange.request.headers["mcp-protocol-version"],
            }
          : {}),
        ...(record !== undefined && "id" in record ? { id } : {}),
        ...(record !== undefined &&
        "id" in record &&
        id !== null &&
        !sameId(id, requestId)
          ? { unmatchedId: true as const }
          : {}),
        ...(record !== undefined && "id" in record && sameId(id, requestId)
          ? (() => {
              const mismatch = idEchoMismatchOf(requestId, id);
              return mismatch ? { idEchoMismatch: mismatch } : {};
            })()
          : {}),
        ...(sseStream ? { sseStream } : {}),
        origin: label,
      });
    }
  }

  /**
   * Record messages read off a long-lived stream, which `recordExchange`
   * cannot cover: the capturing fetch reads a body to completion, and a
   * `subscriptions/listen` body legitimately never ends.
   */
  recordStreamMessages(
    messages: readonly unknown[],
    options: {
      origin: string;
      requestMethod?: string;
      requestId?: ObservedRequestId;
      sseStream?: SseStreamOrigin;
    },
  ): void {
    for (const message of messages) {
      const record = asRecord(message);
      const id = record?.id as ObservedRequestId;
      this.entries.push({
        message,
        // A stream is only opened by a request the probe itself framed, so its
        // id was always determinable.
        requestIdDeterminable:
          options.requestId !== undefined && options.requestId !== null,
        ...(record !== undefined &&
        "id" in record &&
        sameId(id, options.requestId) &&
        options.requestMethod !== undefined
          ? { requestMethod: options.requestMethod }
          : {}),
        ...(record !== undefined && "id" in record ? { id } : {}),
        ...(record !== undefined &&
        "id" in record &&
        id !== null &&
        !sameId(id, options.requestId)
          ? { unmatchedId: true as const }
          : {}),
        ...(record !== undefined &&
        "id" in record &&
        sameId(id, options.requestId)
          ? (() => {
              const mismatch = idEchoMismatchOf(options.requestId, id);
              return mismatch ? { idEchoMismatch: mismatch } : {};
            })()
          : {}),
        ...(options.sseStream ? { sseStream: options.sseStream } : {}),
        origin: options.origin,
      });
    }
  }

  get observations(): readonly ObservedWireMessage[] {
    return this.entries;
  }

  /** Every SSE answer to a POST, recorded even when it closed before any frame. */
  get sseStreams(): readonly SseStreamOrigin[] {
    return this.streams;
  }

  get size(): number {
    return this.entries.length;
  }
}
