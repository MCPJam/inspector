/**
 * 2025-06-18 and 2025-11-25, Streamable HTTP, Protocol Version Header:
 * "If the server receives a request with an invalid or unsupported
 * `MCP-Protocol-Version`, it **MUST** respond with `400 Bad Request`."
 * (2025-06-18 basic/transports.mdx:256-257, 2025-11-25 :279-280)
 *
 * 2025-03-26 has no such header, so nothing is sent there. 2026-07-28 states
 * the rule with its own error code, which Unsupported Envelope Version grades.
 *
 * The probe is a normal session (`initialize`, `initialized`) and then one
 * `ping`, the way the client sends it, with only the header's value changed
 * to a version no server supports.
 */
import { isRequestTimeoutError } from "../../conformance-timeout.js";
import { legacyInitialize } from "../legacy-handshake.js";
import {
  answeredInFrontOfServer,
  DEFAULT_LEGACY_PROTOCOL_VERSION,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcResult,
  legacyHeaders,
  rawRequest,
  type RawHttpResult,
} from "../raw-http.js";
import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableMessage,
  notApplicableResult,
  passedResult,
  timedOutResult,
} from "./helpers.js";
import { terminateSession } from "./transport.js";

export const INVALID_VERSION_HEADER_METADATA = {
  id: "protocol-version-header-invalid-rejected",
  category: "protocol",
  title: "Invalid Protocol Version Header Rejected",
  description:
    "A request with an invalid or unsupported MCP-Protocol-Version header is refused with HTTP 400 Bad Request.",
} as const;

/** A version no server supports: older than the first MCP revision. */
export const INVALID_PROTOCOL_VERSION_HEADER = "1999-01-01";

/** The probe request's id. `initialize` is 1. */
export const INVALID_VERSION_HEADER_REQUEST_ID = 3103;

const RULE_STATUS = 400;

/** Grade the answer to the request that carried the invalid header. */
export function gradeInvalidVersionHeaderAnswer(
  response: RawHttpResult,
  startedAt: number
): MCPCheckResult {
  const meta = INVALID_VERSION_HEADER_METADATA;
  const { status } = response;
  const details = { status, sentHeader: INVALID_PROTOCOL_VERSION_HEADER };
  if (status === RULE_STATUS) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  if (status === 401) {
    // The runner turns this into "log in first".
    return couldNotRunResult(
      meta,
      "The request with the invalid header got HTTP 401, so a login wall answered before the server looked at the header.",
      details
    );
  }
  const ok = status >= 200 && status < 300;
  if (!ok && answeredInFrontOfServer(response, RULE_STATUS)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage("The request with the invalid header", response),
      details
    );
  }
  if (status >= 300 && status < 400) {
    return couldNotRunResult(
      meta,
      `The request with the invalid header got HTTP ${status}, which neither serves nor refuses it.`,
      details
    );
  }
  const rpcError = jsonRpcError(response);
  const served = ok && rpcError === undefined;
  return failedResult(
    meta,
    Date.now() - startedAt,
    served
      ? `The server answered a request that had MCP-Protocol-Version: ${INVALID_PROTOCOL_VERSION_HEADER} with HTTP ${status} instead of refusing it. An invalid or unsupported version header needs HTTP 400 Bad Request.`
      : `The server refused a request that had MCP-Protocol-Version: ${INVALID_PROTOCOL_VERSION_HEADER} with HTTP ${status}. An invalid or unsupported version header needs HTTP 400 Bad Request.`,
    {
      ...details,
      served: ok && jsonRpcResult(response) !== undefined,
      ...(rpcError !== undefined
        ? { error: { code: rpcError.code, message: rpcError.message } }
        : {}),
    }
  );
}

export async function runInvalidVersionHeaderCheck(
  ctx: RawHttpCheckContext
): Promise<MCPCheckResult> {
  const meta = INVALID_VERSION_HEADER_METADATA;
  const runVersion =
    ctx.config.era === "modern"
      ? ctx.config.protocolVersion
      : (ctx.config.protocolVersion ?? DEFAULT_LEGACY_PROTOCOL_VERSION);
  const notApplicable = notApplicableMessage(
    meta.id,
    ctx.config.era,
    runVersion
  );
  if (notApplicable !== undefined) {
    return notApplicableResult(meta, notApplicable);
  }

  const startedAt = Date.now();
  let sessionId: string | undefined;
  let negotiatedVersion: string | undefined;
  try {
    const handshake = await legacyInitialize(ctx);
    ({ sessionId, negotiatedVersion } = handshake);
    if (handshake.stop) {
      return couldNotRunResult(
        meta,
        handshake.stop.message,
        handshake.stop.details
      );
    }
    // Everything the client sends on a request after initialize, the session
    // id included. Only the version header's value is the test.
    const response = await rawRequest(ctx, {
      headers: legacyHeaders({
        protocolVersion: INVALID_PROTOCOL_VERSION_HEADER,
        sessionId,
      }),
      body: {
        jsonrpc: "2.0",
        id: INVALID_VERSION_HEADER_REQUEST_ID,
        method: "ping",
      },
      // The status is the whole verdict, so a stream the server holds open
      // is read only as far as its first message.
      observeSse: () => true,
      // The answer refuses the header, not the message: the rule asks only
      // for HTTP 400, and this check grades it. Kept out of the wire record
      // so `wire-schema-valid` does not grade that refusal's body too (the
      // official TypeScript SDK sends it with `id: null`).
      record: false,
    });
    return gradeInvalidVersionHeaderAnswer(response, startedAt);
  } catch (error) {
    ctx.config.signal?.throwIfAborted();
    if (
      isRequestTimeoutError(error) ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      return timedOutResult(meta, ctx.config.checkTimeout);
    }
    const reason = error instanceof Error ? error.message : String(error);
    return couldNotRunResult(
      meta,
      `The request with the invalid header got no answer: ${reason}`
    );
  } finally {
    await terminateSession(ctx, sessionId, negotiatedVersion);
  }
}
