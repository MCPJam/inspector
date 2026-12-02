import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import {
  followUpTimeoutMs,
  planHandshakeFollowUp,
} from "./security-handshake.js";
import type {
  MCPCheckId,
  MCPCheckResult,
  RawHttpCheckContext,
} from "../types.js";
import { CHECK_ERAS } from "../types.js";
import {
  couldNotRunResult,
  errorMessage,
  eraSkipMessage,
  failedResult,
  notApplicableResult,
  passedResult,
  timedOutResult,
} from "./helpers.js";
import { isEventStream, parseSseEvents } from "../raw-capture.js";
import { modernRequestBody } from "../raw-http.js";
type RawHttpResponse = {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: unknown;
  /** The response body, verbatim. Empty for a `statusOnly` request. */
  bodyText: string;
};

interface RawSendOptions {
  method: "POST" | "DELETE";
  headers: Record<string, string>;
  /** The JSON-RPC message to send. Left out for a request with no body. */
  message?: unknown;
  /** A limit on the whole exchange, not on the gap between two chunks. */
  timeoutMs: number;
  /** Stops the request when the run is cancelled. */
  signal?: AbortSignal;
  /**
   * Settle on the status line and drop the connection without reading the
   * body. For the requests that close the handshake, where only "did it
   * arrive" matters: a server that answers a notification with a stream that
   * never ends must not hold the check until its timeout.
   */
  statusOnly?: boolean;
  /**
   * For the foreign-Origin request, whose verdict is its status line. A 2xx
   * settles on the headers (the request was served, whatever the body does),
   * and a refusal whose body never ends settles at the deadline on the status
   * and the body read so far. Only a request with no status at all times out.
   */
  gradeOnStatus?: boolean;
}

// Exported so `tests/conformance-catalog.test.ts` can assert the browser-safe
// catalog still matches these canonical strings.
export const SECURITY_CHECK_METADATA = {
  "localhost-host-rebinding-rejected": {
    id: "localhost-host-rebinding-rejected",
    category: "security",
    title: "Reject Invalid Origin",
    description: "Checks whether the server rejects an untrusted Origin.",
  },
} as const satisfies Record<
  "localhost-host-rebinding-rejected",
  Pick<MCPCheckResult, "id" | "category" | "title" | "description">
>;

