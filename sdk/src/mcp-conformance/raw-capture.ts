/**
 * Raw wire capture for MCP integration and conformance assertions.
 *
 * The migration plan (mcp-2026-final-phasing.md §18.4) requires wire-compliance
 * assertions to inspect frames BEFORE any SDK normalization: the v2 client
 * consumes and hides wire-only members (`resultType`, the `_meta` envelope,
 * `ttlMs`/`cacheScope` cache hints), so "the object the client returned" is not
 * evidence that the server put a field on the wire. This helper wraps a `fetch`
 * and records each exchange verbatim — request line, headers, raw body text,
 * parsed-but-unnormalized JSON, and SSE event frames — while teeing the response
 * so the real consumer is unaffected.
 *
 * Scope: bounded request/response exchanges and bounded SSE streams (the shape
 * conformance drives). It buffers the full response body to capture it, so it is
 * NOT suitable for wrapping a long-lived `subscriptions/listen` stream — capture
 * those at a different seam.
 *
 * Phase 7 §15.5 promoted this out of test support into the conformance
 * package: it is the ONE capture/SSE-parsing primitive in the repo. The
 * conformance raw checks (see `raw-http.ts`) drive hostile framing through it,
 * and `tests/support/raw-capture.ts` is now a thin re-export for tests.
 */

/** Fetch-compatible callable. The wrapped fetch is assignable to `typeof fetch`. */
export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export interface RawSseEvent {
  /** `event:` field, if present. */
  event?: string;
  /** Concatenated `data:` lines (newline-joined), verbatim. */
  data: string;
  /** `id:` field, if present. */
  id?: string;
  /** Parsed `data` payload when it is a single JSON document, else undefined. */
  json?: unknown;
  /**
   * Whether the frame was closed by a blank-line delimiter. A truncated tail
   * (connection cut mid-frame) parses into a frame with `terminated: false`;
   * callers judging stream health must not count it as a delivered event.
   */
  terminated: boolean;
}

export function sseMessagePayloads(
  event: RawSseEvent,
  protocolVersion: string | undefined
): readonly unknown[] {
  if (!event.terminated || (event.event && event.event !== "message")) {
    return [];
  }
  return protocolVersion === "2025-03-26" &&
    Array.isArray(event.json) &&
    event.json.length > 0
    ? event.json
    : [event.json];
}

export interface RawRequest {
  method: string;
  url: string;
  /** Header names lowercased (per the Fetch `Headers` iteration contract). */
  headers: Record<string, string>;
  bodyText: string;
  /** Parsed request body when JSON, else undefined. */
  json?: unknown;
}

export interface RawResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Updated as a live SSE body is consumed. Never retain the bytes. */
  utf8?: { invalid: boolean };
  /** Full response body as text ("" for a body-less response). */
  bodyText: string;
  /** Parsed body when the payload is a single JSON document, else undefined. */
  json?: unknown;
  /** Parsed SSE frames when `content-type` is `text/event-stream`. */
  sse?: RawSseEvent[];
  /**
   * Set when the body could not be read to completion (a mid-stream error).
   * Status and headers are still captured verbatim — the server DID answer —
   * so a check can separate "request accepted" from "body delivered".
   */
  bodyError?: string;
}

export interface RawExchange {
  request: RawRequest;
  response: RawResponse;
}

