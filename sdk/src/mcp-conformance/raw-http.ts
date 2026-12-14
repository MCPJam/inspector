import { withAbortSignalFetch } from "../abort-signal.js";
/**
 * The single raw-HTTP harness the conformance raw checks drive (Phase 7 §15.5).
 *
 * Every raw check builds its request here and reads the wire back through
 * {@link createCapturingFetch} — status, response headers, verbatim body text,
 * parsed JSON, and parsed SSE frames all come off the SAME capture primitive
 * that `tests/support/raw-capture.ts` re-exports. There is deliberately no
 * second path: an ad-hoc `ctx.fetchFn(...)` + hand-rolled body parse in a check
 * is how the two tracks drift apart.
 *
 * The harness NEVER negotiates and NEVER repairs. It does not run an
 * `initialize` prelude, does not add a protocol-version header of its own, and
 * does not retry: a check that wants any of that asks for it explicitly (see
 * {@link modernEnvelope} / {@link modernHeaders}, which a check opts into, and
 * {@link resumePolledStream}, which calls back for an answer a 2025 server
 * handed to polling). That
 * is what makes it usable for hostile framing — the whole point of the raw
 * track is to send exactly the bytes the check intends, including the wrong
 * ones.
 */

// The reserved `_meta` key names come from the official package rather than
// being retyped here: a hand-copied key that drifts from upstream turns every
// modern probe into a silent false failure (the server sees an unrecognized
// key, not the envelope the check meant to send).
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  LOG_LEVEL_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/client";
import {
  buildMcpParamHeaders,
  encodeMcpHeaderValue,
  scanXMcpHeaderDeclarations,
} from "../mcp-client-manager/mcp-header-mirror.js";
import type { RawHttpCheckContext } from "./types.js";
import {
  createCapturingFetch,
  sseMessagePayloads,
  type RawExchange,
  type RawSseEvent,
  type DecodedBody,
} from "./raw-capture.js";
import {
  pollingOutcome,
  resumePolledStream,
  unreadPolledAnswerMessage,
  type PolledStreamResume,
} from "./raw-poll-resume.js";

export {
  pollingOutcome,
  resumePolledStream,
  unreadPolledAnswerMessage,
  type PolledStreamResume,
};

export {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  LOG_LEVEL_META_KEY,
  PROTOCOL_VERSION_META_KEY,
};

/** Identity the conformance harness presents to the server under test. */
export const CONFORMANCE_CLIENT_INFO = {
  name: "mcpjam-sdk-conformance",
  version: "1.0.0",
} as const;

/** Protocol version a legacy raw probe pins when the run left it unset. */
export const DEFAULT_LEGACY_PROTOCOL_VERSION = "2025-11-25";

/**
 * Page cap for a raw `tools/list` walk.
 *
 * Matches the official client's default `listMaxPages`, so a server that
 * paginates within what a real client would read is covered in full and one
 * that never stops handing out cursors cannot hang the run.
 *
 * Shared rather than defined per caller: every check that walks the full
 * listing reads the same cap, and two independent `64`s that must agree is
 * exactly the kind of pair that drifts.
 */
export const MAX_TOOLS_LIST_PAGES = 64;

/** Why a {@link walkToolsList} walk stopped. Only `complete` covered every tool. */
export type ToolsListWalkTermination =
  "complete" | "repeated-cursor" | "page-cap";

export type ToolsListWalk = {
  /** Every tool entry read, in page order. Non-object entries are dropped. */
  tools: Array<Record<string, unknown>>;
  termination: ToolsListWalkTermination;
  pagesRead: number;
  /** True when a page came back without a `tools` array (malformed response). */
  malformedPage: boolean;
  /** HTTP status of the page that failed to return a tools array. */
  failedPageStatus?: number;
};

/**
 * Walk a raw `tools/list` to the end, bounded and cycle-safe.
 *
 * Shared by every check that scans the full listing: two copies of a paginated
 * walk is two places for a cursor bug to live. The caller decides what a
 * truncated walk MEANS — a check cannot claim a pass over tools it never
 * read — so the reason is returned, not judged here.
 *
 * Cycles are detected against every cursor already issued, not just the
 * previous one: a server that alternates `A → B → A` never repeats
 * back-to-back, so a one-step comparison would re-read the same pages until the
 * cap and report the same offending tool dozens of times.
 *
 * THIS IS THE ONE PLACE THAT COMPARES CURSOR VALUES, and it is deliberate.
 * Everywhere else in the codebase a repeated cursor is followed like any other,
 * because MCP 2026-07-28 `server/utilities/pagination` forbids a client from
 * making determinations on a cursor's value and a server may legally reissue a
 * constant token (`""` included) for every page. Here the point is not to
 * consume the listing but to CHARACTERIZE the server: the repeat is recorded as
 * its own terminal state and surfaced to the operator. It is never treated as
 * the end of a complete listing — `repeated-cursor` is not `complete`, and
 * callers turn it into a "could not run" skip, never a failure — so no check
 * passes or fails on the strength of this comparison.
 */
