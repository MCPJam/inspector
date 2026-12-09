import type {
  MCPCheckEra,
  MCPCheckId,
  MCPCheckResult,
  MCPClientCheckContext,
  MCPClientCheckDefinition,
} from "./types.js";
import {
  blockedByDetails,
  stoppedAnsweringMessage,
} from "../conformance-blocked.js";
import {
  blockedResult,
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableMessage,
  notApplicableResult,
  timedOutResult,
  undeclaredCapabilityResult,
} from "./checks/helpers.js";
import {
  isRequestTimeoutError,
  isTimedOutCheck,
  withDeadline,
} from "../conformance-timeout.js";

/**
 * Era gate for a client-backed check. Returns a `skipped` result (never
 * filtered out — the check still appears in the report) when the check does
 * not apply to the run's era per `CHECK_ERAS`, or its rule starts at a later
 * revision than the run's (see {@link notApplicableMessage}), else `undefined`
 * so the check runs normally. Skipped checks never fail a run (the verdict is
 * `checks.every(c => c.status !== "failed")`).
 */
export function eraGate(
  check: MCPClientCheckDefinition,
  era: MCPCheckEra,
  protocolVersion: string | undefined
): MCPCheckResult | undefined {
  const message = notApplicableMessage(check.id, era, protocolVersion);
  return message === undefined
    ? undefined
    : notApplicableResult(check, message);
}

/** Timeouts in a row after which the remaining client checks are skipped. */
const MAX_TIMEOUTS_IN_A_ROW = 2;

/** These checks read connection data without asking the server for an answer. */
const CONNECTION_DATA_CHECK_IDS = new Set<MCPCheckId>([
  "server-initialize",
  "modern-client-handshake",
  "capabilities-consistent",
  "messages-utf8-encoded",
]);

/**
 * The request each of these checks sends. A server can answer everything but
 * one request, so asking it again says nothing new: checks that send the same
 * request add one timeout between them.
 */
const CHECK_REQUESTS: Partial<Record<MCPCheckId, string>> = {
  "tools-list": "tools/list",
  "tools-input-schemas-valid": "tools/list",
  "completion-complete": "completion/complete",
  "completions-capability-declared": "completion/complete",
};

/**
 * The check whose timeout means the connection is lost. Every 2025 revision
 * says of a ping: "Timeouts SHOULD be treated as connection failures"
 * (basic/utilities/ping.mdx, Error Handling).
 */
const PING_CHECK_ID: MCPCheckId = "ping";

const SKIPPED_AFTER_PING_NOTE =
  "A ping with no answer means the connection may be lost, so the checks after this one were skipped.";

export async function runSelectedClientChecks(
  selectedClientChecks: readonly MCPClientCheckDefinition[],
  ctx: MCPClientCheckContext
): Promise<MCPCheckResult[]> {
  const config = ctx.config;
  const results: MCPCheckResult[] = [];
  /** The check whose error broke the session; every later check names it. */
  let connectionLostBy: MCPClientCheckDefinition | undefined;
  // Checks in a row that ran out of time. A timeout leaves the session
  // usable, but at this many the server has stopped answering, and each
  // check after would wait out the full limit for the same silence.
  let timeoutStreak = 0;
  /** The checks in the current streak, named in the skips that follow. */
  let timedOut: MCPClientCheckDefinition[] = [];
  /** The requests that timed out in the current streak. */
  const timedOutRequests = new Set<string>();

  /**
   * Count a timed-out check, unless its request already timed out in this
   * streak. A timed-out ping is the exception to "the session stays usable":
   * the connection counts as lost, so the remaining checks skip.
   */
  const recordTimeout = (
    check: MCPClientCheckDefinition,
    result: MCPCheckResult
  ): MCPCheckResult => {
    const request = CHECK_REQUESTS[check.id];
    if (request !== undefined) {
      if (timedOutRequests.has(request)) return result;
      timedOutRequests.add(request);
    }
    timeoutStreak += 1;
    timedOut.push(check);
    if (check.id !== PING_CHECK_ID) return result;
    timeoutStreak = MAX_TIMEOUTS_IN_A_ROW;
    return {
      ...result,
      error: {
        ...result.error,
        message: `${result.error?.message} ${SKIPPED_AFTER_PING_NOTE}`,
      },
      details: { ...result.details, connectionLost: true },
    };
  };

  for (const check of selectedClientChecks) {
    config.signal?.throwIfAborted();
    // Era gate first: an era-inapplicable check is a deterministic skip
    // that never runs `check.run`, so it neither observes nor affects
    // the `connectionLost` sequencing below. An Auto run whose server
    // negotiated a version MCPJam does not list (2024-11-05) has no
    // `config.protocolVersion`, so gate on the negotiated one: a rule younger
    // than it is not graded.
    const eraSkip = eraGate(
      check,
      config.era,
      config.protocolVersion ?? ctx.initializationInfo?.protocolVersion
    );
    if (eraSkip) {
      results.push(eraSkip);
      continue;
    }

    // Also deterministic, and also before the session guards below: a list
    // the server never declared is not applicable whether or not the server
    // has stopped answering (catalog 6.S1, 7.S1, 9.S1, 10.S1).
    const undeclared =
      check.capability &&
      undeclaredCapabilityResult(
        check,
        ctx.initializationInfo?.serverCapabilities,
        check.capability
      );
    if (undeclared) {
      results.push(undeclared);
      continue;
    }

    if (connectionLostBy) {
      results.push(blockedResult(check, connectionLostBy));
      continue;
    }

    if (timeoutStreak >= MAX_TIMEOUTS_IN_A_ROW) {
      results.push(
        couldNotRunResult(
          check,
          stoppedAnsweringMessage(timedOut.map((entry) => entry.title)),
          timedOut.length > 0 ? blockedByDetails(timedOut[0]!.id) : undefined
        )
      );
      continue;
    }

    try {
      const result = await withDeadline(
        (signal) => check.run({ ...ctx, config: { ...config, signal } }),
        config.checkTimeout,
        () => timedOutResult(check, config.checkTimeout),
        config.signal
      );
      config.signal?.throwIfAborted();
      // A skipped check can still have received an error reply.
      if (isTimedOutCheck(result)) {
        results.push(recordTimeout(check, result));
        continue;
      }
      if (
        (result.status !== "skipped" ||
          result.details?.serverAnswered === true) &&
        !CONNECTION_DATA_CHECK_IDS.has(check.id)
      ) {
        timeoutStreak = 0;
        timedOut = [];
        timedOutRequests.clear();
      }
      results.push(result);
    } catch (error) {
      config.signal?.throwIfAborted();
      if (isRequestTimeoutError(error)) {
        results.push(
          recordTimeout(check, timedOutResult(check, config.checkTimeout))
        );
        continue;
      }
      results.push(
        failedResult(check, 0, errorMessage(error), undefined, error)
      );
      connectionLostBy = check;
    }
  }
  return results;
}