export interface CapturingFetch {
  /** Drop-in `fetch` that records every exchange into `exchanges`. */
  fetch: FetchLike;
  /** Exchanges in call order. */
  exchanges: RawExchange[];
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Parse a Server-Sent Events body into its frames without normalizing. Frames
 * are separated by a blank line; within a frame, `event:`/`data:`/`id:` fields
 * accumulate and lines beginning with `:` are comments (ignored). Multiple
 * `data:` lines join with a newline, per the SSE spec.
 */
export function parseSseEvents(body: string): RawSseEvent[] {
  const events: RawSseEvent[] = [];
  // Frames are delimited by a blank line. A line ends with CRLF, LF or a
  // bare CR, per the SSE spec; normalize all three first.
  const normalized = body.replace(/\r\n?/g, "\n");
  const endsWithDelimiter = /\n\n$/.test(normalized);
  const frames = normalized.split(/\n\n+/);
  for (const [index, frame] of frames.entries()) {
    if (!frame.trim()) continue;
    let event: string | undefined;
    let id: string | undefined;
    const dataLines: string[] = [];
    let sawField = false;
    for (const line of frame.split("\n")) {
      if (line.startsWith(":")) continue; // comment
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      // A single leading space after the colon is stripped, per spec.
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      switch (field) {
        case "event":
          event = value;
          sawField = true;
          break;
        case "data":
          dataLines.push(value);
          sawField = true;
          break;
        case "id":
          id = value;
          sawField = true;
          break;
        default:
          break;
      }
    }
    if (!sawField) continue;
    const data = dataLines.join("\n");
    const parsed = data ? tryJson(data) : undefined;
    events.push({
      event,
      id,
      data,
      json: parsed,
      terminated: index < frames.length - 1 || endsWithDelimiter,
    });
  }
  return events;
}

/**
 * Complete SSE frames sitting in `buffer`, plus the unconsumed remainder. For
 * a reader that consumes a stream as it arrives: a frame only counts once its
 * blank-line delimiter has arrived.
 *
 * A trailing CR ends its line now, so a CR-only stream held open after an
 * event still yields it. When that CR is left in `rest` it stays a CR, so an
 * LF in the next chunk joins it as one CRLF line break.
 */
export function drainFrames(buffer: string): {
  frames: RawSseEvent[];
  rest: string;
} {
  const normalized = buffer.replace(/\r\n?/g, "\n");
  const lastDelimiter = normalized.lastIndexOf("\n\n");
  const complete =
    lastDelimiter === -1 ? "" : normalized.slice(0, lastDelimiter + 2);
  let rest = normalized.slice(complete.length);
  if (buffer.endsWith("\r") && rest) rest = `${rest.slice(0, -1)}\r`;
  return { frames: complete ? parseSseEvents(complete) : [], rest };
}

/**
 * The reconnection time a stream asked for with the SSE `retry:` field, in
 * milliseconds: the last valid one, or undefined when there is none. The SSE
 * standard ignores a value that is not all ASCII digits.
 *
 * Read off the raw text rather than added to {@link parseSseEvents}: a frame
 * that holds only `retry:` dispatches no event, and keeping the parser as it
 * is keeps every check's frame count as it is. A line counts only once its
 * line break has arrived, as in the SSE parser: the last piece of a stream
 * that broke mid-line is not a field yet.
 */
export function sseRetryMs(bodyText: string): number | undefined {
  let retry: number | undefined;
  const lines = bodyText.replace(/\r\n?/g, "\n").split("\n");
  for (const line of lines.slice(0, -1)) {
    if (!line.startsWith("retry:")) continue;
    const value = line.slice("retry:".length).replace(/^ /, "");
    if (/^\d+$/.test(value)) retry = Number(value);
  }
  return retry;
}

async function captureRequest(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<RawRequest> {
  const isRequest = typeof Request !== "undefined" && input instanceof Request;
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : (input as Request).url;
  const method = (
    init?.method ?? (isRequest ? (input as Request).method : "GET")
  ).toUpperCase();

  const headers = new Headers(
    isRequest ? (input as Request).headers : undefined
  );
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }

  let bodyText = "";
  if (typeof init?.body === "string") {
    bodyText = init.body;
  } else if (init?.body == null && isRequest) {
    try {
      bodyText = await (input as Request).clone().text();
    } catch {
      bodyText = "";
    }
  }

  const request: RawRequest = {
    method,
    url,
    headers: headersToObject(headers),
    bodyText,
  };
  const parsed = bodyText ? tryJson(bodyText) : undefined;
  if (parsed !== undefined) request.json = parsed;
  return request;
}

/** A response body as the raw checks read it: one JSON document, or SSE frames. */
export interface DecodedBody {
  /** Parsed body when it is a single JSON document. */
  json?: unknown;
  /** Parsed SSE frames when the content type is `text/event-stream`. */
  sse?: RawSseEvent[];
}

/**
 * Whether a `Content-Type` names an event stream. Media types are compared
 * without regard to case, so `Text/Event-Stream` is one too.
 */
export function isEventStream(contentType: string): boolean {
  return contentType.toLowerCase().includes("text/event-stream");
}

/**
 * Decode a response body from its content type and text. The ONE place that
 * decides "SSE frames or a JSON document", so a check that reads a body it
 * fetched some other way (the host-header probes use `node:http`) reads it
 * exactly as the capture does.
 */
export function decodeResponseBody(
  contentType: string,
  bodyText: string
): DecodedBody {
  if (isEventStream(contentType)) {
    return { sse: parseSseEvents(bodyText) };
  }
  const parsed = bodyText ? tryJson(bodyText) : undefined;
  return parsed === undefined ? {} : { json: parsed };
}

// The normal decoder replaces bad bytes with U+FFFD, which is also valid
// text. Check the original chunks separately, including a partial final code
// point only on a clean EOF. Never change the bytes delivered to the client.
export function validateStream(utf8: {
  invalid: boolean;
}): TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  function read(chunk?: Uint8Array) {
    if (utf8.invalid) return;
    try {
      decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      utf8.invalid = true;
    }
  }
  return new TransformStream({
    transform(chunk, controller) {
      read(chunk);
      controller.enqueue(chunk);
    },
    flush() {
      read();
    },
  });
}

