/**
 * S129 (`modern-missing-name-header-status`), 2026-07-28
 * basic/transports/streamable-http.mdx, Server Validation: "When rejecting a
 * request due to header validation failure, servers **MUST** return HTTP
 * status `400 Bad Request`". The failure conditions listed under it include
 * "A required standard header (`MCP-Protocol-Version`, `Mcp-Method`,
 * `Mcp-Name`) is missing."
 *
 * The rule is about the HTTP status of a header refusal, so the check grades
 * only that. A refusal at HTTP 400 passes whatever its JSON-RPC code. A
 * refusal that says it is about the headers (`-32020`, the code the same
 * sentence requires) at any other status fails. A server that runs the call
 * refused nothing, so there is no status to judge here; whether it must refuse
 * is S128's to grade. Any other refusal (another code at another status) may
 * be about the tool and not the header, so it proves nothing either way and
 * the check reports that it could not run.
 *
 * Nothing in a tool's metadata says which call is safe to make, so the check
 * sends the operator's tool: its own, else the first `fixtures.toolCalls`
 * entry. The request is the one a conforming client sends, `Mcp-Param-*`
 * headers included, with only `Mcp-Name` left out. A conforming server refuses
 * it before the tool runs. The call has side effects on a server that does
 * not, so it is sent once and never again.
 */

import type { MCPCheckResult } from "../types.js";
import {
  answeredInFrontOfServer,
  dispatched,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcResult,
  mcpParamHeaders,
  type RawHttpResult,
} from "../raw-http.js";
import { needsSetupDetails } from "../../conformance-input.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
// S128 leaves out the same header, so both checks share its name.
import { MISSING_NAME_HEADER } from "./missing-name-header.js";
import { isUnansweredRequest } from "./request-errors.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The status the rule names for a refused header. */
const REFUSAL_STATUS = 400;

/** The code that says the refusal is about the headers. */
const HEADER_MISMATCH_CODE = -32020;

export interface MissingNameHeaderProbe {
  toolName: string;
  arguments?: Record<string, unknown>;
}

const NO_TOOLS = "Server does not advertise the tools capability";
const NO_PROBE =
  "No tool was given, so no tools/call was sent without the Mcp-Name header. To run this check, pick a tool that is safe to call.";
const NO_PROBE_HINT =
  "Select a tool that is safe to call for this check in setup, then run again.";

export async function runMissingNameHeaderStatusCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    /** Whether the server advertises the tools capability. */
    hasTools: boolean;
    probe: MissingNameHeaderProbe | undefined;
    /** The tool's `inputSchema` from the run's tool listing, if it has one. */
    inputSchema: (toolName: string) => Promise<unknown>;
    /** Whether the run read the whole tools listing. */
    listingComplete: () => Promise<boolean>;
    /** The HTTP status of the listing page that had no tools, if one did. */
    listingStatus: () => Promise<number | undefined>;
    /**
     * Sends the probe's `tools/call` once with these `Mcp-Param-*` headers and
     * no `Mcp-Name`.
     */
    send: (
      probe: MissingNameHeaderProbe,
      paramHeaders: Record<string, string>
    ) => Promise<RawHttpResult>;
    /** The run's own cancel signal. */
    signal?: AbortSignal;
    /** A could-not-run when the arguments do not fit the tool, else nothing. */
    badArgs: (
      toolName: string,
      args: Record<string, unknown> | undefined,
      httpStatus: number
    ) => Promise<MCPCheckResult | undefined>;
  }
): Promise<MCPCheckResult> {
  if (!deps.hasTools) return notApplicableResult(meta, NO_TOOLS);
  const probe = deps.probe;
  if (!probe) {
    return couldNotRunResult(
      meta,
      NO_PROBE,
      needsSetupDetails("toolCallProbe", NO_PROBE_HINT)
    );
  }
  const toolName = probe.toolName;

  let known: unknown;
  try {
    known = await deps.inputSchema(toolName);
  } catch {
    // A cancelled run stops here. Otherwise the schema is unknown.
    deps.signal?.throwIfAborted();
    known = undefined;
  }
  // As in S128: a tool missing from a listing that was not read to the end
  // may still mirror arguments into `Mcp-Param-*` headers. Without them the
  // call would lack more than `Mcp-Name`, and a 400 could be about the other
  // headers, so nothing is sent. A complete listing without the tool means
  // there are no headers to mirror.
  if (known === undefined && !(await deps.listingComplete())) {
    // A listing behind a login keeps its 401, so the run asks for a login.
    const listingStatus = await deps.listingStatus();
    return couldNotRunResult(
      meta,
      `The tools listing could not be read to the end, so the Mcp-Param headers a client sends with tools/call ${toolName} are unknown. No tools/call was sent.`,
      {
        probedTool: toolName,
        omittedHeader: MISSING_NAME_HEADER,
        ...(listingStatus === 401 && { httpStatus: listingStatus }),
      }
    );
  }
  const request = `tools/call ${toolName} with no ${MISSING_NAME_HEADER} header`;
  let result: RawHttpResult;
  try {
    result = await deps.send(
      probe,
      mcpParamHeaders(known, probe.arguments ?? {})
    );
  } catch (error) {
    // A cancelled run stops here, and the check's timer is reported by the
    // caller's timeout wrapper; neither is an answer the server gave.
    deps.signal?.throwIfAborted();
    if (isUnansweredRequest(error)) throw error;
    return couldNotRunResult(
      meta,
      `MCPJam sent ${request} and got no answer: ${errorMessage(error)}`,
      { probedTool: toolName, omittedHeader: MISSING_NAME_HEADER }
    );
  }

  // Grade only the SSE events a client dispatches, as S128 does: an event cut
  // off before its blank line was never delivered. `result` stays the
  // evidence.
  const delivered = dispatched(result);
  const error = jsonRpcError(delivered);
  const hasResult = jsonRpcResult(delivered) !== undefined;
  const details = {
    probedTool: toolName,
    omittedHeader: MISSING_NAME_HEADER,
    httpStatus: result.status,
    jsonRpcCode: error?.code,
    jsonRpcMessage: error?.message,
  };
  // A reply cut off before any delivered JSON-RPC answer shows neither a
  // refusal nor a served call, at any status.
  const cutOff =
    result.bodyError ??
    (result.sse?.some((event) => !event.terminated)
      ? "an SSE event ended before its blank line"
      : undefined);
  if (cutOff !== undefined && !error && !hasResult) {
    return couldNotRunResult(
      meta,
      `The answer to ${request} could not be read in full (${cutOff}), so how the server answered is unknown.`,
      details
    );
  }
  // A bare 400 is the status the rule names, so the server refused the call
  // itself and only left out the error object, which S128 grades.
  if (answeredInFrontOfServer(result, REFUSAL_STATUS)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(request, result),
      details
    );
  }
  // A JSON-RPC result means the tool ran, whatever the HTTP status. So does a
  // 2xx answer with no error.
  const served =
    hasResult || (!error && result.status >= 200 && result.status < 300);
  if (served) {
    return notApplicableResult(
      meta,
      `MCPJam sent ${request}. The server answered it with HTTP ${result.status} and no error, so it refused nothing and there is no refusal status to judge.`,
      details
    );
  }
  const headerRefusal = error?.code === HEADER_MISMATCH_CODE;
  // Without -32020 the refusal may be about the picked tool or its arguments,
  // not the header. That is the caller's setup to fix, not the server's status.
  if (error && !headerRefusal) {
    const badArgs = await deps.badArgs(
      toolName,
      probe.arguments,
      result.status
    );
    if (badArgs) return badArgs;
  }
  if (result.status === REFUSAL_STATUS) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  const seen = `MCPJam sent ${request}. The server refused it with HTTP ${result.status}${error ? ` and ${error.code}` : ""}.`;
  if (!headerRefusal) {
    return couldNotRunResult(
      meta,
      `${seen} That is not HTTP ${REFUSAL_STATUS} and not the header error ${HEADER_MISMATCH_CODE}, so the refusal may be about the tool and not the missing header. Pick a tool the server runs without an error, then run again.`,
      details
    );
  }
  return failedResult(
    meta,
    Date.now() - startedAt,
    `${seen} A server that refuses a request for a missing ${MISSING_NAME_HEADER} header must answer HTTP ${REFUSAL_STATUS}.`,
    details
  );
}