export async function walkToolsList(options: {
  /** First JSON-RPC id; incremented per page. */
  startId: number;
  /** Per-page request, so callers keep their own probe/observation wrapper. */
  request: (params: {
    id: number;
    cursor: string | undefined;
  }) => Promise<RawHttpResult>;
}): Promise<ToolsListWalk> {
  const tools: Array<Record<string, unknown>> = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let id = options.startId;
  let pagesRead = 0;
  let termination: ToolsListWalkTermination = "page-cap";
  let malformedPage = false;

  for (let page = 0; page < MAX_TOOLS_LIST_PAGES; page += 1) {
    pagesRead = page + 1;
    const result = await options.request({ id: id++, cursor });
    const payload = jsonRpcResult(result);
    const pageTools = payload?.tools;
    if (!Array.isArray(pageTools)) {
      return {
        tools,
        termination,
        pagesRead,
        malformedPage: true,
        failedPageStatus: result.status,
      };
    }
    for (const entry of pageTools) {
      // Entries come off the wire and can be anything; a non-object one is
      // dropped rather than crashing every caller that reads `.name`.
      if (
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry)
      ) {
        tools.push(entry as Record<string, unknown>);
      }
    }

    const next = payload?.nextCursor;
    // Only ABSENT means "that was the last page". Two things are deliberately
    // NOT endings:
    //   - An EMPTY STRING. MCP 2026-07-28 `server/utilities/pagination` makes
    //     it explicit: clients "MUST NOT" make any determination from a
    //     cursor's value beyond whether a non-null one was provided, and "an
    //     empty string is a valid cursor and thus MUST NOT be treated as the
    //     end of results". `""` is fed back verbatim like any other token; a
    //     server that keeps answering `""` trips the repeated-cursor guard
    //     below on the second occurrence instead of spinning.
    //   - A NON-STRING `nextCursor`, which is a malformed response. Folding
    //     that into "complete" would let a check certify a listing it stopped
    //     reading early.
    if (next === undefined || next === null) {
      termination = "complete";
      break;
    }
    if (typeof next !== "string") {
      malformedPage = true;
      break;
    }
    if (seenCursors.has(next)) {
      termination = "repeated-cursor";
      break;
    }
    seenCursors.add(next);
    cursor = next;
  }

  return { tools, termination, pagesRead, malformedPage };
}

export interface RawHttpRequestOptions {
  /** Absolute URL. Defaults to the run's `serverUrl`. */
  url?: string;
  /** HTTP method. Defaults to `POST`. */
  method?: string;
  /**
   * Probe-owned headers. Applied with `Headers.set` AFTER the base headers, so
   * they win by case-insensitive name instead of by object-key order (a plain
   * spread lets a caller's `customHeaders` case-variant concatenate into a
   * probe pin and turn an honest probe into a false failure).
   */
  headers?: Record<string, string>;
  /**
   * Include the run's `customHeaders` + bearer auth. Default `true`. Set
   * `false` for a deliberately unauthenticated / unadorned probe.
   */
  includeBaseHeaders?: boolean;
  /** JSON body; serialized with `JSON.stringify`. Ignored when `rawBody` is set. */
  body?: unknown;
  /** Verbatim request body — for malformed-payload probes. Wins over `body`. */
  rawBody?: string;
  /** Per-request timeout. Defaults to the run's `checkTimeout`. */
  timeoutMs?: number;
  /** Observe SSE through the deadline or until a predicate matches a complete frame. */
  observeSse?: boolean | ((frame: RawSseEvent) => boolean);
  /**
   * Decoding policy for the response body.
   *   - `"auto"` (default): parse JSON when the payload is a single JSON
   *     document, parse SSE frames when `content-type` is `text/event-stream`.
   *   - `"text"`: capture the bytes only; `json`/`sse` stay undefined even if
   *     the payload would parse. Use when the check asserts the exact body.
   */
  decode?: "auto" | "text";
  /**
   * Whether this exchange enters the run-wide wire record. Default `true`.
   *
   * Set `false` for a request that is NOT JSON-RPC. Discovery fetches the
   * OAuth metadata documents over plain HTTP through this same helper, and
   * recording them fed two ordinary JSON bodies to `wire-schema-valid`, which
   * graded them against `JSONRPCMessage` and reported every server as missing
   * `id` and `jsonrpc` — a false violation on 100% of targets, including
   * servers with no other finding.
   *
   * DELIBERATELY AN OPT-OUT AT THE CALL SITE, not a shape test on the body.
   * "Recorded unless it says otherwise" is what makes the seam below cover
   * every raw check by construction, including ones written later. And a
   * filter on "did the request parse as JSON-RPC" would be actively wrong:
   * several checks send malformed frames ON PURPOSE, and the recorder tracks
   * `requestIdDeterminable` precisely so those responses can be graded — such
   * a filter would silently drop the traffic that machinery exists for. Only
   * the caller that knows it is not speaking JSON-RPC can say so.
   *
   * The one JSON-RPC exception: a request refused on purpose for a header,
   * whose own check grades only the HTTP status the rule asks for
   * (`protocol-version-header-invalid-rejected`).
   */
  record?: boolean;
}

