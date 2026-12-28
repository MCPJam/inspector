import { ProtocolError } from "@modelcontextprotocol/client";
import { deepJsonSafe } from "../../json-safe.js";
import {
  blockedByDetails,
  blockedByMessage,
} from "../../conformance-blocked.js";
import {
  checkTimedOutDetails,
  checkTimedOutMessage,
  isRequestTimeoutError,
} from "../../conformance-timeout.js";
import type {
  MCPCheckSkipReason, MCPCheckEra, MCPCheckId, MCPCheckResult } from "../types.js";
import { CHECK_ERAS, CHECK_FIRST_PROTOCOL_VERSION } from "../types.js";

type CheckMetadata = Pick<
  MCPCheckResult,
  "id" | "category" | "title" | "description"
>;

export function passedResult(
  check: CheckMetadata,
  durationMs: number,
  details?: Record<string, unknown>,
): MCPCheckResult {
  return {
    ...check,
    status: "passed",
    durationMs,
    details,
  };
}

export function failedResult(
  check: CheckMetadata,
  durationMs: number,
  message: string,
  details?: Record<string, unknown>,
  errorDetails?: unknown,
): MCPCheckResult {
  return {
    ...check,
    status: "failed",
    durationMs,
    error: {
      message,
      // Raw thrown values are often class instances (e.g. MCPAuthError), and
      // the persistence layer rejects those wholesale — one live instance in
      // `errorDetails` used to destroy the entire finished report at the
      // Convex write. Reports carry plain JSON data only.
      details: deepJsonSafe(errorDetails),
    },
    details,
  };
}

function skipped(
  check: CheckMetadata,
  skipReason: MCPCheckSkipReason,
  message: string,
  details?: Record<string, unknown>,
): MCPCheckResult {
  return {
    ...check,
    status: "skipped",
    skipReason,
    durationMs: 0,
    error: {
      message,
    },
    details,
  };
}

/**
 * The requirement cannot apply to THIS server, so nothing is left unverified:
 * an era-gated check on another protocol version, a capability the server
 * never advertised, a localhost-only requirement against a remote target. A
 * run may still legitimately pass with these.
 */
export function notApplicableResult(
  check: CheckMetadata,
  message: string,
  details?: Record<string, unknown>,
): MCPCheckResult {
  return skipped(check, "not-applicable", message, details);
}

/**
 * The requirement DOES apply here, but the run could not exercise it — a
 * broken session, no suitable subject, an opt-in probe the caller did not
 * supply. The obligation is untested, so the run reports `incomplete` and can
 * never claim conformance.
 */
export function couldNotRunResult(
  check: CheckMetadata,
  message: string,
  details?: Record<string, unknown>,
): MCPCheckResult {
  return skipped(check, "could-not-run", message, details);
}

/**
 * The check never ran because an earlier check broke. Still `could-not-run`
 * (the server is why it never ran), but the message names the check to look
 * at first.
 */
export function blockedResult(
  check: CheckMetadata,
  blocker: Pick<CheckMetadata, "id" | "title">,
  details?: Record<string, unknown>,
): MCPCheckResult {
  return couldNotRunResult(check, blockedByMessage(blocker.title), {
    ...details,
    ...blockedByDetails(blocker.id),
  });
}

/**
 * The server did not answer within the check's time limit. The requirement
 * went untested, so it could not run; it is not a failure.
 */
export function timedOutResult(
  check: CheckMetadata,
  timeoutMs: number
): MCPCheckResult {
  return couldNotRunResult(
    check,
    checkTimedOutMessage(timeoutMs),
    checkTimedOutDetails(timeoutMs)
  );
}

/** What a client-backed check reports for an error its request threw. */
export function caughtErrorResult(
  check: CheckMetadata,
  startedAt: number,
  error: unknown,
  timeoutMs: number
): MCPCheckResult {
  if (isRequestTimeoutError(error)) return timedOutResult(check, timeoutMs);
  return failedResult(
    check,
    Date.now() - startedAt,
    errorMessage(error),
    undefined,
    error
  );
}

