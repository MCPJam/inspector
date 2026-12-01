/**
 * A list or read that failed without the server saying anything about what
 * was asked: a timeout, a dropped connection (no error code at all) or an
 * internal error. The Apps rules bind what the server answers, so nothing was
 * observed to grade. An answer such as "resource not found" or "method not
 * found" is the server's own and is still graded.
 */

import { isAuthorizationRefusal } from "../conformance-authorization.js";
import type { ConformanceCredentialSource } from "../conformance-login.js";
import { isRequestTimeoutError } from "../conformance-timeout.js";
import { errorMessage, loginSkip, skippedResult } from "./check-results.js";
import { clientRejectedContent } from "./ui-resource-content.js";
import type {
  MCPAppsCheckId,
  MCPAppsCheckResult,
  MCPAppsResourceReadOutcome,
} from "./types.js";

const INTERNAL_ERROR = -32603;

/** The MCP client's code for a connection that closed under the request. */
const CONNECTION_CLOSED = "CONNECTION_CLOSED";

export function failedWithoutAnswer(error: unknown): boolean {
  if (isRequestTimeoutError(error)) return true;
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === undefined || code === CONNECTION_CLOSED || code === INTERNAL_ERROR
  );
}

/**
 * The verdict for a check whose `resources/list` failed: the login on a 401,
 * could not run when the server gave no answer, else `undefined` (graded).
 */
export function unansweredListSkip(
  id: MCPAppsCheckId,
  error: unknown,
  credentials: ConformanceCredentialSource | undefined,
): MCPAppsCheckResult | undefined {
  if (isAuthorizationRefusal(error)) return loginSkip(id, credentials, error);
  if (!failedWithoutAnswer(error)) return undefined;
  return skippedResult(
    id,
    "could-not-run",
    `resources/list failed (${errorMessage(error)}), so the listed UI resources were not checked`,
  );
}

/**
 * The failed reads split by whether the server answered. A login refusal
 * (whose `AUTH_ERROR` code is the client's, not the server's) is unanswered,
 * so the login message stays reachable. A read the client refused for its
 * content is the server's answer, so it is graded with the reads the server
 * refused itself.
 */
export function splitFailedReads(outcomes: MCPAppsResourceReadOutcome[]): {
  answered: MCPAppsResourceReadOutcome[];
  unanswered: MCPAppsResourceReadOutcome[];
} {
  const failed = outcomes.filter((outcome) => outcome.error !== undefined);
  const unanswered = failed.filter(
    (outcome) =>
      isAuthorizationRefusal(outcome.error) ||
      (!clientRejectedContent(outcome.error) &&
        failedWithoutAnswer(outcome.error)),
  );
  return {
    answered: failed.filter((outcome) => !unanswered.includes(outcome)),
    unanswered,
  };
}

/** Reads that got no answer: the login when every one was refused for it. */
export function unansweredReadsSkip(
  id: MCPAppsCheckId,
  unanswered: MCPAppsResourceReadOutcome[],
  credentials: ConformanceCredentialSource | undefined,
): MCPAppsCheckResult {
  if (unanswered.every((outcome) => isAuthorizationRefusal(outcome.error))) {
    return loginSkip(id, credentials, unanswered[0]?.error);
  }
  const reads = unanswered
    .map((outcome) => `${outcome.uri} (${errorMessage(outcome.error)})`)
    .join(", ");
  return skippedResult(
    id,
    "could-not-run",
    `resources/read did not answer for ${reads}, so whether they can be read was not observed`,
  );
}
