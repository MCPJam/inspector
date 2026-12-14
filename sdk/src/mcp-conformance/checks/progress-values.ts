/**
 * S304 (`progress-values-increase`), every revision: "The `progress` value
 * **MUST** increase with each notification, even if the total is unknown"
 * (2025-03-26 basic/utilities/progress.mdx:51, 2025-06-18 and 2025-11-25 :53,
 * 2026-07-28 basic/patterns/progress.mdx:62).
 *
 * A server only sends progress for a request that carries a `progressToken`,
 * and only while it works on it. Nothing in a tool's metadata says which call
 * is safe to make, so the check calls the tool the operator picked for it
 * (`progressProbe`) once, with a `progressToken`, and reads the
 * `notifications/progress` the server sends on that call's response.
 *
 * Progress that a 2025 server sends on its standalone GET stream instead of
 * the call's response is not seen. The check then finds fewer than two values
 * and is not applicable, which costs the server nothing.
 */

import { progressToolFor } from "../own-probe.js";
import { needsSetupDetails } from "../../conformance-input.js";
import {
  checkTimedOutDetails,
  checkTimedOutMessage,
} from "../../conformance-timeout.js";
import {
  badToolArgsMessage,
  checkToolArgs,
} from "../../conformance-tool-args.js";
import { legacyInitialize } from "../legacy-handshake.js";
import {
  DEFAULT_LEGACY_PROTOCOL_VERSION,
  answeredInFrontOfServer,
  dispatched,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcNotifications,
  jsonRpcResult,
  legacyHeaders,
  rawRequest,
  resumePolledStream,
  unbatched,
  unreadPolledAnswerMessage,
  type RawHttpResult,
} from "../raw-http.js";
import type { MCPCheckResult, RawHttpCheckContext } from "../types.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import { terminateSession } from "./transport.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The `tools/call` the operator picked for this check. */
export interface ProgressToolCall {
  toolName: string;
  arguments?: Record<string, unknown>;
}

/** What the grading needs from the revision it runs on. */
export interface ProgressProbe {
  tool: ProgressToolCall;
  signal?: AbortSignal;
  /** The run's `checkTimeout`, the deadline each request is read to. */
  checkTimeout: number;
  /** Sends the call with `params._meta.progressToken` set to `progressToken`. */
  callTool: (
    tool: ProgressToolCall,
    progressToken: string,
    id: number,
    attempts: RawHttpResult[]
  ) => Promise<RawHttpResult>;
  /**
   * The setup-gap verdict when the arguments do not fit the tool's own
   * `inputSchema`, else `undefined`.
   */
  badArgs: (
    toolName: string,
    args: Record<string, unknown> | undefined,
    httpStatus: number
  ) => Promise<MCPCheckResult | undefined>;
}

export const NO_PROGRESS_PROBE =
  "No progressProbe was given, so MCPJam has no request to ask progress for. To run this check, set progressProbe.toolName to a tool that reports progress while it works.";

/** The token the call carries. One call per run, so one token. */
export const PROGRESS_TOKEN = "mcpjam-progress-1";

/** No tool picked: a setup gap on the caller's side, not the server's. */
export function noProgressProbeResult(meta: CheckMetadata): MCPCheckResult {
  return couldNotRunResult(
    meta,
    NO_PROGRESS_PROBE,
    needsSetupDetails("progressProbe")
  );
}

/**
 * The `progress` values the response carries for `token`, in the order the
 * server sent them. A value that is not a number is left out:
 * `wire-schema-valid` grades the notification's shape.
 */
export function progressValues(
  result: RawHttpResult,
  token: string
): number[] {
  const values: number[] = [];
  for (const notification of jsonRpcNotifications(
    dispatched(unbatched(result))
  )) {
    if (notification.method !== "notifications/progress") continue;
    const params = notification.params;
    if (params === null || typeof params !== "object") continue;
    const { progressToken, progress } = params as Record<string, unknown>;
    if (progressToken !== token) continue;
    if (typeof progress === "number" && Number.isFinite(progress)) {
      values.push(progress);
    }
  }
  return values;
}

/** Index of the first value that does not rise above the one before it. */
function firstNotIncreasing(values: readonly number[]): number | undefined {
  for (let index = 1; index < values.length; index += 1) {
    if (!(values[index]! > values[index - 1]!)) return index;
  }
  return undefined;
}

