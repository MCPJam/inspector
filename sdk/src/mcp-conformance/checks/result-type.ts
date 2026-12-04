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
 * `task` (tasks.md:99-102), and only as the answer to a `tools/call` whose
 * request declared the extension (tasks.md:61), from a server that advertises
 * it. Discovery and the lists only ever take the core values.
 */

import { serverDeclaresTasksExtension } from "../../mcp-client-manager/tasks-dispatch.js";
import type { MCPCheckResult } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { failedResult, passedResult } from "./helpers.js";

const CORE_RESULT_TYPES = ["complete", "input_required"] as const;

/** Whether discovery advertised the tasks extension. */
export function advertisesTasks(
  capabilities: Record<string, unknown>
): boolean {
  return serverDeclaresTasksExtension(capabilities);
}

/**
 * What is wrong with one result's `resultType`: `missing`, a described
 * value that is not allowed here, or undefined when it is fine. `task` is
 * allowed only on a `tools/call` that declared the extension, from a server
 * that advertises it.
 */
export function resultTypeProblem(
  resultType: unknown,
  where: {
    method: string;
    tasksAdvertised: boolean;
    requestDeclaresTasks?: boolean;
  }
): "missing" | string | undefined {
  if (typeof resultType !== "string" || resultType.length === 0) {
    return "missing";
  }
  if ((CORE_RESULT_TYPES as readonly string[]).includes(resultType)) {
    return undefined;
  }
  if (resultType !== "task") {
    return `${JSON.stringify(resultType)} is not a value the server supports`;
  }
  if (where.method !== "tools/call") {
    return `"task", which only a tools/call may return`;
  }
  if (!where.tasksAdvertised) {
    return `"task", but the server does not advertise the tasks extension`;
  }
  return where.requestDeclaresTasks
    ? undefined
    : `"task", but the request did not declare the tasks extension`;
}

/** A `resultType` as shown in the details: strings as they are, else JSON. */
function shownResultType(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "<missing>";
  try {
    return JSON.stringify(value) ?? "<unprintable>";
  } catch {
    return "<unprintable>";
  }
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
 * A `task` result only shows up on a `tools/call`. After every family has
 * run, this adds the `tools/call` answers the run got to check 23's verdict,
 * including the operator's fixture call check 23 sends in an explicit run: a
 * value not allowed for that call fails it, and the values read are listed in
 * its details.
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
    const tasksAdvertised = check.details?.tasksAdvertised;
    if (typeof tasksAdvertised !== "boolean") return check;

    const toolResults = observations
      .filter((entry) => entry.requestMethod === "tools/call")
      .map((entry) => ({
        result: asRecord(asRecord(entry.message)?.result),
        requestDeclaresTasks: entry.requestDeclaresTasks === true,
      }))
      .filter(
        (
          entry
        ): entry is {
          result: Record<string, unknown>;
          requestDeclaresTasks: boolean;
        } => entry.result !== undefined
      );
    if (toolResults.length === 0) return check;

    const problems = new Set<string>();
    let missing = false;
    for (const { result, requestDeclaresTasks } of toolResults) {
      const problem = resultTypeProblem(result.resultType, {
        method: "tools/call",
        tasksAdvertised,
        requestDeclaresTasks,
      });
      if (problem === "missing") missing = true;
      else if (problem) problems.add(problem);
    }
    const resultTypes = {
      ...(asRecord(check.details?.resultTypes) ?? {}),
      "tools/call": [
        ...new Set(
          toolResults.map(({ result }) => shownResultType(result.resultType))
        ),
      ].join(", "),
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
