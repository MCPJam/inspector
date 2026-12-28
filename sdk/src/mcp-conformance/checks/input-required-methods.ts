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
 * It grades the shared `server/discover` and declared list calls, the same
 * ones checks 23 and S041 read: they are sent once per run, by whichever of
 * these checks runs first, so S147 alone still sends them. Once every family
 * has run, it also grades every other result the run got off the wire
 * (`withRecordedInputRequiredMethods`).
 */

import {
  checkTimedOutDetails,
  checkTimedOutMessage,
} from "../../conformance-timeout.js";
import type { MCPCheckResult } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { jsonRpcResult, type RawHttpResult } from "../raw-http.js";
import { BLOCKED_BY_DETAIL } from "../../conformance-blocked.js";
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

/**
 * The run reads a probe's body until the check timer ends it, so an answer
 * whose stream stayed open (allowed: the final response only SHOULD end the
 * stream) is lost the same way as one whose stream was dropped.
 */
function unreadMessage(methods: readonly string[], bodyError: string): string {
  const list = methods.join(", ");
  return methods.length === 1
    ? `The answer to ${list} could not be read in full (${bodyError}), so its resultType is unknown: its stream stayed open past the check timer, or it was dropped.`
    : `The answers to ${list} could not be read in full (${bodyError}), so their resultTypes are unknown: their streams stayed open past the check timer, or they were dropped.`;
}

/** The answers whose body could not be read, on a could-not-run. */
const UNREAD_METHODS_DETAIL = "unreadMethods";

/**
 * The details that say why S147 could not run: the timeout marker, which the
 * inspector reads whatever the status (it tags the row "Timed out"), and the
 * unread answers. A could-not-run the wire turns into a failure drops them.
 */
const COULD_NOT_RUN_DETAILS: ReadonlySet<string> = new Set([
  ...Object.keys(checkTimedOutDetails(0)),
  UNREAD_METHODS_DETAIL,
]);

function withoutCouldNotRunDetails(
  details: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(details).filter(([key]) => !COULD_NOT_RUN_DETAILS.has(key))
  );
}

export function runInputRequiredMethodsCheck(
  meta: CheckMetadata,
  probes: Array<{ method: string; result: RawHttpResult }>,
  startedAt: number
): MCPCheckResult {
  const resultTypes: Record<string, string> = {};
  const offending: string[] = [];
  // Answers whose body was cut off (the run's timer, a dropped stream): their
  // resultType is unknown, unlike a JSON-RPC error, which has none to grade.
  const unread: Array<{ method: string; bodyError: string }> = [];
  for (const { method, result } of probes) {
    const payload = jsonRpcResult(result);
    if (!payload) {
      if (result.bodyError !== undefined) {
        unread.push({ method, bodyError: result.bodyError });
      }
      continue;
    }
    resultTypes[method] = shown(payload.resultType);
    if (payload.resultType === "input_required" && !mayAskForInput(method)) {
      offending.push(method);
    }
  }

  // `resultTypes` in the details marks a result this check reached itself,
  // which `withRecordedInputRequiredMethods` may extend with the wire.
  const details = { resultTypes };
  if (offending.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      failureMessage(offending),
      details
    );
  }
  if (unread.length > 0) {
    const methods = unread.map((entry) => entry.method);
    return couldNotRunResult(
      meta,
      unreadMessage(methods, unread[0]!.bodyError),
      { ...details, [UNREAD_METHODS_DETAIL]: methods }
    );
  }
  if (Object.keys(resultTypes).length === 0) {
    return couldNotRunResult(
      meta,
      "No modern result could be obtained to check for input_required"
    );
  }
  return passedResult(meta, Date.now() - startedAt, details);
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
  // Keep what was seen, so a violation the wire shows later still fails.
  const resultTypes = asRecord(graded?.details?.resultTypes) ?? {};
  return why.unreachable !== undefined
    ? couldNotRunResult(
        meta,
        `A request could not reach the server, so its result is unknown: ${why.unreachable}`,
        { resultTypes }
      )
    : couldNotRunResult(meta, checkTimedOutMessage(why.checkTimeout), {
        ...checkTimedOutDetails(why.checkTimeout),
        resultTypes,
      });
}

/**
 * Whether the wire may change S147's result: only a result the check reached
 * itself (marked by `resultTypes`). A pass or fail is extended. A could-not-run
 * (a probe timed out, was unreachable or cut off) turns into a fail when the
 * wire shows a violation, since a failure already seen beats an unseen result,
 * and never into a pass. A skip (no readable discovery, a 2025 run), a check
 * blocked by Server Discover and a failure from outside the check (the
 * runner's catch-all) stay as they are.
 */
function wireMayExtend(check: MCPCheckResult): boolean {
  if (asRecord(check.details?.resultTypes) === undefined) return false;
  if (check.status === "passed" || check.status === "failed") return true;
  return (
    check.status === "skipped" &&
    check.skipReason === "could-not-run" &&
    check.details?.[BLOCKED_BY_DETAIL] === undefined
  );
}

/**
 * After every family has run, add the results the run got off the wire to
 * S147's result: `completion/complete`, `ping`, `tasks/get`, a later page or
 * relist of a list the check read itself, and any other request outside the
 * three. Every answer counts, not one per method. Only answers to a request
 * sent at the run's protocol version count. See `wireMayExtend` for which
 * results the wire may change.
 *
 * Only JSON answers reach the recorder with a body: the client checks record
 * an event-stream answer head-only, so a `completion/complete` answered over
 * SSE is not graded here.
 */
export function withRecordedInputRequiredMethods(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[],
  protocolVersion: string
): MCPCheckResult[] {
  const index = checks.findIndex((check) => check.id === CHECK_ID);
  const check = checks[index];
  if (!check || !wireMayExtend(check)) return checks;

  // Each method's resultTypes, the check's own grade first.
  const seen = new Map<string, Set<string>>();
  for (const [method, value] of Object.entries(
    asRecord(check.details?.resultTypes) ?? {}
  )) {
    seen.set(method, new Set([shown(value)]));
  }
  let added = false;
  for (const entry of observations) {
    const result = asRecord(asRecord(entry.message)?.result);
    const method = entry.requestMethod;
    if (
      result === undefined ||
      method === undefined ||
      entry.unmatchedId ||
      entry.requestProtocolVersion !== protocolVersion ||
      mayAskForInput(method)
    ) {
      continue;
    }
    const values = seen.get(method) ?? new Set<string>();
    const value = shown(result.resultType);
    if (!values.has(value)) added = true;
    values.add(value);
    seen.set(method, values);
  }
  if (!added) return checks;

  const resultTypes: Record<string, string> = {};
  const offending: string[] = [];
  for (const [method, values] of seen) {
    resultTypes[method] = [...values].join(", ");
    if (values.has("input_required")) offending.push(method);
  }
  // A could-not-run with nothing to fail stays as it was.
  if (offending.length === 0 && check.status === "skipped") return checks;

  const details = { ...check.details, resultTypes };
  const meta = {
    id: check.id,
    category: check.category,
    title: check.title,
    description: check.description,
  };
  const next: MCPCheckResult =
    offending.length === 0
      ? { ...check, details }
      : failedResult(
          meta,
          check.durationMs,
          failureMessage(offending),
          withoutCouldNotRunDetails(details)
        );
  const out = [...checks];
  out[index] = next;
  return out;
}
