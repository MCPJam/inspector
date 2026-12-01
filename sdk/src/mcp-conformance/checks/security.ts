import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type {
  MCPCheckId,
  MCPCheckResult,
  RawHttpCheckContext,
} from "../types.js";
import { CHECK_ERAS } from "../types.js";
import {
  eraSkipMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import { isEventStream, parseSseEvents } from "../raw-capture.js";
type RawHttpResponse = {
  statusCode: number;
  body: unknown;
};

// Exported so `tests/conformance-catalog.test.ts` can assert the browser-safe
// catalog still matches these canonical strings.
export const SECURITY_CHECK_METADATA = {
  "localhost-host-rebinding-rejected": {
    id: "localhost-host-rebinding-rejected",
    category: "security",
    title: "Reject Evil Host Header",
    description:
      "Local servers reject initialize requests with a non-localhost Host/Origin header.",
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

/**
 * One hand-built request over `node:http`. `fetch` forbids setting `Host`,
 * which the host-header probes have to forge, so everything these checks send
 * goes through here.
 *
 * It always settles: on the answer, on the end of the body, on a connection
 * that drops before the end, on a cancel, or at `timeoutMs`.
 */
async function sendRequest(
  serverUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  protocolVersion: string,
  signal?: AbortSignal
): Promise<RawHttpResponse> {
  const target = new URL(serverUrl);
  const requestImpl = target.protocol === "https:" ? httpsRequest : httpRequest;
  const requestId = 1;
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: requestId,
    method: "initialize",
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: "mcpjam-sdk-conformance", version: "1.0.0" },
    },
  });

  return await new Promise<RawHttpResponse>((resolve, reject) => {
    let settled = false;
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
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "Content-Length": String(Buffer.byteLength(body)),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        const stream = isEventStream(String(res.headers["content-type"] ?? ""));
        const answered = () => {
          const bodyText = Buffer.concat(chunks).toString("utf8");
          settle(() =>
            resolve({
              statusCode: res.statusCode ?? 0,
              body: parseResponseBody(bodyText),
            })
          );
        };
        res.on("data", (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          if (
            stream &&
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
      settle(() => reject(new Error(`Request timed out after ${timeoutMs}ms`)));
      req.destroy();
    }, timeoutMs);
    req.on("error", (error) => settle(() => reject(error)));
    req.end(body);
  });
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
  if (!isLocalhostUrl(ctx.serverUrl)) {
    return [
      notApplicableResult(
        metadata,
        "Security host-header checks only apply to localhost servers",
        { serverUrl: ctx.serverUrl }
      ),
    ];
  }

  const protocolVersion = ctx.config.protocolVersion ?? "2025-11-25";
  const startedAt = Date.now();
  try {
    const response = await sendRequest(
      ctx.serverUrl,
      {
        ...buildBaseHeaders(ctx),
        Host: "evil.example.com",
        Origin: "http://evil.example.com",
      },
      ctx.config.checkTimeout,
      protocolVersion,
      ctx.config.signal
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
    // nothing about which revision it was judging.
    const requires403 =
      ctx.config.protocolVersion !== undefined &&
      ctx.config.protocolVersion >= "2025-11-25";
    const rejected = requires403
      ? response.statusCode === 403
      : response.statusCode >= 400 && response.statusCode < 500;
    return [
      rejected
        ? passedResult(metadata, Date.now() - startedAt, {
            statusCode: response.statusCode,
            body: response.body as Record<string, unknown> | string | undefined,
          })
        : failedResult(
            metadata,
            Date.now() - startedAt,
            requires403
              ? `Expected HTTP 403 Forbidden for an invalid Origin header (required since 2025-11-25), got ${response.statusCode}`
              : `Expected a 4xx response for invalid Host/Origin headers, got ${response.statusCode}`,
            {
              statusCode: response.statusCode,
              body: response.body as
                Record<string, unknown> | string | undefined,
            }
          ),
    ];
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    return [
      failedResult(
        metadata,
        Date.now() - startedAt,
        error instanceof Error ? error.message : String(error),
        undefined,
        error
      ),
    ];
  }
}