/**
 * A list call the server answered with a JSON-RPC error. On 2026-07-28 a
 * declared list MUST respond ("Servers that declare the `tools` capability
 * MUST respond to `tools/list` requests"), so it fails. The 2025 revisions
 * state no such rule, so there the list simply could not be inspected.
 *
 * Only a `ProtocolError` is the server's JSON-RPC answer. A timeout (the
 * client's own, or a `TimeoutError` with its numeric DOMException code), an
 * HTTP transport error carrying the status as its code, and a client-side
 * refusal of a malformed result are all graded as before.
 */
export function listErrorResult(
  check: CheckMetadata,
  startedAt: number,
  error: unknown,
  options: { era: MCPCheckEra; method: string; timeoutMs: number },
): MCPCheckResult {
  if (
    options.era === "legacy" &&
    !isRequestTimeoutError(error) &&
    error instanceof ProtocolError
  ) {
    return couldNotRunResult(
      check,
      `The server answered ${options.method} with JSON-RPC error ${error.code} (${errorMessage(error)}), so the list could not be inspected. Before 2026-07-28 no rule requires a declared list call to succeed.`,
      // The server did answer, so this ends a run of timeouts.
      { jsonRpcCode: error.code, serverAnswered: true },
    );
  }
  return caughtErrorResult(check, startedAt, error, options.timeoutMs);
}

/**
 * A list check on a server whose capabilities are known and leave out
 * `capability`. The client does not list what the server did not declare (it
 * returns an empty list without sending the request), so there is nothing to
 * grade: not applicable. Undefined when the capability is declared, or when
 * the capabilities are unknown and the check runs as before. A server that
 * serves the feature anyway is Capabilities Consistent's to fail.
 */
export function undeclaredCapabilityResult(
  check: CheckMetadata,
  capabilities: Record<string, unknown> | undefined,
  capability: "tools" | "prompts" | "resources"
): MCPCheckResult | undefined {
  if (capabilities === undefined || capabilities[capability] !== undefined) {
    return undefined;
  }
  return notApplicableResult(
    check,
    `Server does not advertise the ${capability} capability`
  );
}

/**
 * The list managers turn a "method not found" answer into an empty list,
 * whether it came as a JSON-RPC error or as an HTTP refusal such as a 501
 * "Not implemented". For a capability the server declared, either one is a
 * refusal of the list call, so it is kept and thrown back for
 * {@link listErrorResult} to grade: a JSON-RPC answer by the era's rule, an
 * HTTP refusal as a failure.
 */
export function declaredListRefusal(declared: boolean): {
  onMethodUnavailable: (error: unknown) => void;
  rethrow: () => void;
} {
  let refusal: { error: unknown } | undefined;
  return {
    onMethodUnavailable: (error) => {
      if (declared) refusal = { error };
    },
    rethrow: () => {
      if (refusal !== undefined) throw refusal.error;
    },
  };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Canonical skip reason for a check that does not apply to the run's era.
 * Shared by the client-backed `eraGate` and the raw-HTTP runners so the
 * message is identical across both tracks.
 */
export function eraSkipMessage(
  era: MCPCheckEra,
  protocolVersion: string | undefined,
): string {
  const pin = protocolVersion ?? "default";
  return `Not applicable to the ${era} era (run pinned to ${pin})`;
}

/**
 * Why `id` does not apply to a run, or `undefined` when it does. The era
 * decides first ({@link CHECK_ERAS}). A rule younger than its era
 * ({@link CHECK_FIRST_PROTOCOL_VERSION}) also needs a run version at or after
 * the rule. `protocolVersion` is the pin or the negotiated version. Revisions
 * are dates, so one MCPJam does not list, such as 2024-11-05, still orders
 * correctly. With no version the era decides alone.
 */
export function notApplicableMessage(
  id: MCPCheckId,
  era: MCPCheckEra,
  protocolVersion: string | undefined,
): string | undefined {
  if (!CHECK_ERAS[id].includes(era)) {
    return eraSkipMessage(era, protocolVersion);
  }
  const firstVersion = CHECK_FIRST_PROTOCOL_VERSION[id];
  return firstVersion !== undefined &&
    protocolVersion !== undefined &&
    protocolVersion < firstVersion
    ? `This check applies from protocol version ${firstVersion} onward.`
    : undefined;
}