async function captureSseBody(
  body: NonNullable<Response["body"]>,
  signal?: AbortSignal,
  stopOnFrame?: (frame: RawSseEvent) => boolean
): Promise<Pick<RawResponse, "bodyText" | "bodyError" | "sse" | "utf8">> {
  const utf8 = { invalid: false };
  const reader = body
    .pipeThrough(validateStream(utf8))
    .pipeThrough(new TextDecoderStream(), { signal })
    .getReader();
  const sse: RawSseEvent[] = [];
  let bodyText = "";
  let buffer = "";
  let bodyError: string | undefined;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bodyText += value;
      const { frames, rest } = drainFrames(buffer + value);
      sse.push(...frames);
      buffer = rest;
      if (stopOnFrame && frames.some(stopOnFrame)) {
        await reader.cancel();
        break;
      }
    }
  } catch (error) {
    bodyError = error instanceof Error ? error.message : String(error);
  } finally {
    reader.releaseLock();
  }
  // Keep the incomplete tail as evidence, but it was never delivered as an event.
  sse.push(...parseSseEvents(buffer));
  return {
    bodyText,
    sse,
    utf8,
    ...(bodyError === undefined ? {} : { bodyError }),
  };
}

interface CaptureOptions {
  /**
   * Record only the SSE headers when the consumer owns the stream and the
   * server decides when it ends. Waiting for the body would block the consumer.
   */
  skipStreamBodies?: boolean;
  /**
   * Read the SSE body itself rather than a clone. Only for raw probes that do
   * not read the returned response body. A predicate stops at a complete frame.
   */
  consumeSseBody?: boolean | ((frame: RawSseEvent) => boolean);
  /**
   * With `skipStreamBodies`: report each complete SSE frame as the consumer
   * reads it, so a stream the server holds open is still observed.
   */
  onStreamFrame?: (exchange: RawExchange, frame: RawSseEvent) => void;
}

/** Pass the bytes through untouched, reporting each complete frame. */
function sseFrameTap(
  onFrame: (frame: RawSseEvent) => void
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      const { frames, rest } = drainFrames(
        buffer + decoder.decode(chunk, { stream: true })
      );
      buffer = rest;
      for (const frame of frames) onFrame(frame);
    },
  });
}

/** Keep normal replacement decoding for other checks when validation fails. */
export function decodeUtf8(
  bytes: ArrayBuffer,
  utf8: { invalid: boolean }
): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    utf8.invalid = true;
    return new TextDecoder().decode(bytes);
  }
}

