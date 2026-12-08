/**
 * S304 (`progress-values-increase`), every revision: "The `progress` value
 * **MUST** increase with each notification, even if the total is unknown"
 * (2025-03-26 basic/utilities/progress.mdx:51, 2025-06-18 and 2025-11-25 :53,
 * 2026-07-28 basic/patterns/progress.mdx:62).
 *
 * A server only sends progress for a request that carries a `progressToken`,
 * and only while it works on it. Nothing in a tool's metadata says which call
 * is safe to make, so the check sends the operator's `fixtures.toolCalls`, in
 * order, each with its own token, and reads the `notifications/progress` the
 * server sends on that call's response. The first call that brings two or more
 * values for its token is graded, and no further call is sent.
 *
 * Progress that a 2025 server sends on its standalone GET stream instead of
 * the call's response is not seen. The check then finds fewer than two values
 * and is not applicable, which costs the server nothing.
 */

import { needsSetupDetails } from "../../conformance-input.js";
import {
  badToolArgsMessage,
  checkToolArgs,
} from "../../conformance-tool-args.js";
import { legacyInitialize } from "../legacy-handshake.js";
import {
  DEFAULT_LEGACY_PROTOCOL_VERSION,
  answeredInFrontOfServer,
  inFrontOfServerMessage,
  jsonRpcError,
  jsonRpcNotifications,
  jsonRpcResult,
  legacyHeaders,
  rawRequest,
  resumePolledStream,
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

/** One `tools/call` the operator said is safe to make. */
export interface ProgressToolCall {
  toolName: string;
  arguments?: Record<string, unknown>;
}

/** What the grading needs from the revision it runs on. */
export interface ProgressProbe {
  fixtures: readonly ProgressToolCall[];
  signal?: AbortSignal;
  /** Sends the call with `params._meta.progressToken` set to `progressToken`. */
  callTool: (
    fixture: ProgressToolCall,
    progressToken: string,
    id: number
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

export const NO_PROGRESS_TOOL_CALL =
  "No tool call was given, so MCPJam has no request to ask progress for. To run this check, add a fixtures.toolCalls entry for a tool that reports progress while it works.";

/** The token for the `index`th call: unique within the run, as the spec asks. */
export function progressTokenFor(index: number): string {
  return `mcpjam-progress-${index + 1}`;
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
  for (const notification of jsonRpcNotifications(result)) {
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

/** A call that brought fewer than two values, and why. */
interface UngradedCall {
  toolName: string;
  values: number;
  /** Set when the call itself did not complete; the tool may not have run. */
  problem?: string;
  httpStatus?: number;
  args?: Record<string, unknown>;
}

export async function gradeProgressValues(
  meta: CheckMetadata,
  startedAt: number,
  probe: ProgressProbe
): Promise<MCPCheckResult> {
  if (probe.fixtures.length === 0) {
    return notApplicableResult(meta, NO_PROGRESS_TOOL_CALL);
  }

  const ungraded: UngradedCall[] = [];
  let id = 8304;
  for (const [index, fixture] of probe.fixtures.entries()) {
    const token = progressTokenFor(index);
    let result: RawHttpResult;
    try {
      result = await probe.callTool(fixture, token, id++);
    } catch (error) {
      probe.signal?.throwIfAborted();
      ungraded.push({
        toolName: fixture.toolName,
        values: 0,
        problem: `tools/call ${fixture.toolName} did not complete (${errorMessage(error)})`,
      });
      continue;
    }

    const values = progressValues(result, token);
    const details = {
      probedTool: fixture.toolName,
      progressToken: token,
      progressValues: values,
      httpStatus: result.status,
    };
    // Two values are enough to judge, whatever the call's own answer was: the
    // rule binds every notification the server sends.
    if (values.length >= 2) {
      const at = firstNotIncreasing(values);
      if (at === undefined) {
        return passedResult(meta, Date.now() - startedAt, details);
      }
      return failedResult(
        meta,
        Date.now() - startedAt,
        `MCPJam called ${fixture.toolName} with progressToken "${token}". The server sent progress ${values.join(", ")}: ${values[at]} after ${values[at - 1]} does not increase. Each progress notification must carry a higher progress value than the one before.`,
        details
      );
    }

    if (answeredInFrontOfServer(result)) {
      ungraded.push({
        toolName: fixture.toolName,
        values: values.length,
        problem: inFrontOfServerMessage(`tools/call ${fixture.toolName}`, result),
        httpStatus: result.status,
      });
      continue;
    }
    if (jsonRpcResult(result) === undefined) {
      const error = jsonRpcError(result);
      ungraded.push({
        toolName: fixture.toolName,
        values: values.length,
        problem: error
          ? `tools/call ${fixture.toolName} was refused with HTTP ${result.status} and ${error.code} (${error.message})`
          : `tools/call ${fixture.toolName} returned HTTP ${result.status} with no JSON-RPC result`,
        httpStatus: result.status,
        args: fixture.arguments,
      });
      continue;
    }
    ungraded.push({ toolName: fixture.toolName, values: values.length });
  }

  const counts = Object.fromEntries(
    ungraded.map((call) => [call.toolName, call.values])
  );
  // A call that did not complete may have been the one to report progress,
  // so the rule went unchecked rather than not applying.
  const failedCall = ungraded.find((call) => call.problem !== undefined);
  if (failedCall) {
    if (failedCall.httpStatus !== undefined) {
      const setup = await probe.badArgs(
        failedCall.toolName,
        failedCall.args,
        failedCall.httpStatus
      );
      if (setup) return setup;
    }
    return couldNotRunResult(
      meta,
      `${failedCall.problem}, so whether the server's progress values increase is unknown.`,
      { progressNotifications: counts }
    );
  }
  const calls = ungraded
    .map((call) => `${call.toolName} (${call.values})`)
    .join(", ");
  return notApplicableResult(
    meta,
    `No tool call brought two or more progress notifications for its token: ${calls}. With fewer than two there is no sequence to check. To run this check, add a fixtures.toolCalls entry for a tool that reports progress at least twice.`,
    { progressNotifications: counts }
  );
}

/**
 * The 2025 probe: a session of its own (`initialize`, `initialized`), the
 * calls, and the DELETE that ends the session.
 */
export async function runLegacyProgressValuesCheck(
  ctx: RawHttpCheckContext,
  meta: CheckMetadata
): Promise<MCPCheckResult> {
  const startedAt = Date.now();
  const protocolVersion =
    ctx.config.protocolVersion ?? DEFAULT_LEGACY_PROTOCOL_VERSION;
  if (ctx.config.fixtures.toolCalls.length === 0) {
    return notApplicableResult(meta, NO_PROGRESS_TOOL_CALL);
  }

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

    return await gradeProgressValues(meta, startedAt, {
      fixtures: ctx.config.fixtures.toolCalls,
      signal: ctx.config.signal,
      callTool: async (fixture, progressToken, id) =>
        await resumePolledStream(
          ctx,
          await rawRequest(ctx, {
            headers: legacyHeaders({ protocolVersion, sessionId }),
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
          }),
          { sessionId, protocolVersion }
        ),
      badArgs: async (toolName, args, httpStatus) => {
        // On a 401 the login is the gap to report, not the arguments.
        if (httpStatus === 401) return undefined;
        const tool = ctx.surface?.tools.find((entry) => entry.name === toolName);
        const verdict = checkToolArgs(tool?.inputSchema, args ?? {});
        if (verdict.verdict !== "invalid") return undefined;
        const text = badToolArgsMessage(toolName, verdict.message);
        return couldNotRunResult(meta, text, {
          probedTool: toolName,
          argsProblem: verdict.message,
          ...needsSetupDetails("toolCallProbe", text),
        });
      },
    });
  } catch (error) {
    // A cancelled run is not a verdict.
    ctx.config.signal?.throwIfAborted();
    return couldNotRunResult(
      meta,
      `A request this check sent did not complete (${errorMessage(error)}), so no progress values could be read`
    );
  } finally {
    // The session was this check's own: it is ended whatever the verdict.
    await terminateSession(ctx, sessionId, negotiatedVersion);
  }
}