/**
 * Whether the check's own deadline ended the call before its answer arrived,
 * or the server asked to be called back later than the deadline allowed.
 * Progress read before the cut can still show a violation, but it cannot pass
 * the rule: more progress may have followed.
 */
export function cutOffByDeadline(result: RawHttpResult): boolean {
  if (
    result.bodyTimedOut !== true &&
    result.resumed?.timedOut !== true &&
    result.resumed?.waitTooLong === undefined
  ) {
    return false;
  }
  const delivered = dispatched(unbatched(result));
  return (
    jsonRpcResult(delivered) === undefined &&
    jsonRpcError(delivered) === undefined
  );
}

/**
 * The verdict for a call that did not complete, or `undefined` when it
 * returned a result: a gateway answered, the arguments do not fit the tool,
 * the tool reported an error, or the server refused the call. Such a call may
 * have been the one to send progress, so the rule went unchecked rather than
 * not applying.
 */
export async function callProblemResult(
  meta: CheckMetadata,
  probe: ProgressProbe,
  result: RawHttpResult,
  details: Record<string, unknown>,
  unknown: string,
  toolErrorWhen: string
): Promise<MCPCheckResult | undefined> {
  const { tool } = probe;
  const split = unbatched(result);
  if (answeredInFrontOfServer(split)) {
    return couldNotRunResult(
      meta,
      `${inFrontOfServerMessage(`tools/call ${tool.toolName}`, result)}, so ${unknown}.`,
      details
    );
  }
  if (cutOffByDeadline(result)) {
    const unread = unreadPolledAnswerMessage(result.resumed);
    return unread
      ? couldNotRunResult(meta, unread, details)
      : couldNotRunResult(meta, checkTimedOutMessage(probe.checkTimeout), {
          ...details,
          ...checkTimedOutDetails(probe.checkTimeout),
        });
  }
  const delivered = dispatched(split);
  const payload = jsonRpcResult(delivered);
  if (payload !== undefined && payload.isError !== true) return undefined;
  const setup = await probe.badArgs(
    tool.toolName,
    tool.arguments,
    result.status
  );
  if (setup) return setup;
  if (payload?.isError === true) {
    return couldNotRunResult(
      meta,
      `tools/call ${tool.toolName} reported a tool error ${toolErrorWhen}.`,
      { ...details, toolError: true }
    );
  }
  const error = jsonRpcError(delivered);
  const problem = error
    ? `tools/call ${tool.toolName} was refused with HTTP ${result.status} and ${error.code} (${error.message})`
    : `tools/call ${tool.toolName} returned HTTP ${result.status} with no JSON-RPC result`;
  return couldNotRunResult(meta, `${problem}, so ${unknown}.`, details);
}

export async function gradeProgressValues(
  meta: CheckMetadata,
  startedAt: number,
  probe: ProgressProbe
): Promise<MCPCheckResult> {
  const { tool } = probe;
  const token = PROGRESS_TOKEN;
  const attempts: RawHttpResult[] = [];
  let result: RawHttpResult | undefined;
  let callError: unknown;
  try {
    result = await probe.callTool(tool, token, 8304, attempts);
  } catch (error) {
    probe.signal?.throwIfAborted();
    callError = error;
  }

  // Each retry starts a new sequence. A later answer (or transport error)
  // cannot undo a violation already observed on a refused attempt.
  const evidence = (response: RawHttpResult) => ({
    probedTool: tool.toolName,
    progressToken: token,
    progressValues: progressValues(response, token),
    httpStatus: response.status,
  });
  if (result && attempts.length === 0) attempts.push(result);
  let pass: MCPCheckResult | undefined;
  for (const attempt of attempts) {
    const details = evidence(attempt);
    const values = details.progressValues;
    if (values.length < 2) continue;
    const at = firstNotIncreasing(values);
    if (at === undefined) {
      if (!cutOffByDeadline(attempt)) {
        pass = passedResult(meta, Date.now() - startedAt, details);
      }
      continue;
    }
    return failedResult(
      meta,
      Date.now() - startedAt,
      `MCPJam called ${tool.toolName} with progressToken "${token}". The server sent progress ${values.join(", ")}: ${values[at]} after ${values[at - 1]} does not increase. Each progress notification must carry a higher progress value than the one before.`,
      details
    );
  }
  if (pass) return pass;
  if (!result) {
    return couldNotRunResult(
      meta,
      `tools/call ${tool.toolName} did not complete (${errorMessage(callError)}), so whether the server's progress values increase is unknown.`,
      { probedTool: tool.toolName }
    );
  }

  const details = evidence(result);
  const values = details.progressValues;
  const problem = await callProblemResult(
    meta,
    probe,
    result,
    details,
    "whether the server's progress values increase is unknown",
    "before two progress updates arrived"
  );
  if (problem) return problem;
  return notApplicableResult(
    meta,
    `${tool.toolName} brought ${values.length} progress notification${values.length === 1 ? "" : "s"} for its token. With fewer than two there is no sequence to check. To run this check, pick a tool that reports progress at least twice.`,
    details
  );
}