export interface RawHttpResult {
  status: number;
  statusText: string;
  /** Response headers, names lowercased. */
  headers: Record<string, string>;
  /** Verbatim response body (partial when `bodyError` is set). */
  bodyText: string;
  /**
   * Why the body could not be read to completion, if it could not. The status
   * line is still authoritative: a check can assert the server ACCEPTED the
   * request while separately reporting that the stream broke.
   */
  bodyError?: string;
  /** The probe reached its own deadline while observing the SSE body. */
  bodyTimedOut?: boolean;
  /** Parsed body under the `"auto"` decoding policy, else undefined. */
  json?: unknown;
  /** Parsed SSE frames under the `"auto"` policy for an event-stream body. */
  sse?: RawSseEvent[];
  /** The full captured exchange (request side included). */
  exchange: RawExchange;
  /**
   * Set by {@link resumePolledStream} when it called the server back for this
   * answer. `sse` then also holds the events the call-backs read; every other
   * field is still the original request's.
   */
  resumed?: PolledStreamResume;
}

export interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

/** Base headers every probe carries unless it opts out: custom headers + auth. */
export function baseHeaders(ctx: RawHttpCheckContext): Record<string, string> {
  return {
    ...(ctx.config.customHeaders ?? {}),
    ...(ctx.config.accessToken
      ? { Authorization: `Bearer ${ctx.config.accessToken}` }
      : {}),
  };
}

/**
 * The full per-request `_meta` envelope the 2026-07-28 wire requires. A
 * conforming modern server rejects an INCOMPLETE envelope before dispatch, so
 * a probe that omits `clientInfo`/`clientCapabilities` never reaches the
 * behavior it meant to test.
 */
export function modernEnvelope(options: {
  protocolVersion: string;
  clientCapabilities?: Record<string, unknown>;
  logLevel?: string;
  /** `_meta.progressToken` (basic/patterns/progress.mdx). Absent ⇒ not sent. */
  progressToken?: string | number;
}): Record<string, unknown> {
  return {
    [PROTOCOL_VERSION_META_KEY]: options.protocolVersion,
    [CLIENT_INFO_META_KEY]: { ...CONFORMANCE_CLIENT_INFO },
    [CLIENT_CAPABILITIES_META_KEY]: options.clientCapabilities ?? {},
    ...(options.logLevel ? { [LOG_LEVEL_META_KEY]: options.logLevel } : {}),
    ...(options.progressToken !== undefined
      ? { progressToken: options.progressToken }
      : {}),
  };
}

/** A complete modern JSON-RPC request body (envelope included). */
export function modernRequestBody(options: {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  protocolVersion: string;
  clientCapabilities?: Record<string, unknown>;
  logLevel?: string;
  progressToken?: string | number;
}): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: options.id,
    method: options.method,
    params: {
      ...(options.params ?? {}),
      _meta: modernEnvelope(options),
    },
  };
}

