/**
 * The probe behind the checks for a 2026-07-28 request that lacks required
 * per-request metadata (S232, S235, S236, S237).
 *
 * 2026-07-28 basic/index.mdx, Per-request protocol fields: every request
 * carries `io.modelcontextprotocol/protocolVersion` and
 * `io.modelcontextprotocol/clientCapabilities` in `_meta`, and "A request
 * missing any required field is malformed; the server **MUST** reject it with
 * JSON-RPC error code `-32602` (Invalid params). On HTTP, the response status
 * **MUST** be `400 Bad Request`."
 *
 * No shared builder can leave `_meta` or one of its fields out, so the body
 * is built here by hand: the normal client's request with only that one part
 * removed. The headers are the normal ones and `rawRequest` sends it.
 *
 * The request is `tools/list`, which is read-only: a server that serves it
 * runs nothing. A server with no tools may answer `-32601` (Method not found)
 * before it looks at `_meta`, so the probe then asks again with
 * `server/discover`, which every 2026-07-28 server serves.
 */

import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcResult,
  modernEnvelope,
  modernHeaders,
  rawRequest,
  type JsonRpcErrorShape,
  type RawHttpResult,
} from "../raw-http.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  passedResult,
} from "./helpers.js";
import { couldNotRunOnTimeout } from "./input-request-kinds.js";
import { isUnreachable } from "./request-errors.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The part of the per-request metadata a probe leaves out. */
export type MissingMetaPart = "clientCapabilities" | "meta" | "protocolVersion";

const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;
const MODERN_WIRE_VERSION = "2026-07-28";

/** How each left-out part reads in a message, after "with". */
export const MISSING_META_LABEL: Record<MissingMetaPart, string> = {
  clientCapabilities: `no ${CLIENT_CAPABILITIES_META_KEY} in _meta`,
  meta: "no _meta",
  protocolVersion: `no ${PROTOCOL_VERSION_META_KEY} in _meta`,
};

/**
 * One request as the normal client frames it, with `omit` left out of the
 * body. Nothing else changes: the headers still name the version and method.
 */
export function missingMetaRequest(options: {
  id: number;
  method: string;
  protocolVersion: string;
  omit: MissingMetaPart;
}): { headers: Record<string, string>; body: Record<string, unknown> } {
  const meta = modernEnvelope({ protocolVersion: options.protocolVersion });
  if (options.omit === "clientCapabilities") {
    delete meta[CLIENT_CAPABILITIES_META_KEY];
  } else if (options.omit === "protocolVersion") {
    delete meta[PROTOCOL_VERSION_META_KEY];
  }
  return {
    headers: modernHeaders({
      protocolVersion: options.protocolVersion,
      method: options.method,
    }),
    body: {
      jsonrpc: "2.0",
      id: options.id,
      method: options.method,
      params: options.omit === "meta" ? {} : { _meta: meta },
    },
  };
}

/** The answer a check grades, and the method that got it. */
export interface MissingMetaAnswer {
  method: string;
  result: RawHttpResult;
  error: JsonRpcErrorShape | undefined;
  /** The server sent a JSON-RPC result, so it served the request. */
  served: boolean;
}

/**
 * Send `tools/list` with `omit` left out. When the server answers Method not
 * found, send `server/discover` the same way and return that answer.
 * `ids` are the request ids of the two requests; each is used at most once.
 */
export async function sendMissingMetaProbe(
  ctx: RawHttpCheckContext,
  omit: MissingMetaPart,
  ids: readonly [number, number]
): Promise<MissingMetaAnswer> {
  const protocolVersion = ctx.config.protocolVersion ?? MODERN_WIRE_VERSION;
  const send = async (id: number, method: string) => {
    const result = await rawRequest(
      ctx,
      missingMetaRequest({ id, method, protocolVersion, omit })
    );
    return {
      method,
      result,
      error: jsonRpcError(result),
      served: jsonRpcResult(result) !== undefined,
    };
  };
  const first = await send(ids[0], "tools/list");
  if (first.error?.code !== METHOD_NOT_FOUND || first.served) return first;
  return await send(ids[1], "server/discover");
}

/** What every one of these checks reports about the answer. */
export function missingMetaDetails(
  answer: MissingMetaAnswer
): Record<string, unknown> {
  return {
    probedMethod: answer.method,
    httpStatus: answer.result.status,
    jsonRpcCode: answer.error?.code,
    jsonRpcMessage: answer.error?.message,
  };
}

/**
 * The reason the answer says nothing about the rule, if there is one: a login
 * wall, or something else in front of the server, answered.
 * `ruleStatus` is the status the rule names, so a bare answer with that
 * status counts as the server's own.
 */
export function unjudgedMissingMetaAnswer(
  answer: MissingMetaAnswer,
  request: string,
  ruleStatus?: number
): string | undefined {
  if (answer.result.status === 401) {
    return `${request} got HTTP 401, so the server asked for a login before it looked at _meta`;
  }
  if (answeredInFrontOfServer(answer.result, ruleStatus)) {
    return inFrontOfServerMessage(request, answer.result);
  }
  return undefined;
}

/**
 * Run a probe-backed check. A request the server never got, or never answered
 * in time, shows no refusal and no result, so the check could not run.
 */
export async function withMissingMetaProbe(
  meta: CheckMetadata,
  ctx: RawHttpCheckContext,
  run: () => Promise<MCPCheckResult>
): Promise<MCPCheckResult> {
  return await couldNotRunOnTimeout(meta, ctx.config, async () => {
    try {
      return await run();
    } catch (error) {
      ctx.config.signal?.throwIfAborted();
      if (!isUnreachable(error)) throw error;
      return couldNotRunResult(
        meta,
        `The server could not be reached: ${errorMessage(error)}`
      );
    }
  });
}

/**
 * Grade the JSON-RPC code of the refusal, for the checks that differ only in
 * which part they leave out (S235, S236, S237). Only `-32602` passes. The
 * HTTP status is not graded here: `modern-missing-envelope-status-400` does.
 */
export async function runMissingMetaCodeCheck(
  meta: CheckMetadata,
  ctx: RawHttpCheckContext,
  omit: MissingMetaPart,
  ids: readonly [number, number]
): Promise<MCPCheckResult> {
  const startedAt = Date.now();
  return await withMissingMetaProbe(meta, ctx, async () => {
    const answer = await sendMissingMetaProbe(ctx, omit, ids);
    const { result, error, served, method } = answer;
    const details = missingMetaDetails(answer);
    const request = `${method} with ${MISSING_META_LABEL[omit]}`;

    // A bare 400 is the status the rule's next sentence names, so the server
    // refused the request itself and only left out the error object.
    const unjudged = unjudgedMissingMetaAnswer(answer, `A ${request}`, 400);
    if (unjudged) return couldNotRunResult(meta, unjudged, details);

    if (error?.code === INVALID_PARAMS && !served) {
      return passedResult(meta, Date.now() - startedAt, details);
    }
    if (result.bodyError !== undefined && !error && !served) {
      return couldNotRunResult(
        meta,
        `The answer to a ${request} could not be read in full (${result.bodyError}), so its error code is unknown`,
        { ...details, bodyError: result.bodyError }
      );
    }
    const answered = served
      ? `served it with a normal result (HTTP ${result.status})`
      : error
        ? `refused it with ${error.code}`
        : `answered HTTP ${result.status} with no JSON-RPC error`;
    return failedResult(
      meta,
      Date.now() - startedAt,
      `MCPJam sent ${request}. The server ${answered}. A server must refuse a request that lacks a required _meta field with JSON-RPC error -32602 (Invalid params).`,
      details
    );
  });
}