/** Grades one probe of the operator's progress tool. */
export type ProgressGrader = (
  probe: ProgressProbe,
  startedAt: number
) => Promise<MCPCheckResult>;

/**
 * The 2025 probe: a session of its own (`initialize`, `initialized`), the
 * calls `grade` makes, and the DELETE that ends the session.
 */
export async function runLegacyProgressCheck(
  ctx: RawHttpCheckContext,
  meta: CheckMetadata,
  grade: ProgressGrader,
  observeCompletion = false
): Promise<MCPCheckResult> {
  const startedAt = Date.now();
  const protocolVersion =
    ctx.config.protocolVersion ?? DEFAULT_LEGACY_PROTOCOL_VERSION;
  const tool = progressToolFor(ctx.config, meta.id);
  if (!tool) return noProgressProbeResult(meta);

  let sessionId: string | undefined;
  let negotiatedVersion: string | undefined;
  try {
    const handshake = await legacyInitialize(ctx);
    ({ sessionId, negotiatedVersion } = handshake);
    if (handshake.stop !== undefined) {
      return couldNotRunResult(
        meta,
        handshake.stop.message,
        handshake.stop.details
      );
    }
    const initialized = jsonRpcResult(handshake.result);
    if (initialized === undefined) {
      return couldNotRunResult(
        meta,
        `initialize did not return a usable result (HTTP ${handshake.result.status}), so whether the server has tools to call is unknown`,
        { httpStatus: handshake.result.status }
      );
    }
    const capabilities = initialized.capabilities;
    if (
      capabilities === null ||
      typeof capabilities !== "object" ||
      (capabilities as Record<string, unknown>).tools === undefined
    ) {
      return notApplicableResult(
        meta,
        "Server does not advertise the tools capability"
      );
    }

    return await grade(
      {
        tool,
        signal: ctx.config.signal,
        checkTimeout: ctx.config.checkTimeout,
        callTool: async (fixture, progressToken, id) => {
          const response = await rawRequest(ctx, {
            headers: legacyHeaders({ protocolVersion, sessionId }),
            observeSse: true,
            body: {
              jsonrpc: "2.0",
              id,
              method: "tools/call",
              params: {
                name: fixture.toolName,
                arguments: fixture.arguments ?? {},
                _meta: { progressToken },
              },
            },
          });
          // A local deadline is not a server handoff to polling.
          if (response.bodyTimedOut) return response;
          // A 2025-03-26 answer may come inside a batch with the progress.
          return await resumePolledStream(ctx, response, {
            sessionId,
            protocolVersion,
            acceptBatchedReplies: true,
            inspectAllMessages: observeCompletion,
            requireMatchingResponseId: observeCompletion,
          });
        },
        badArgs: async (toolName, args, httpStatus) => {
          // On a 401 the login is the gap to report, not the arguments.
          if (httpStatus === 401) return undefined;
          const tool = ctx.surface?.tools.find(
            (entry) => entry.name === toolName
          );
          const verdict = checkToolArgs(tool?.inputSchema, args ?? {});
          if (verdict.verdict !== "invalid") return undefined;
          const text = badToolArgsMessage(toolName, verdict.message);
          return couldNotRunResult(meta, text, {
            probedTool: toolName,
            argsProblem: verdict.message,
            ...needsSetupDetails("progressProbe", text),
          });
        },
      },
      startedAt
    );
  } catch (error) {
    // A cancelled run is not a verdict.
    ctx.config.signal?.throwIfAborted();
    return couldNotRunResult(
      meta,
      `A request this check sent did not complete (${errorMessage(error)}), so no progress notifications could be read`
    );
  } finally {
    // The session was this check's own: it is ended whatever the verdict.
    await terminateSession(ctx, sessionId, negotiatedVersion);
  }
}