async function captureResponse(
  response: Response,
  options: CaptureOptions,
  signal?: AbortSignal
): Promise<RawResponse> {
  const contentType = response.headers.get("content-type") ?? "";

  // An event-stream the caller does not own the lifetime of must not be read:
  // `clone.text()` resolves only when the stream ENDS, and a server is entitled
  // to hold one open for the life of the connection. Record the head and let
  // the real consumer have the stream.
  if (options.skipStreamBodies && isEventStream(contentType)) {
    return {
      status: response.status,
      statusText: response.statusText,
      headers: headersToObject(response.headers),
      bodyText: "",
      bodyError:
        "body not captured: an event-stream may stay open for the life of the connection",
    };
  }

  // Read an event-stream frame by frame, so the frames already read survive a
  // read that aborts (a server holding the stream open awaiting a reply).
  // A clone keeps the original body intact for the real consumer.
  if (isEventStream(contentType) && response.body) {
    const body = options.consumeSseBody ? response.body : response.clone().body;
    const stopOnFrame =
      typeof options.consumeSseBody === "function"
        ? options.consumeSseBody
        : undefined;
    if (body) {
      return {
        status: response.status,
        statusText: response.statusText,
        headers: headersToObject(response.headers),
        ...(await captureSseBody(body, signal, stopOnFrame)),
      };
    }
  }

  const clone = response.clone();
  const utf8 = { invalid: false };
  // Keep the status line even when the body cannot be read to completion.
  let bodyText = "";
  let bodyError: string | undefined;
  try {
    bodyText = decodeUtf8(await clone.arrayBuffer(), utf8);
  } catch (error) {
    bodyError = error instanceof Error ? error.message : String(error);
  }
  const raw: RawResponse = {
    status: response.status,
    statusText: response.statusText,
    headers: headersToObject(response.headers),
    bodyText,
    utf8,
  };
  if (bodyError !== undefined) raw.bodyError = bodyError;
  const decoded = decodeResponseBody(contentType, bodyText);
  if (decoded.sse !== undefined) raw.sse = decoded.sse;
  if (decoded.json !== undefined) raw.json = decoded.json;
  return raw;
}

/**
 * Wrap a fetch so every exchange is recorded verbatim into `exchanges`. The
 * returned `fetch` is a drop-in replacement (pass it to an SDK transport's
 * `fetch` option) unless a raw probe opts in to consuming the SSE body.
 */
export function createCapturingFetch(
  underlying: FetchLike = fetch,
  options: CaptureOptions = {}
): CapturingFetch {
  const exchanges: RawExchange[] = [];
  const wrapped: FetchLike = async (input, init) => {
    const request = await captureRequest(input, init);
    const response = await underlying(input, init);
    const captured = await captureResponse(
      response,
      options,
      init?.signal ?? undefined
    );
    const exchange: RawExchange = { request, response: captured };
    exchanges.push(exchange);
    const onFrame = options.onStreamFrame;
    if (
      !onFrame ||
      !options.skipStreamBodies ||
      !response.body ||
      !isEventStream(response.headers.get("content-type") ?? "")
    ) {
      return response;
    }
    const sse: RawSseEvent[] = [];
    captured.sse = sse;
    const utf8 = { invalid: false };
    captured.utf8 = utf8;
    const tapped = response.body.pipeThrough(validateStream(utf8)).pipeThrough(
      sseFrameTap((frame) => {
        sse.push(frame);
        onFrame(exchange, frame);
      })
    );
    return new Response(tapped, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
  return { fetch: wrapped, exchanges };
}

/**
 * Read a nested field off an unnormalized JSON value. Returns undefined if any
 * segment is absent.
 *
 * `path` is a dot-path string for the common case, OR an explicit key array —
 * use the array form for MCP `_meta` keys, whose names themselves contain dots
 * (e.g. `["result", "_meta", "io.modelcontextprotocol/serverInfo"]`), which a
 * dot-split cannot address.
 */
export function getWireField(
  value: unknown,
  path: string | readonly string[]
): unknown {
  const keys = typeof path === "string" ? path.split(".") : path;
  return keys.reduce<unknown>((acc, key) => {
    if (acc == null || typeof acc !== "object") return undefined;
    return (acc as Record<string, unknown>)[key];
  }, value);
}

/** Whether a field is present (and not undefined). See {@link getWireField} for `path`. */
export function hasWireField(
  value: unknown,
  path: string | readonly string[]
): boolean {
  return getWireField(value, path) !== undefined;
}

const REDACTED = "<redacted>";
const SENSITIVE_HEADER_PREFIXES = ["authorization", "cookie", "set-cookie"];

/**
 * A copy of captured headers safe to log: secret-bearing headers are redacted.
 * The raw {@link RawExchange} is never mutated — capture keeps the true values
 * for assertions; only this log view is scrubbed.
 */
export function redactHeadersForLog(
  headers: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key] = SENSITIVE_HEADER_PREFIXES.some((p) =>
      key.toLowerCase().startsWith(p)
    )
      ? REDACTED
      : value;
  }
  return out;
}
