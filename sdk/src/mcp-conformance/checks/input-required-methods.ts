/**
 * S147 (`modern-input-required-only-on-mrtr-methods`), 2026-07-28
 * basic/patterns/mrtr.mdx:192: servers MAY answer `prompts/get`,
 * `resources/read` and `tools/call` with an `InputRequiredResult`, and
 * "Servers **MUST NOT** send `InputRequiredResult` responses on any other
 * client requests."
 *
 * So `server/discover`, a list call or `completion/complete` answered with
 * `resultType: "input_required"` breaks the rule: the client did not send a
 * request it can retry with input, and does not know what to do with one.
 *
 * The check sends nothing of its own. It grades the results the resultType
 * checks already collect (`server/discover` and the declared list calls), and
 * once every family has run, every other result the run got off the wire
 * (`withRecordedInputRequiredMethods`).
 */

import {
  checkTimedOutDetails,
  checkTimedOutMessage,
} from "../../conformance-timeout.js";
import type { MCPCheckResult } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { jsonRpcResult, type RawHttpResult } from "../raw-http.js";
import { couldNotRunResult, failedResult, passedResult } from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

const CHECK_ID = "modern-input-required-only-on-mrtr-methods";

/** The client requests a server may answer with `input_required`. */
export const INPUT_REQUIRED_METHODS = [
  "prompts/get",
  "resources/read",
  "tools/call",
] as const;

function mayAskForInput(method: string): boolean {
  return (INPUT_REQUIRED_METHODS as readonly string[]).includes(method);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A `resultType` as shown in the details: strings as they are, else JSON. */
function shown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "<missing>";
  try {
    return JSON.stringify(value) ?? "<unprintable>";
  } catch {
    return "<unprintable>";
  }
}

function failureMessage(methods: readonly string[]): string {
  const list = methods.join(", ");
  return `The server answered ${list} with resultType "input_required". Only prompts/get, resources/read and tools/call may ask the client for input; every other request must get its result.`;
}

export function runInputRequiredMethodsCheck(
  meta: CheckMetadata,
  probes: Array<{ method: string; result: RawHttpResult }>,
  startedAt: number
): MCPCheckResult {
  const resultTypes: Record<string, string> = {};
  const offending: string[] = [];
  for (const { method, result } of probes) {
    const payload = jsonRpcResult(result);
    if (!payload) continue;
    resultTypes[method] = shown(payload.resultType);
    if (payload.resultType === "input_required" && !mayAskForInput(method)) {
      offending.push(method);
    }
  }

  if (Object.keys(resultTypes).length === 0) {
    return couldNotRunResult(
      meta,
      "No modern result could be obtained to check for input_required"
    );
  }
  const details = { resultTypes };
  return offending.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        failureMessage(offending),
        details
      )
    : passedResult(meta, Date.now() - startedAt, details);
}

/**
 * When a probe got no answer (the run's timer ended it, or it never reached
 * the server): the failure the results seen before it already show, if any.
 * Without one the check could not run, since the unseen result may hold it.
 */
export function unansweredInputRequiredResult(
  meta: CheckMetadata,
  seen: Array<{ method: string; result: RawHttpResult }> | undefined,
  startedAt: number,
  why: { unreachable?: string; checkTimeout: number }
): MCPCheckResult {
  const graded = seen?.length
    ? runInputRequiredMethodsCheck(meta, seen, startedAt)
    : undefined;
  if (graded?.status === "failed") return graded;
  return why.unreachable !== undefined
    ? couldNotRunResult(
        meta,
        `The server could not be reached, so no result was seen: ${why.unreachable}`
      )
    : couldNotRunResult(
        meta,
        checkTimedOutMessage(why.checkTimeout),
        checkTimedOutDetails(why.checkTimeout)
      );
}

/**
 * After every family has run, add the results the run got off the wire to
 * S147's verdict: `completion/complete`, `ping`, `tasks/get` and any other
 * request outside the three. Only answers to a request sent at the run's
 * protocol version count, and a method the check already graded keeps its own
 * grade. Only a verdict the check reached itself (pass or fail) is extended:
 * a skip (no readable discovery, a 2025 run) stays as it is.
 */
export function withRecordedInputRequiredMethods(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[],
  protocolVersion: string
): MCPCheckResult[] {
  const index = checks.findIndex((check) => check.id === CHECK_ID);
  const check = checks[index];
  if (!check || (check.status !== "passed" && check.status !== "failed")) {
    return checks;
  }

  const graded = asRecord(check.details?.resultTypes) ?? {};
  const seen = new Map<string, Set<string>>();
  const offending = new Set<string>();
  for (const entry of observations) {
    const result = asRecord(asRecord(entry.message)?.result);
    const method = entry.requestMethod;
    if (
      result === undefined ||
      method === undefined ||
      entry.unmatchedId ||
      entry.requestProtocolVersion !== protocolVersion ||
      mayAskForInput(method) ||
      method in graded
    ) {
      continue;
    }
    const values = seen.get(method) ?? new Set<string>();
    values.add(shown(result.resultType));
    seen.set(method, values);
    if (result.resultType === "input_required") offending.add(method);
  }
  if (seen.size === 0) return checks;

  const resultTypes: Record<string, unknown> = { ...graded };
  for (const [method, values] of seen) {
    resultTypes[method] = [...values].join(", ");
  }
  const details = { ...check.details, resultTypes };
  const meta = {
    id: check.id,
    category: check.category,
    title: check.title,
    description: check.description,
  };
  let next: MCPCheckResult;
  if (offending.size === 0) {
    next = { ...check, details };
  } else {
    const message = failureMessage([...offending]);
    next = failedResult(
      meta,
      check.durationMs,
      check.status === "failed" && check.error?.message
        ? `${check.error.message} ${message}`
        : message,
      details
    );
  }
  const out = [...checks];
  out[index] = next;
  return out;
}
