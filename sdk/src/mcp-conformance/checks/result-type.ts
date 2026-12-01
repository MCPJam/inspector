/**
 * Which `resultType` values a 2026-07-28 server may send, for check 23
 * (`modern-result-type-present`).
 *
 * basic/index.mdx:81-84: `complete` and `input_required` are the core values;
 * "Extensions **MAY** add additional `ResultType` values. The set of supported
 * `ResultType` values **MUST** be created from the set defined in the core
 * protocol and include any additional values of supported extensions that are
 * advertised via capabilities", and "A `resultType` of any value unrecognized
 * by the client **MUST** be considered invalid." The tasks extension adds
 * `task` (tasks.md:99-102), so `task` is allowed only when the server
 * advertises that extension.
 */

import { serverDeclaresTasksExtension } from "../../mcp-client-manager/tasks-dispatch.js";
import type { MCPCheckResult } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { failedResult, passedResult } from "./helpers.js";

const CORE_RESULT_TYPES = ["complete", "input_required"] as const;

/** The values a server advertising `capabilities` may send. */
export function allowedResultTypes(
  capabilities: Record<string, unknown>
): string[] {
  return serverDeclaresTasksExtension(capabilities)
    ? [...CORE_RESULT_TYPES, "task"]
    : [...CORE_RESULT_TYPES];
}

/**
 * What is wrong with one result's `resultType`: `missing`, a value outside
 * `allowed` (described), or undefined when it is fine.
 */
export function resultTypeProblem(
  resultType: unknown,
  allowed: readonly string[]
): "missing" | string | undefined {
  if (typeof resultType !== "string" || resultType.length === 0) {
    return "missing";
  }
  if (allowed.includes(resultType)) return undefined;
  return resultType === "task"
    ? `${JSON.stringify(resultType)}, but the server does not advertise the tasks extension`
    : `${JSON.stringify(resultType)} is not a value the server supports`;
}

/** The failure message for missing and unsupported values, one per method. */
export function resultTypeFailureMessage(
  missing: readonly string[],
  invalid: ReadonlyArray<{ method: string; problem: string }>
): string {
  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(
      `Modern results are missing the required wire member resultType: ${missing.join(", ")}`
    );
  }
  if (invalid.length > 0) {
    parts.push(
      `Modern results carry a resultType outside the supported set: ${invalid
        .map(({ method, problem }) => `${method}: ${problem}`)
        .join("; ")}`
    );
  }
  return parts.join(". ");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Check 23 sends no tool call of its own (it is read-only, so a background
 * run may send it), yet a `task` result only shows up on one. After every
 * family has run, this adds the `tools/call` answers the run's other checks
 * got to check 23's verdict: a value outside the set fails it, and the values
 * read are listed in its details.
 *
 * Only a verdict check 23 reached itself is extended. A skip stays a skip:
 * without a readable discovery there is no supported set to grade against.
 */
export function withRecordedToolCallResultTypes(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[]
): MCPCheckResult[] {
  return checks.map((check) => {
    if (check.id !== "modern-result-type-present") return check;
    if (check.status !== "passed" && check.status !== "failed") return check;
    const allowed = check.details?.allowedResultTypes;
    if (!Array.isArray(allowed)) return check;

    const toolResults = observations
      .filter((entry) => entry.requestMethod === "tools/call")
      .map((entry) => asRecord(asRecord(entry.message)?.result))
      .filter((result): result is Record<string, unknown> => !!result);
    if (toolResults.length === 0) return check;

    const problems = new Set<string>();
    let missing = false;
    for (const result of toolResults) {
      const problem = resultTypeProblem(result.resultType, allowed);
      if (problem === "missing") missing = true;
      else if (problem) problems.add(problem);
    }
    const resultTypes = {
      ...(asRecord(check.details?.resultTypes) ?? {}),
      "tools/call": [...new Set(toolResults.map((result) => result.resultType))]
        .map(String)
        .join(", "),
    };
    const details = { ...check.details, resultTypes };
    if (!missing && problems.size === 0) {
      return check.status === "passed"
        ? passedResult(check, check.durationMs, details)
        : { ...check, details };
    }

    const toolMessage = resultTypeFailureMessage(
      missing ? ["tools/call"] : [],
      [...problems].map((problem) => ({ method: "tools/call", problem }))
    );
    return failedResult(
      check,
      check.durationMs,
      check.status === "failed" && check.error?.message
        ? `${check.error.message}. ${toolMessage}`
        : toolMessage,
      details
    );
  });
}
