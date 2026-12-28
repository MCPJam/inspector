/**
 * S128 (`modern-missing-name-header-error-code`), 2026-07-28
 * basic/transports/streamable-http.mdx. A `tools/call` carries its tool name
 * in the body (`params.name`) and in the `Mcp-Name` header (:291). The list of
 * header validation failures starts with "A required standard header
 * (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`) is missing." (:630-631),
 * and for every such failure "servers **MUST** return HTTP status `400 Bad
 * Request` and **MUST** include a JSON-RPC error response using the following
 * error code": `-32020`, `HeaderMismatch` (:603-609).
 *
 * This check grades the error code only, so `-32020` passes at any HTTP
 * status. The status is S129's to grade.
 *
 * Nothing in a tool's metadata says which call is safe to make, so the check
 * sends the tool call the operator picked for it, else the first
 * `fixtures.toolCalls` entry. The request is the one a conforming client
 * sends, `Mcp-Param-*` headers included, with only `Mcp-Name` left out. A
 * conforming server refuses it before the tool runs, so it is sent once and
 * never retried.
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
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import { isUnansweredRequest } from "./request-errors.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

const HEADER_MISMATCH_CODE = -32020;

/** The standard header the check leaves off its `tools/call`. */
export const MISSING_NAME_HEADER = "Mcp-Name";

export interface MissingNameHeaderToolCall {
  toolName: string;
  arguments?: Record<string, unknown>;
}

const NO_TOOL_CALL =
  "No tool call was given, so no tools/call was sent without its Mcp-Name header. To run this check, pick a tool that is safe to call.";

export async function runMissingNameHeaderErrorCodeCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    /** Whether `server/discover` advertises the tools capability. */
    hasTools: boolean;
    /** The call to send, or undefined when the operator gave none. */
    toolCall: MissingNameHeaderToolCall | undefined;
    /** The tool's declared `inputSchema`, or undefined when it is unknown. */
    inputSchema: (toolName: string) => Promise<unknown>;
    /** Whether the run read the whole tools listing. */
    listingComplete: () => Promise<boolean>;
    /**
     * Sends the `tools/call` once, with these `Mcp-Param-*` headers and no
     * `Mcp-Name` header.
     */
    send: (
      toolCall: MissingNameHeaderToolCall,
      paramHeaders: Record<string, string>
    ) => Promise<RawHttpResult>;
    /** The run's own cancel signal. */
    signal?: AbortSignal;
  }
): Promise<MCPCheckResult> {
  if (!deps.hasTools) {
    return notApplicableResult(
      meta,
      "Server does not advertise the tools capability"
    );
  }
  const toolCall = deps.toolCall;
  if (!toolCall) {
    return notApplicableResult(meta, NO_TOOL_CALL);
  }
  const toolName = toolCall.toolName;

  let schema: unknown;
  try {
    schema = await deps.inputSchema(toolName);
  } catch {
    // A cancelled run stops here. Otherwise the schema is unknown.
    deps.signal?.throwIfAborted();
    schema = undefined;
  }
  // A tool missing from a listing that was not read to the end may still
  // mirror arguments into `Mcp-Param-*` headers. Without them the call would
  // lack more than `Mcp-Name`, and a -32020 could be about the other headers,
  // so nothing is sent. A tool missing from a complete listing has no headers
  // to mirror, for a client either.
  if (schema === undefined && !(await deps.listingComplete())) {
    return couldNotRunResult(
      meta,
      `The tools listing could not be read to the end, so the Mcp-Param headers a client sends with tools/call ${toolName} are unknown. No tools/call was sent.`,
      { probedTool: toolName, omittedHeader: MISSING_NAME_HEADER }
    );
  }

  let result: RawHttpResult;
  try {
    result = await deps.send(
      toolCall,
      mcpParamHeaders(schema, toolCall.arguments ?? {})
    );
  } catch (error) {
    // A cancelled run stops here, and the check's timer is reported by the
    // caller's timeout wrapper; neither is an answer to judge.
    deps.signal?.throwIfAborted();
    if (isUnansweredRequest(error)) throw error;
    return couldNotRunResult(
      meta,
      `tools/call ${toolName} with no Mcp-Name header did not complete: ${errorMessage(error)}`,
      { probedTool: toolName, omittedHeader: MISSING_NAME_HEADER }
    );
  }

  // Grade only the SSE events a client dispatches: an event cut off before
  // its blank line was never delivered. `result` stays the evidence.
  const delivered = dispatched(result);
  const error = jsonRpcError(delivered);
  const details = {
    probedTool: toolName,
    omittedHeader: MISSING_NAME_HEADER,
    httpStatus: result.status,
    jsonRpcCode: error?.code,
    jsonRpcMessage: error?.message,
  };
  // A JSON-RPC result means the server served the call, whatever else it sent.
  const served = jsonRpcResult(delivered) !== undefined;
  // A reply cut off before any delivered JSON-RPC answer shows neither a
  // refusal nor a served call, at any status: the error object may be in the
  // part not read, or in an event that never ended.
  const cutOff =
    result.bodyError ??
    (result.sse?.some((event) => !event.terminated)
      ? "an SSE event ended before its blank line"
      : undefined);
  if (cutOff !== undefined && !error && !served) {
    return couldNotRunResult(
      meta,
      `The answer to tools/call ${toolName} with no Mcp-Name header could not be read in full (${cutOff}), so how the server answered is unknown.`,
      details
    );
  }
  // A bare 400 is the server's own refusal with the error object left out,
  // which is the server's to answer for. Any other bare non-2xx (a login
  // wall, a gateway) came from in front of the server.
  if (answeredInFrontOfServer(result, 400)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(
        `tools/call ${toolName} with no Mcp-Name header`,
        result
      ),
      details
    );
  }
  if (error?.code === HEADER_MISMATCH_CODE && !served) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  const answer = served
    ? `answered it with HTTP ${result.status} and a result, so it served the call`
    : error
      ? `refused it with JSON-RPC error ${error.code}`
      : `answered it with HTTP ${result.status} and no JSON-RPC error`;
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam sent tools/call ${toolName} with no Mcp-Name header. The server ${answer}. A server must answer a tools/call that names a tool and has no Mcp-Name header with JSON-RPC error -32020.`,
    details
  );
}