/**
 * The SEP-2243 standard request headers for a modern call. `name` is the
 * `Mcp-Name` mirror, required whenever the body carries a `params.name` or
 * `params.uri` (tools/call, prompts/get, resources/read).
 *
 * `name` is the value as it stands in the body. It goes out encoded the way a
 * conforming client sends it: plain ASCII as it is, and anything else, or
 * anything that looks like the Base64 sentinel, wrapped as `=?base64?…?=`. A
 * raw copy would be refused by the server before the check behind it could run.
 */
export function modernHeaders(options: {
  protocolVersion: string;
  method: string;
  name?: string;
}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": options.protocolVersion,
    "Mcp-Method": options.method,
    ...(options.name === undefined
      ? {}
      : { "Mcp-Name": encodeMcpHeaderValue(options.name) }),
  };
}

/** JSON-RPC code of a `HeaderMismatch` refusal, sent with HTTP 400. */
const HEADER_MISMATCH_CODE = -32020;

/**
 * The `Mcp-Param-*` headers a conforming client sends with a `tools/call`:
 * one for each argument the tool's `inputSchema` marks with `x-mcp-header`
 * and the call carries a value for. "Conforming clients MUST mirror the
 * designated parameter values into HTTP headers."
 *
 * None when the schema is unknown, declares nothing, or declares it in a way
 * the spec does not allow (there is then no valid header to build).
 */
export function mcpParamHeaders(
  inputSchema: unknown,
  args: unknown
): Record<string, string> {
  if (inputSchema === undefined) return {};
  const scan = scanXMcpHeaderDeclarations(inputSchema);
  return scan.valid ? buildMcpParamHeaders(scan.declarations, args) : {};
}

/** Whether the server refused the request's headers: HTTP 400, `-32020`. */
export function isHeaderMismatch(result: RawHttpResult): boolean {
  return (
    result.status === 400 && jsonRpcError(result)?.code === HEADER_MISMATCH_CODE
  );
}

/**
 * Send a normal `tools/call` the way a conforming client does: with the
 * `Mcp-Param-*` headers the tool asks for, and one more try when the server
 * still refuses them. "If the server rejects a request with a HeaderMismatch
 * error ... the client SHOULD call `tools/list` to check for changes to the
 * tool's `inputSchema`, then retry the original request with the appropriate
 * headers."
 *
 * For the calls a check makes to get a result it can grade. A check that sends
 * a bad header on purpose builds its own request and does not come through
 * here.
 */
export async function mirroredToolCall(options: {
  /** The arguments in the request body. */
  args: unknown;
  /** The tool's `inputSchema` as the run last saw it, if it saw it. */
  inputSchema: () => Promise<unknown>;
  /** Lists the tools again and returns the tool's `inputSchema` now. */
  refreshInputSchema: () => Promise<unknown>;
  /** Sends the call with these `Mcp-Param-*` headers. `attempt` is 0, then 1. */
  send: (
    paramHeaders: Record<string, string>,
    attempt: 0 | 1
  ) => Promise<RawHttpResult>;
}): Promise<RawHttpResult> {
  let known: unknown;
  try {
    known = await options.inputSchema();
  } catch {
    // The listing could not be read, so the schema is unknown. The call still
    // goes out, with no `Mcp-Param-*` headers, as it would for an unlisted tool.
    known = undefined;
  }
  const first = await options.send(mcpParamHeaders(known, options.args), 0);
  if (!isHeaderMismatch(first)) {
    return first;
  }

  let refreshed: unknown;
  try {
    refreshed = await options.refreshInputSchema();
  } catch {
    // The listing could not be read again, so there is nothing new to retry
    // with. The refusal stands as the answer.
    return first;
  }
  if (refreshed === undefined) return first;
  return await options.send(mcpParamHeaders(refreshed, options.args), 1);
}

/**
 * Headers for a 2025-era raw probe. The session id is a plain header there,
 * so — unlike the modern `Mcp-*` family — a probe can carry or omit it freely.
 */
export function legacyHeaders(options: {
  protocolVersion?: string;
  sessionId?: string;
  accept?: string;
}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: options.accept ?? "application/json, text/event-stream",
    ...(options.protocolVersion
      ? { "mcp-protocol-version": options.protocolVersion }
      : {}),
    ...(options.sessionId ? { "mcp-session-id": options.sessionId } : {}),
  };
}

/**
 * Perform one raw exchange and return the wire verbatim. No negotiation, no
 * repair, no retry — see the module docstring.
 */
