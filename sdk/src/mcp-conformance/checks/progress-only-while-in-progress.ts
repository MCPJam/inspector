/**
 * audit-23b/c, all versions:
 * "Progress notifications **MUST** only reference tokens that:
 *    - Were provided in an active request
 *    - Are associated with an in-progress operation"
 * "Progress notifications **MUST** stop after completion"
 *
 * This probe calls an ordinary tool, not a task-augmented request. The matching
 * JSON-RPC response (success or error) ends that call. We observe its response
 * stream, not a separate legacy GET stream.
 */

import { getWireField } from "../raw-capture.js";
import { dispatched, jsonRpcMessages, unbatched, type RawHttpResult } from "../raw-http.js";
import type { MCPCheckResult } from "../types.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";
import { callProblemResult, type ProgressProbe } from "./progress-values.js";

const TOKEN = "mcpjam-progress-order-1";
const CALL_ID = 8231;
const UNKNOWN = "whether progress stopped when the tool call completed is unknown";

export async function gradeProgressOrdering(
  meta: Parameters<typeof passedResult>[0],
  startedAt: number,
  probe: ProgressProbe,
  protocolVersion?: string
): Promise<MCPCheckResult> {
  const { tool } = probe;
  const request = `tools/call ${tool.toolName}`;
  let result: RawHttpResult;
  try {
    result = await probe.callTool(tool, TOKEN, CALL_ID, []);
  } catch (error) {
    probe.signal?.throwIfAborted();
    return couldNotRunResult(meta, `${request} did not complete (${errorMessage(error)}), so ${UNKNOWN}.`, {
      probedTool: tool.toolName,
    });
  }

  const isAnswer = (message: unknown) =>
    getWireField(message, "jsonrpc") === "2.0" &&
    getWireField(message, "id") === CALL_ID &&
    getWireField(message, "method") === undefined &&
    (getWireField(message, "result") !== undefined ||
      (typeof getWireField(message, ["error", "code"]) === "number" &&
        typeof getWireField(message, ["error", "message"]) === "string"));
  let answer: unknown;
  let beforeAnswer = 0;
  let afterAnswer = 0;
  let unorderedProgress = 0;
  const jsonBatch =
    result.sse === undefined &&
    protocolVersion === "2025-03-26" &&
    Array.isArray(result.json)
      ? result.json
      : undefined;
  const messages = jsonBatch ?? jsonRpcMessages(dispatched(unbatched(result)));
  for (const message of messages) {
    if (isAnswer(message)) {
      answer ??= message;
    } else if (
      getWireField(message, "jsonrpc") === "2.0" &&
      getWireField(message, "method") === "notifications/progress" &&
      getWireField(message, "id") === undefined &&
      getWireField(message, ["params", "progressToken"]) === TOKEN
    ) {
      if (jsonBatch !== undefined) unorderedProgress += 1;
      else if (answer !== undefined) afterAnswer += 1;
      else beforeAnswer += 1;
    }
  }

  const details = {
    probedTool: tool.toolName,
    progressToken: TOKEN,
    beforeAnswer,
    afterAnswer,
    httpStatus: result.status,
  };
  if (afterAnswer > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      `The server sent ${afterAnswer} progress notification${afterAnswer === 1 ? "" : "s"} after answering ${request} with progressToken "${TOKEN}". Progress notifications must stop after the call completes.`,
      details
    );
  }
  if (
    result.bodyError ||
    result.resumed?.bodyError ||
    result.resumed?.timedOut ||
    result.sse?.some((event) => !event.terminated)
  ) {
    return couldNotRunResult(meta, `The ${request} response stream could not be read to the end, so ${UNKNOWN}.`, details);
  }
  if (answer !== undefined && unorderedProgress > 0) {
    return couldNotRunResult(
      meta,
      `The server returned progress and the ${request} answer in one JSON batch. Use a tool that streams progress to check when it stops.`,
      { ...details, unorderedProgress }
    );
  }
  if (answer !== undefined && beforeAnswer > 0) {
    return passedResult(meta, Date.now() - startedAt, details);
  }
  const problem = await callProblemResult(
    meta,
    probe,
    { ...result, sse: undefined, json: answer },
    details,
    UNKNOWN,
    `without reporting progress, so ${UNKNOWN}`
  );
  if (answer === undefined && result.status >= 200 && result.status < 300 && !problem?.details?.missingInput) {
    return couldNotRunResult(meta, `${request} returned no JSON-RPC response for its request ID, so ${UNKNOWN}.`, details);
  }
  if (problem) return problem;
  return notApplicableResult(meta, `${request} sent no progress notification for its token. Pick a tool that reports progress to run this check.`, details);
}
