/**
 * S132 (`modern-input-requests-known-kinds`), 2026-07-28
 * basic/patterns/mrtr.mdx:229: "`inputRequests` values are request objects
 * that **MUST** be one of `ElicitRequest`, `CreateMessageRequest`, or
 * `ListRootsRequest`".
 *
 * A server asks the client for input by answering `input_required` with
 * `inputRequests`, a map of requests the client runs before it retries:
 * `{ "who": { "method": "elicitation/create", "params": { ... } } }`. Only
 * those three kinds exist, so a `ping`, or a `tools/call` back to the client,
 * is not one.
 *
 * Nothing in a tool's metadata says which tool asks for input, so the check
 * calls the operator's `inputRequiredProbe`, declaring all three client
 * capabilities so that any of the three kinds may be asked for. A state-only
 * answer is retried with its `requestState`, as a client does.
 */

import type { MCPCheckResult } from "../types.js";
import {
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  isHeaderMismatch,
  jsonRpcError,
  jsonRpcResult,
  type RawHttpResult,
} from "../raw-http.js";
import { needsSetupDetails } from "../../conformance-input.js";
import { probeStateOnlyRounds } from "../raw-request-state.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The method of each request kind `inputRequests` may hold. */
export const INPUT_REQUEST_METHODS = [
  "elicitation/create",
  "sampling/createMessage",
  "roots/list",
] as const;

/** The client capabilities the probe declares: every kind may be asked for. */
export const INPUT_REQUEST_CAPABILITIES = {
  elicitation: {},
  sampling: {},
  roots: {},
};

const NO_PROBE =
  "No inputRequiredProbe was given, so no tool was called that asks for input, and there are no input requests to check. To run this check, set inputRequiredProbe.toolName to a tool that asks the user for input.";

export interface InputRequestProbe {
  toolName: string;
  arguments?: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** What is wrong with one `inputRequests` value, or undefined when nothing is. */
function inputRequestProblem(value: unknown): string | undefined {
  const request = asRecord(value);
  if (!request) return "is not a request object";
  const method = request.method;
  if (typeof method !== "string") return "has no method";
  return (INPUT_REQUEST_METHODS as readonly string[]).includes(method)
    ? undefined
    : `is a ${method} request`;
}

export async function runInputRequestKindsCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    probe: InputRequestProbe | undefined;
    /** Whether server/discover advertises the tools capability. */
    toolsAdvertised: boolean;
    signal?: AbortSignal;
    /** Sends one `tools/call` round with these params, capabilities declared. */
    send: (
      params: Record<string, unknown>,
      round: number
    ) => Promise<RawHttpResult>;
    /** A could-not-run for arguments that do not fit the tool, if they do not. */
    badArgs: (
      toolName: string,
      args: Record<string, unknown> | undefined,
      httpStatus: number
    ) => Promise<MCPCheckResult | undefined>;
  }
): Promise<MCPCheckResult> {
  const probe = deps.probe;
  if (!probe) return notApplicableResult(meta, NO_PROBE);
  if (!deps.toolsAdvertised) {
    return notApplicableResult(
      meta,
      "Server does not advertise the tools capability"
    );
  }

  const toolName = probe.toolName;
  const params = { name: toolName, arguments: probe.arguments ?? {} };
  // A state-only answer is retried with its requestState, as a client does.
  const { result, retries, stateOnly } = await probeStateOnlyRounds(
    (round, requestState) =>
      deps.send(
        requestState === undefined ? params : { ...params, requestState },
        round
      ),
    deps.signal
  );
  const payload = jsonRpcResult(result);
  const error = jsonRpcError(result);
  const details: Record<string, unknown> = {
    probedTool: toolName,
    httpStatus: result.status,
    resultType: payload?.resultType,
    ...(retries > 0 ? { retries } : {}),
  };

  if (answeredInFrontOfServer(result)) {
    return couldNotRunResult(
      meta,
      inFrontOfServerMessage(`tools/call ${toolName}`, result),
      details
    );
  }
  // Refused for its headers: the call never reached the tool.
  if (isHeaderMismatch(result)) {
    return couldNotRunResult(
      meta,
      `The server refused the call to "${toolName}" for its headers (JSON-RPC -32020${
        error?.message ? `: ${error.message}` : ""
      }), so the tool never ran and asked for no input`,
      { ...details, jsonRpcCode: error?.code, jsonRpcMessage: error?.message }
    );
  }
  if (!payload) {
    return (
      (await deps.badArgs(toolName, probe.arguments, result.status)) ??
      couldNotRunResult(
        meta,
        `The server answered the call to "${toolName}" with ${
          error ? `JSON-RPC ${error.code}` : `HTTP ${result.status}`
        } instead of a result, so no input request was seen`,
        { ...details, jsonRpcCode: error?.code, jsonRpcMessage: error?.message }
      )
    );
  }
  // Every input_required answer carried only requestState: the server asked
  // for no input request, whether it then finished or kept answering so.
  if (stateOnly || (retries > 0 && payload.resultType !== "input_required")) {
    return notApplicableResult(
      meta,
      stateOnly
        ? `Tool "${toolName}" answered with only requestState through ${retries} retries and never sent inputRequests, so there is no input request to check.`
        : `Tool "${toolName}" answered with only requestState, then finished on the retry, so it sent no inputRequests to check.`,
      details
    );
  }
  // With no resultType a client reads the answer as complete, so it is not an
  // input_required answer whatever it carries. That gap is check 23's.
  if (payload.resultType === undefined && payload.inputRequests !== undefined) {
    return couldNotRunResult(
      meta,
      `Tool "${toolName}" answered with inputRequests but no resultType, so a client reads it as complete, not input_required. Check 23 grades the missing resultType.`,
      details
    );
  }
  if (payload.resultType !== "input_required") {
    if (payload.isError === true) {
      return (
        (await deps.badArgs(toolName, probe.arguments, result.status)) ??
        couldNotRunResult(
          meta,
          `Tool "${toolName}" returned a tool error instead of asking for input, so no input request was seen`,
          { ...details, toolError: true }
        )
      );
    }
    const text = `Your tool "${toolName}" finished without asking for input, so there was nothing to check. Select a tool that asks for input in setup, then run again.`;
    return couldNotRunResult(
      meta,
      `Tool "${toolName}" completed without asking for input, so no input request was seen`,
      { ...details, ...needsSetupDetails("inputRequiredProbe", text) }
    );
  }

  const requests = payload.inputRequests;
  const entries = Object.entries(asRecord(requests) ?? {});
  if (requests === undefined || (asRecord(requests) && entries.length === 0)) {
    return notApplicableResult(
      meta,
      `Tool "${toolName}" answered input_required without any inputRequests, so there is no input request to check.`,
      details
    );
  }

  const methods = Object.fromEntries(
    entries.map(([key, value]) => [key, asRecord(value)?.method])
  );
  const problems = asRecord(requests)
    ? entries.flatMap(([key, value]) => {
        const problem = inputRequestProblem(value);
        return problem ? [`"${key}" ${problem}`] : [];
      })
    : ["inputRequests is not a map of requests"];
  const graded = { ...details, inputRequests: methods };
  if (problems.length === 0) {
    return passedResult(meta, Date.now() - startedAt, graded);
  }
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam called tool "${toolName}", declaring elicitation, sampling and roots. The server answered input_required, and in its inputRequests ${problems.join(
      "; "
    )}. Each input request must be an elicitation/create, sampling/createMessage or roots/list request.`,
    graded
  );
}