export async function rawRequest(
  ctx: RawHttpCheckContext,
  options: RawHttpRequestOptions = {}
): Promise<RawHttpResult> {
  const headers = new Headers(
    options.includeBaseHeaders === false ? {} : baseHeaders(ctx)
  );
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }

  const body =
    options.rawBody ??
    (options.body === undefined ? undefined : JSON.stringify(options.body));

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? ctx.config.checkTimeout
  );

  const capture = createCapturingFetch(
    withAbortSignalFetch(ctx.fetchFn, ctx.config.signal),
    { consumeSseBody: options.observeSse }
  );
  try {
    await capture.fetch(options.url ?? ctx.serverUrl, {
      method: options.method ?? "POST",
      headers,
      body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  ctx.config.signal?.throwIfAborted();
  const exchange = capture.exchanges[0];
  if (!exchange) {
    throw new Error("Raw HTTP capture recorded no exchange");
  }

  // THE one seam where raw traffic enters the run-wide record. Every raw check
  // in every family builds its requests here, so recording once here covers
  // all of them — and a check added later is covered without touching it.
  // `record: false` is the narrow opt-out for traffic that is not JSON-RPC at
  // all; see the option's docblock for why it is not a body-shape test.
  if (options.record !== false) {
    ctx.recorder?.recordExchange(exchange);
  }

  const { response } = exchange;
  const bodyTimedOut =
    options.observeSse &&
    response.sse !== undefined &&
    response.bodyError !== undefined &&
    controller.signal.aborted;
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    bodyText: response.bodyText,
    bodyError: response.bodyError,
    ...(bodyTimedOut ? { bodyTimedOut } : {}),
    json: options.decode === "text" ? undefined : response.json,
    sse: options.decode === "text" ? undefined : response.sse,
    exchange,
  };
}

/**
 * Observe only the status line and response headers of an exchange, then
 * abort. For probes whose verdict cannot depend on the body: an accepted GET
 * stream legitimately never ends, so `rawRequest` — which reads the body to
 * completion — would always burn its whole timeout on one. The streaming seam
 * (`raw-listen.ts`) is the precedent for fetching outside the capture; this
 * returns no body on purpose so it cannot become a second decode path.
 */
export async function rawHeadersProbe(
  ctx: RawHttpCheckContext,
  options: Pick<
    RawHttpRequestOptions,
    "url" | "method" | "headers" | "timeoutMs" | "includeBaseHeaders"
  > = {}
): Promise<{
  status: number;
  statusText: string;
  headers: Record<string, string>;
}> {
  // Same base-header semantics as `rawRequest`, so a probe does not silently
  // acquire auth it meant to omit just because it reads headers only.
  const headers = new Headers(
    options.includeBaseHeaders === false ? {} : baseHeaders(ctx)
  );
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? ctx.config.checkTimeout
  );
  try {
    const response = await withAbortSignalFetch(ctx.fetchFn, ctx.config.signal)(
      options.url ?? ctx.serverUrl,
      {
        method: options.method ?? "GET",
        headers,
        signal: controller.signal,
      }
    );
    const captured: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      captured[key.toLowerCase()] = value;
    });
    if (!options.url || options.url === ctx.serverUrl) {
      ctx.recorder?.recordResponseHeaders(options.method ?? "GET", captured);
    }
    // The verdict is in hand, so release the stream instead of reading it: an
    // accepted SSE stream never ends, and a probe that walks away without
    // closing leaves the server under test writing into a socket nobody
    // reads. Cancelling the body is the clean release; the abort also covers a
    // response that carried no body at all.
    await response.body?.cancel().catch(() => undefined);
    controller.abort();
    return {
      status: response.status,
      statusText: response.statusText,
      headers: captured,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * The answer with only the SSE events a client dispatches as JSON-RPC: an
 * event cut off before its blank line was never dispatched, and a custom
 * `event:` type is not a JSON-RPC message (only the default type, `message`,
 * is).
 */
export function dispatched(result: RawHttpResult): RawHttpResult {
  return result.sse
    ? { ...result, sse: result.sse.filter(isDispatchedEvent) }
    : result;
}

/** Whether a client dispatches this SSE event as a JSON-RPC message. */
export function isDispatchedEvent(event: RawSseEvent): boolean {
  return (
    event.terminated &&
    (event.event === undefined ||
      event.event === "" ||
      event.event === "message")
  );
}

/**
 * The answer with each 2025-03-26 SSE batch split into one event per message,
 * so the readers below see every member. Only 2025-03-26 allows a batch on
 * SSE; on any other revision the answer is returned as it came. Events a
 * client does not dispatch are kept whole, so `dispatched` still drops them.
 */
export function unbatched(result: RawHttpResult): RawHttpResult {
  const version = result.exchange.request.headers["mcp-protocol-version"];
  if (version !== "2025-03-26" || !result.sse) return result;
  return {
    ...result,
    sse: result.sse.flatMap((event) => {
      if (!Array.isArray(event.json)) return [event];
      const payloads = sseMessagePayloads(event, version);
      return payloads.length === 0
        ? [event]
        : payloads.map((json) => ({ ...event, json }));
    }),
  };
}

/** Every JSON-RPC message on the response, whether it arrived as JSON or SSE. */
export function jsonRpcMessages(result: DecodedBody): unknown[] {
  if (result.sse) {
    return result.sse
      .map((event) => event.json)
      .filter((json): json is unknown => json !== undefined);
  }
  return result.json === undefined ? [] : [result.json];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The in-band JSON-RPC error, if the response carried one. Deliberately
 * SEPARATE from the HTTP status: on the modern wire an HTTP 400 arrives with a
 * well-formed JSON-RPC error body, and a check must be able to assert those as
 * two independent facts.
 */
export function jsonRpcError(
  result: DecodedBody
): JsonRpcErrorShape | undefined {
  for (const message of jsonRpcMessages(result)) {
    const error = asRecord(asRecord(message)?.error);
    if (
      error &&
      typeof error.code === "number" &&
      typeof error.message === "string"
    ) {
      return {
        code: error.code,
        message: error.message,
        data: error.data,
      };
    }
  }
  return undefined;
}

/**
 * Whether the response carries a JSON-RPC error response: a message with
 * `jsonrpc: "2.0"` and an error object with a numeric `code` and a string
 * `message`. Unlike `jsonRpcError`, a JSON body with an `error` field and no
 * `jsonrpc: "2.0"` does not count, so a check that reads the answer as the
 * server's own refusal only does so when the server spoke JSON-RPC.
 */
export function carriesJsonRpcError(result: DecodedBody): boolean {
  return jsonRpcMessages(result).some((message) => {
    const record = asRecord(message);
    const error = asRecord(record?.error);
    return (
      record?.jsonrpc === "2.0" &&
      typeof error?.code === "number" &&
      typeof error?.message === "string"
    );
  });
}

/**
 * A non-2xx with no recognizable JSON-RPC reply, at a status the rule under test does not
 * name: a login wall, a gateway or a rate limiter in front of the server
 * answered, so the MCP layer was never observed. When the status IS the one
 * the rule names, the server refused the request itself and only left out the
 * error object, which stays the server's to answer for.
 */
export function answeredInFrontOfServer(
  result: RawHttpResult,
  ruleStatus?: number
): boolean {
  return (
    (result.status < 200 || result.status >= 300) &&
    result.status !== ruleStatus &&
    !jsonRpcMessages(result).some(
      (message) => asRecord(message)?.jsonrpc === "2.0"
    )
  );
}

/** Why a check graded nothing: the answer came from in front of the server. */
export function inFrontOfServerMessage(
  request: string,
  result: RawHttpResult
): string {
  return `${request} returned HTTP ${result.status} with no JSON-RPC error body, so something in front of the server answered and no MCP-layer response was observed to judge`;
}

/** The in-band JSON-RPC `result` payload, if the response carried one. */
export function jsonRpcResult(
  result: DecodedBody
): Record<string, unknown> | undefined {
  for (const message of jsonRpcMessages(result)) {
    const payload = asRecord(asRecord(message)?.result);
    if (payload) {
      return payload;
    }
  }
  return undefined;
}

/** JSON-RPC notifications carried on the response (SSE frames or a JSON body). */
export function jsonRpcNotifications(
  result: RawHttpResult
): Array<Record<string, unknown>> {
  return jsonRpcMessages(result)
    .map((message) => asRecord(message))
    .filter(
      (message): message is Record<string, unknown> =>
        message !== undefined &&
        typeof message.method === "string" &&
        message.id === undefined
    );
}

/** `notifications/message` records carried on a response. */
export function logRecords(
  result: RawHttpResult
): Array<Record<string, unknown>> {
  return jsonRpcNotifications(result).filter(
    (notification) => notification.method === "notifications/message"
  );
}
