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
 * capabilities with every sub-feature (form and URL elicitation, sampling with
 * tools) so that any request of the three kinds may be asked for: an
 * undeclared one would draw -32021 instead (mrtr.mdx:246). A state-only
 * answer is retried with its `requestState`, as a client does.
 *
 * S132 grades only each request's `method`. The shape of the map and of each
 * request's params is the schema's, so Wire Schema Valid grades it.
 */

import { isRequestTimeoutError } from "../../conformance-timeout.js";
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
  timedOutResult,
} from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The method of each request kind `inputRequests` may hold. */
export const INPUT_REQUEST_METHODS = [
  "elicitation/create",
  "sampling/createMessage",
  "roots/list",
] as const;

/**
 * The client capabilities the probe declares: every kind may be asked for.
 * Bare `elicitation: {}` means form mode only (client/elicitation.mdx), and
 * sampling with tools needs `sampling.tools` (client/sampling.mdx).
 */
export const INPUT_REQUEST_CAPABILITIES = {
  elicitation: { form: {}, url: {} },
  sampling: { tools: {} },
  roots: {},
};

const NO_PROBE =
  "No inputRequiredProbe was given, so no tool was called that asks for input. To run this check, set inputRequiredProbe.toolName to a tool that asks the user for input.";
const NO_PROBE_HINT =
  "Select a tool that asks for input in setup, then run again.";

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

/**
 * Run S132, reading a request the check's timer ended (server/discover or the
 * tool call) as could-not-run: it saw no input request, so it is no failure.
 * The run's own abort still ends the run.
 */
export async function couldNotRunOnTimeout(
  meta: CheckMetadata,
  config: { checkTimeout: number; signal?: AbortSignal },
  run: () => Promise<MCPCheckResult>
): Promise<MCPCheckResult> {
  try {
    return await run();
  } catch (error) {
    config.signal?.throwIfAborted();
    if (
      isRequestTimeoutError(error) ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      return timedOutResult(meta, config.checkTimeout);
    }
    throw error;
  }
}

export async function runInputRequestKindsCheck(
  meta: CheckMetadata,
  startedAt: number,
  deps: {
    probe: InputRequestProbe | undefined;
    /** `capabilities` of the server/discover result, as the server sent it. */
    capabilities: unknown;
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
  if (!probe) {
    return couldNotRunResult(
      meta,
      NO_PROBE,
      needsSetupDetails("inputRequiredProbe", NO_PROBE_HINT)
    );
  }
  const capabilities = asRecord(deps.capabilities);
  if (!capabilities) {
    return couldNotRunResult(
      meta,
      "server/discover returned no capabilities object, so whether the server serves tools is unknown and no tool was called"
    );
  }
  if (capabilities.tools === undefined) {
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
  // for no input request, whether it then finished or kept answering so. A
  // tool error or a missing resultType on the retry goes on to the branches
  // below, as on the first round.
  if (
    stateOnly ||
    (retries > 0 &&
      payload.resultType === "complete" &&
      payload.isError !== true)
  ) {
    return notApplicableResult(
      meta,
      stateOnly
        ? `Tool "${toolName}" answered with only requestState through ${retries} retries and never sent inputRequests, so there is no input request to check.`
        : `Tool "${toolName}" answered with only requestState, then finished on the retry, so it sent no inputRequests to check.`,
      details
    );
  }
  // With no resultType a client reads the answer as complete, so it is not an
  // input_required answer whatever it carries. Modern Result Type grades it.
  if (payload.resultType === undefined && payload.inputRequests !== undefined) {
    return couldNotRunResult(
      meta,
      `Tool "${toolName}" answered with inputRequests but no resultType, so a client reads it as complete, not input_required. Modern Result Type grades the missing resultType.`,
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

  // Not a map: there is no request method to read. Its shape is the schema's.
  if (!asRecord(requests)) {
    return couldNotRunResult(
      meta,
      `Tool "${toolName}" answered input_required with inputRequests that is not a map of requests, so no request method could be read. Wire Schema Valid grades its shape.`,
      details
    );
  }

  const methods = Object.fromEntries(
    entries.map(([key, value]) => [key, asRecord(value)?.method])
  );
  const problems = entries.flatMap(([key, value]) => {
    const problem = inputRequestProblem(value);
    return problem ? [`"${key}" ${problem}`] : [];
  });
  const graded = { ...details, inputRequests: methods };
  if (problems.length === 0) {
    return passedResult(meta, Date.now() - startedAt, graded);
  }
  return failedResult(
    meta,
    Date.now() - startedAt,
    `MCPJam called tool "${toolName}", declaring elicitation (form and URL), sampling (with tools) and roots. The server answered input_required, and in its inputRequests ${problems.join(
      "; "
    )}. Each input request must be an elicitation/create, sampling/createMessage or roots/list request.`,
    graded
  );
}
