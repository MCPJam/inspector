/**
 * audit-23a (`progress-token-from-active-request`), every revision:
 * "Progress notifications **MUST** only reference tokens that: - Were
 * provided in an active request" (2025-03-26 basic/utilities/progress.mdx:58-59,
 * 2025-06-18 and 2025-11-25 :60-61, 2026-07-28 basic/patterns/progress.mdx:69-70).
 *
 * The check calls the operator's progress tool (`progressProbe`) once with a
 * `progressToken` of its own. A progress notification on that call's response
 * for any other token names a token no request gave. On 2026-07-28 it also
 * reads the `subscriptions/listen` stream the subscription checks open: that
 * request carries no `progressToken`, so progress there names a token no
 * request gave either.
 *
 * Accepted edges:
 * - Progress for the call's own token after its answer breaks the "while in
 *   progress" rule (`progress-only-while-in-progress`), not this one.
 * - A notification with no `progressToken` is left to `wire-schema-valid`.
 * - Progress a 2025 server sends on its standalone GET stream is not seen.
 */

import {
  dispatched,
  jsonRpcNotifications,
  unbatched,
  type RawHttpResult,
} from "../raw-http.js";
import type { MCPCheckResult } from "../types.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import {
  callProblemResult,
  cutOffByDeadline,
  type ProgressProbe,
} from "./progress-values.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** The token the call carries. One call per run, so one token. */
export const ACTIVE_REQUEST_PROGRESS_TOKEN = "mcpjam-progress-token-1";

const RULE =
  "Progress notifications must only use a token from an active request.";

/** The `progressToken` of every progress notification, in wire order. */
export function progressTokens(
  messages: ReadonlyArray<Record<string, unknown>>
): unknown[] {
  const tokens: unknown[] = [];
  for (const message of messages) {
    if (message.method !== "notifications/progress") continue;
    const params = message.params;
    if (params === null || typeof params !== "object") continue;
    const token = (params as Record<string, unknown>).progressToken;
    if (token !== undefined) tokens.push(token);
  }
  return tokens;
}

function shown(tokens: readonly unknown[]): string {
  return [...new Set(tokens.map((token) => JSON.stringify(token)))].join(", ");
}

export async function gradeProgressToken(
  meta: CheckMetadata,
  startedAt: number,
  probe: ProgressProbe,
  /** Messages on a listen stream that carried no progress token (2026-07-28). */
  listenMessages: ReadonlyArray<Record<string, unknown>> = []
): Promise<MCPCheckResult> {
  const onListen = progressTokens(listenMessages);
  if (onListen.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `MCPJam's subscriptions/listen request gave no progress token, but its stream carried notifications/progress for progressToken ${shown(onListen)}, which no open request gave. ${RULE}`,
      { stream: "subscriptions/listen", foreignTokens: onListen }
    );
  }

  const { tool } = probe;
  const token = ACTIVE_REQUEST_PROGRESS_TOKEN;
  const attempts: RawHttpResult[] = [];
  let result: RawHttpResult | undefined;
  let callError: unknown;
  try {
    result = await probe.callTool(tool, token, 8230, attempts);
  } catch (error) {
    probe.signal?.throwIfAborted();
    callError = error;
  }

  // A retry cannot undo a foreign token already sent on a refused attempt.
  const evidence = (response: RawHttpResult) => ({
    probedTool: tool.toolName,
    progressToken: token,
    progressTokens: progressTokens(
      jsonRpcNotifications(dispatched(unbatched(response)))
    ),
    httpStatus: response.status,
  });
  if (result && attempts.length === 0) attempts.push(result);
  let pass: MCPCheckResult | undefined;
  for (const attempt of attempts) {
    const details = evidence(attempt);
    const foreign = details.progressTokens.filter((entry) => entry !== token);
    if (foreign.length > 0) {
      return failedResult(
        meta,
        Date.now() - startedAt,
        `MCPJam called ${tool.toolName} with progressToken "${token}". The server sent notifications/progress for progressToken ${shown(foreign)}, which no open request gave. ${RULE}`,
        { ...details, foreignTokens: foreign }
      );
    }
    if (details.progressTokens.length > 0 && !cutOffByDeadline(attempt)) {
      pass ??= passedResult(meta, Date.now() - startedAt, details);
    }
  }
  if (pass) return pass;
  if (!result) {
    return couldNotRunResult(
      meta,
      `tools/call ${tool.toolName} did not complete (${errorMessage(callError)}), so which progress tokens the server uses is unknown.`,
      { probedTool: tool.toolName }
    );
  }

  const details = evidence(result);
  const problem = await callProblemResult(
    meta,
    probe,
    result,
    details,
    "which progress tokens the server uses is unknown",
    "before any progress update arrived"
  );
  if (problem) return problem;
  return notApplicableResult(
    meta,
    `${tool.toolName} sent no progress notification, so there is no progress token to check. To run this check, pick a tool that reports progress.`,
    details
  );
}