function isLocalhostUrl(serverUrl: string): boolean {
  const hostname = new URL(serverUrl).hostname.toLowerCase();
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function parseResponseBody(text: string): unknown {
  if (!text) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Whether an event stream already carries the answer to request `id`. A
 * server may keep the stream open after it (with comments, or with nothing),
 * and a client that has its answer does not wait for the end.
 */
function answeredOnStream(bodyText: string, id: unknown): boolean {
  return parseSseEvents(bodyText).some((event) => {
    if (!event.terminated) return false;
    const message = event.json;
    return (
      message !== null &&
      typeof message === "object" &&
      (message as { id?: unknown }).id === id &&
      ("result" in message || "error" in message)
    );
  });
}

/** The server did not finish answering within the request's own limit. */
class ProbeTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Request timed out after ${timeoutMs}ms`);
    this.name = "ProbeTimeoutError";
  }
}

async function sendRaw(
  serverUrl: string,
  options: RawSendOptions
): Promise<RawHttpResponse> {
  const target = new URL(serverUrl);
  const requestImpl = target.protocol === "https:" ? httpsRequest : httpRequest;
  const body =
    options.message === undefined ? undefined : JSON.stringify(options.message);
  const requestId =
    options.message !== null && typeof options.message === "object"
      ? (options.message as { id?: unknown }).id
      : undefined;

  return await new Promise<RawHttpResponse>((resolve, reject) => {
    let settled = false;
    /** What has arrived so far, once the status line has. */
    let received: (() => RawHttpResponse) | undefined;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      outcome();
    };
    const req = requestImpl(
      {
        protocol: target.protocol,
        // `URL` keeps the brackets of an IPv6 literal; the resolver wants none.
        hostname: target.hostname.replace(/^\[|\]$/g, ""),
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method,
        signal: options.signal,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          Accept: "application/json, text/event-stream",
          ...(body === undefined
            ? {}
            : { "Content-Length": String(Buffer.byteLength(body)) }),
          ...options.headers,
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        if (
          options.statusOnly ||
          (options.gradeOnStatus && statusCode >= 200 && statusCode < 300)
        ) {
          settle(() =>
            resolve({
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
              body: undefined,
              bodyText: "",
            })
          );
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        const stream = isEventStream(String(res.headers["content-type"] ?? ""));
        received = () => {
          const bodyText = Buffer.concat(chunks).toString("utf8");
          return {
            statusCode,
            headers: res.headers,
            body: parseResponseBody(bodyText),
            bodyText,
          };
        };
        const snapshot = received;
        const answered = () => settle(() => resolve(snapshot()));
        res.on("data", (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          if (
            stream &&
            requestId !== undefined &&
            answeredOnStream(Buffer.concat(chunks).toString("utf8"), requestId)
          ) {
            answered();
            res.destroy();
          }
        });
        res.on("end", answered);
        // `close` after `end` finds the promise settled and does nothing.
        res.on("close", () =>
          settle(() =>
            reject(new Error("The connection closed before the response ended"))
          )
        );
      }
    );

    const deadline = setTimeout(() => {
      const partial = options.gradeOnStatus ? received : undefined;
      settle(() =>
        partial
          ? resolve(partial())
          : reject(new ProbeTimeoutError(options.timeoutMs))
      );
      req.destroy();
    }, options.timeoutMs);
    req.on("error", (error) => settle(() => reject(error)));
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

const REMOTE_SERVED_MESSAGE =
  "The server answered a request with the foreign Origin http://evil.example.com. Servers must validate Origin, but each remote server decides which origins it allows, so MCPJam cannot tell whether this one is invalid there.";

/** The 2026-07-28 wire, for a modern run that pinned no exact version. */
const MODERN_PROBE_VERSION = "2026-07-28";

/**
 * The request both halves of the probe send. On 2025 it is `initialize`. On
 * 2026-07-28, which has no `initialize` and no session, it is a stateless
 * `server/discover` framed as a conforming client frames it (envelope and
 * standard headers), so a server that validates Origin and then the request
 * itself accepts the control.
 */
async function sendRequest(
  serverUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  protocolVersion: string,
  options: { modern: boolean; signal?: AbortSignal; gradeOnStatus?: boolean }
): Promise<RawHttpResponse> {
  const { modern, signal, gradeOnStatus } = options;
  if (modern) {
    const method = "server/discover";
    return await sendRaw(serverUrl, {
      method: "POST",
      headers: {
        ...headers,
        "MCP-Protocol-Version": protocolVersion,
        "Mcp-Method": method,
      },
      timeoutMs,
      signal,
      gradeOnStatus,
      message: modernRequestBody({ id: 1, method, protocolVersion }),
    });
  }
  return await sendRaw(serverUrl, {
    method: "POST",
    headers,
    timeoutMs,
    signal,
    gradeOnStatus,
    message: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: {
          name: "mcpjam-sdk-conformance",
          version: "1.0.0",
        },
      },
    },
  });
}

/** Why no notification followed an `initialize` answer, for the details. */
const NOT_SENT_REASON = {
  refused:
    "The server did not accept initialize, so there was no handshake to finish.",
  "error-answer":
    "The server answered initialize with a JSON-RPC error, so the handshake was not finished.",
  "no-result":
    "The initialize answer carried no result, so initialization was not confirmed.",
} as const;

/** Finish a legacy handshake and release any session the server issued. */
async function finishHandshake(
  ctx: RawHttpCheckContext,
  probeHeaders: Record<string, string>,
  answer: RawHttpResponse,
  requestedVersion: string
): Promise<Record<string, unknown>> {
  const plan = planHandshakeFollowUp(answer, requestedVersion);
  const outcome: Record<string, unknown> = {};
  const sessionHeaders = {
    ...probeHeaders,
    // The version the run asked for. On a disconnect the server's own answer
    // is not used: it is a version the run does not speak, and a server can
    // put anything in it, including what is not a legal header value.
    "mcp-protocol-version": requestedVersion,
    ...(plan.sessionId ? { "mcp-session-id": plan.sessionId } : {}),
  };
  /** One best-effort request. Not sent, and not caught, once the run is cancelled. */
  const followUp = async (
    method: "POST" | "DELETE",
    message?: unknown
  ): Promise<{ status: number } | { error: string }> => {
    ctx.config.signal?.throwIfAborted();
    try {
      const response = await sendRaw(ctx.serverUrl, {
        method,
        headers: sessionHeaders,
        message,
        timeoutMs: followUpTimeoutMs(ctx.config.checkTimeout),
        signal: ctx.config.signal,
        statusOnly: true,
      });
      return { status: response.statusCode };
    } catch (error) {
      ctx.config.signal?.throwIfAborted();
      return { error: errorMessage(error) };
    }
  };

  if (plan.kind === "complete") {
    const sent = await followUp("POST", {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    if ("status" in sent) {
      outcome.initialized = "sent";
      outcome.initializedStatus = sent.status;
    } else {
      outcome.initialized = "not delivered";
      outcome.initializedError = sent.error;
    }
  } else {
    outcome.initialized = "not sent";
    outcome.reason =
      plan.kind === "disconnect"
        ? `The server answered initialize with protocol version ${JSON.stringify(plan.answeredVersion)}, not the ${requestedVersion} this run uses, so the client disconnects.`
        : NOT_SENT_REASON[plan.reason];
  }

  if (plan.sessionId) {
    // Closing is best effort: a server may answer 405, and one that drops
    // the connection has closed it anyway.
    const closed = await followUp("DELETE");
    if ("status" in closed) outcome.sessionCloseStatus = closed.status;
    else outcome.sessionCloseError = closed.error;
  }
  return outcome;
}

function buildBaseHeaders(ctx: RawHttpCheckContext): Record<string, string> {
  return {
    ...(ctx.config.customHeaders ?? {}),
    ...(ctx.config.accessToken
      ? { Authorization: `Bearer ${ctx.config.accessToken}` }
      : {}),
  };
}

export async function runSecurityChecks(
  ctx: RawHttpCheckContext,
  selectedCheckIds: Set<MCPCheckId>
): Promise<MCPCheckResult[]> {
  ctx.config.signal?.throwIfAborted();
  const id = "localhost-host-rebinding-rejected";
  if (!selectedCheckIds.has(id)) return [];

  const metadata = SECURITY_CHECK_METADATA[id];
  if (!CHECK_ERAS[id].includes(ctx.config.era)) {
    return [
      notApplicableResult(
        metadata,
        eraSkipMessage(ctx.config.era, ctx.config.protocolVersion)
      ),
    ];
  }
  // "Servers MUST validate the Origin header on all incoming connections"
  // names no kind of server, so a remote one is probed too. Only the reading
  // of a served request differs (see below).
  const local = isLocalhostUrl(ctx.serverUrl);

  const modern = ctx.config.era === "modern";
  const protocolVersion =
    ctx.config.protocolVersion ??
    (modern ? MODERN_PROBE_VERSION : "2025-11-25");
  const startedAt = Date.now();
  try {
    const headers = new Headers(buildBaseHeaders(ctx));
    headers.delete("origin");
    headers.set("host", new URL(ctx.serverUrl).host);
    const controlHeaders: Record<string, string> = Object.create(null);
    headers.forEach((value, name) => {
      controlHeaders[name] = value;
    });
    const probeHeaders = {
      ...controlHeaders,
      Origin: "http://evil.example.com",
    };
    const response = await sendRequest(
      ctx.serverUrl,
      probeHeaders,
      ctx.config.checkTimeout,
      protocolVersion,
      // The foreign-Origin request is graded on its status line.
      { modern, signal: ctx.config.signal, gradeOnStatus: true }
    );
    // 2025-11-25 sharpened the requirement (changelog PR #1439): "If the
    // Origin header is present and invalid, servers MUST respond with HTTP
    // 403 Forbidden." The earlier revisions state the validation MUST but
    // name no status, so any 4xx satisfies them.
    //
    // Gated on an EXPLICIT pin, not on the resolved version: `protocolVersion`
    // falls back to 2025-11-25 to have something to put on the wire, and
    // letting that fallback also decide the assertion would newly fail an
    // unpinned run against a server that answers 400 — a run that asserted
    // nothing about which revision it was judging. 2026-07-28 states the 403
    // in the same words, and a modern run is always one that asked for it.
    const requires403 =
      modern ||
      (ctx.config.protocolVersion !== undefined &&
        ctx.config.protocolVersion >= "2025-11-25");
    const rejected = requires403
      ? response.statusCode === 403
      : response.statusCode >= 400 && response.statusCode < 500;
    // A local server is what DNS rebinding reaches, and no web page's Origin
    // belongs there, so serving the foreign one fails it. A remote server
    // decides which origins it allows, and a public one may allow any, so
    // serving it does not show the Origin was invalid there.
    if (!local && response.statusCode >= 200 && response.statusCode < 300) {
      // The status-only initialize can still open a session in its headers.
      const handshake =
        !modern && response.headers["mcp-session-id"]
          ? await finishHandshake(ctx, probeHeaders, response, protocolVersion)
          : undefined;
      return [
        couldNotRunResult(metadata, REMOTE_SERVED_MESSAGE, {
          ...(handshake ? { handshake } : {}),
          statusCode: response.statusCode,
          serverUrl: ctx.serverUrl,
        }),
      ];
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      try {
        const control = await sendRequest(
          ctx.serverUrl,
          controlHeaders,
          ctx.config.checkTimeout,
          protocolVersion,
          { modern, signal: ctx.config.signal }
        );
        const details = {
          statusCode: response.statusCode,
          controlStatusCode: control.statusCode,
        };
        if (control.statusCode < 200 || control.statusCode >= 300) {
          return [
            couldNotRunResult(
              metadata,
              "Origin validation is inconclusive because the request without Origin was also refused.",
              details
            ),
          ];
        }
        // 2026-07-28 has no handshake to finish: the control was one
        // stateless request, and no session was opened.
        const handshake = modern
          ? undefined
          : await finishHandshake(
              ctx,
              controlHeaders,
              control,
              protocolVersion
            );
        if (rejected)
          return [
            passedResult(metadata, Date.now() - startedAt, {
              ...details,
              ...(handshake ? { handshake } : {}),
            }),
          ];
      } catch (error) {
        ctx.config.signal?.throwIfAborted();
        return [
          couldNotRunResult(
            metadata,
            "Origin validation is inconclusive because the request without Origin could not complete.",
            {
              statusCode: response.statusCode,
              controlError: errorMessage(error),
            }
          ),
        ];
      }
    }
    return [
      failedResult(
        metadata,
        Date.now() - startedAt,
        requires403
          ? `Expected HTTP 403 Forbidden for an invalid Origin header (required since 2025-11-25), got ${response.statusCode}`
          : `Expected a 4xx response for an invalid Origin header, got ${response.statusCode}`,
        {
          statusCode: response.statusCode,
          body: response.body as Record<string, unknown> | string | undefined,
        }
      ),
    ];
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    // No answer in time is neither a refusal nor a served request, so the
    // requirement went untested, as every other check reports a timeout.
    if (error instanceof ProbeTimeoutError)
      return [timedOutResult(metadata, ctx.config.checkTimeout)];
    return [
      couldNotRunResult(
        metadata,
        "Origin validation is inconclusive because the probe could not complete.",
        { probeError: errorMessage(error) }
      ),
    ];
  }
}
