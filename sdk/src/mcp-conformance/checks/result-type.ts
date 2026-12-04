/**
 * Which `resultType` values a 2026-07-28 server may send. Check 23
 * (`modern-result-type-present`) grades that every result carries one; S041
 * (`modern-result-type-known`) grades the value.
 *
 * basic/index.mdx:81-84: `complete` and `input_required` are the core values;
 * "Extensions **MAY** add additional `ResultType` values. The set of supported
 * `ResultType` values **MUST** be created from the set defined in the core
 * protocol and include any additional values of supported extensions that are
 * advertised via capabilities", and "A `resultType` of any value unrecognized
 * by the client **MUST** be considered invalid." The tasks extension adds
 * `task` (tasks.md:99-102), and only as the answer to a `tools/call` whose
 * request declared the extension (tasks.md:61), from a server that advertises
 * it. Discovery and the lists only ever take the core values, and
 * `server/discover` never `input_required` (the rule `DiscoveryResultError`
 * also enforces).
 */

import { serverDeclaresTasksExtension } from "../../mcp-client-manager/tasks-dispatch.js";
import type { MCPCheckResult } from "../types.js";
import type { ObservedWireMessage } from "../wire-observations.js";
import { jsonRpcResult, type RawHttpResult } from "../raw-http.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

type CheckMetadata = Parameters<typeof passedResult>[0];

/** S041's not-applicable message when no result carries a `resultType`. */
export const RESULT_TYPE_NONE_CARRIED =
  "No result the run got carries a resultType, so there is no value to check. Whether results must carry one is graded by Modern Result Type.";

const CORE_RESULT_TYPES = ["complete", "input_required"] as const;

/** Whether discovery advertised the tasks extension. */
export function advertisesTasks(capabilities: Record<string, unknown>): boolean {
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
  // No value at all is check 23's; a value that is there but is not one of
  // the supported strings (a number, an object) is S041's.
  if (resultType === undefined || resultType === null || resultType === "") {
    return "missing";
  }
  if (typeof resultType !== "string") {
    return `${shownResultType(resultType)} is not a value the server supports`;
  }
  if (resultType === "input_required" && where.method === "server/discover") {
    return `"input_required", which server/discover may not return`;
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

/**
 * The `resultType` of every result the shared probes got, sorted into results
 * without one (check 23) and results whose value is not supported (S041).
 */
function gradeResultTypes(
  probes: Array<{ method: string; result: RawHttpResult }>
): {
  observed: Record<string, unknown>;
  missing: string[];
  invalid: Array<{ method: string; problem: string }>;
  tasksAdvertised: boolean;
} {
  const missing: string[] = [];
  const invalid: Array<{ method: string; problem: string }> = [];
  const observed: Record<string, unknown> = {};
  // Whether a tools/call may answer "task" depends on what discovery
  // advertises; discovery and the lists only ever take the core values. The
  // capabilities are read as sent: a discovery with an unsupported
  // resultType is graded here, not refused.
  const discoverProbe = probes.find(
    ({ method }) => method === "server/discover"
  );
  const discover = discoverProbe
    ? jsonRpcResult(discoverProbe.result)
    : undefined;
  const capabilities = discover?.capabilities;
  const tasksAdvertised = advertisesTasks(
    capabilities !== null && typeof capabilities === "object"
      ? (capabilities as Record<string, unknown>)
      : {}
  );

  for (const { method, result } of probes) {
    const payload = jsonRpcResult(result);
    if (!payload) {
      continue;
    }
    const resultType = payload.resultType;
    observed[method] = resultType;
    const problem = resultTypeProblem(resultType, { method, tasksAdvertised });
    if (problem === "missing") missing.push(method);
    else if (problem) invalid.push({ method, problem });
  }
  return { observed, missing, invalid, tasksAdvertised };
}

export function runResultTypeCheck(
  meta: CheckMetadata,
  probes: Array<{ method: string; result: RawHttpResult }>,
  startedAt: number
): MCPCheckResult {
  const { observed, missing, tasksAdvertised } = gradeResultTypes(probes);

  if (Object.keys(observed).length === 0) {
    return couldNotRunResult(
      meta,
      "No modern result could be obtained to inspect for resultType"
    );
  }

  const details = { resultTypes: observed, tasksAdvertised };
  return missing.length > 0
    ? failedResult(
        meta,
        Date.now() - startedAt,
        resultTypeFailureMessage(missing, []),
        details
      )
    : passedResult(meta, Date.now() - startedAt, details);
}

/**
 * S041. basic/index.mdx:83: "The set of supported `ResultType` values
 * **MUST** be created from the set defined in the core protocol and include
 * any additional values of supported extensions that are advertised via
 * capabilities." A result without a `resultType` is check 23's rule, so it
 * is skipped here; with none carrying one, there is no value to grade.
 */
export function runResultTypeKnownCheck(
  meta: CheckMetadata,
  probes: Array<{ method: string; result: RawHttpResult }>,
  startedAt: number
): MCPCheckResult {
  const { observed, missing, invalid, tasksAdvertised } =
    gradeResultTypes(probes);

  if (Object.keys(observed).length === 0) {
    return couldNotRunResult(
      meta,
      "No modern result could be obtained to inspect for resultType"
    );
  }

  const details = { resultTypes: observed, tasksAdvertised };
  if (invalid.length > 0) {
    return failedResult(
      meta,
      Date.now() - startedAt,
      resultTypeFailureMessage([], invalid),
      details
    );
  }
  if (missing.length === Object.keys(observed).length) {
    return notApplicableResult(meta, RESULT_TYPE_NONE_CARRIED, details);
  }
  return passedResult(meta, Date.now() - startedAt, details);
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
 * run, this adds the `tools/call` answers the run got, including the
 * operator's fixture call the two checks send in an explicit run, to both
 * verdicts: a missing value fails check 23, a value not allowed for that call
 * fails S041, and the values read are listed in each one's details.
 *
 * Only a verdict a check reached itself is extended, recognised by the
 * `tasksAdvertised` it records. A skip for another reason (no readable
 * discovery, a 2025 run) stays as it is: without a discovery there is no
 * supported set to grade against. S041's own not-applicable (no result
 * carried a value) turns into a verdict when a tool result carries one.
 */
export function withRecordedToolCallResultTypes(
  checks: MCPCheckResult[],
  observations: readonly ObservedWireMessage[]
): MCPCheckResult[] {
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
  if (toolResults.length === 0) return checks;

  return checks.map((check) => {
    const known = check.id === "modern-result-type-known";
    if (check.id !== "modern-result-type-present" && !known) return check;
    const tasksAdvertised = check.details?.tasksAdvertised;
    if (typeof tasksAdvertised !== "boolean") return check;
    const ownSkip =
      known &&
      check.status === "skipped" &&
      check.skipReason === "not-applicable";
    if (check.status !== "passed" && check.status !== "failed" && !ownSkip) {
      return check;
    }

    const problems = new Set<string>();
    let missing = false;
    let carried = false;
    for (const { result, requestDeclaresTasks } of toolResults) {
      const problem = resultTypeProblem(result.resultType, {
        method: "tools/call",
        tasksAdvertised,
        requestDeclaresTasks,
      });
      if (problem === "missing") missing = true;
      else {
        carried = true;
        if (problem) problems.add(problem);
      }
    }
    // Check 23 grades presence only, S041 the value only.
    if (known) missing = false;
    else problems.clear();
    // With no tool result carrying a value either, S041 stays not applicable.
    if (ownSkip && !carried) return check;

    const resultTypes = {
      ...(asRecord(check.details?.resultTypes) ?? {}),
      "tools/call": [
        ...new Set(
          toolResults.map(({ result }) => shownResultType(result.resultType))
        ),
      ].join(", "),
    };
    const details = { ...check.details, resultTypes };
    // A not-applicable S041 that now has a value to grade is a fresh verdict.
    const meta = {
      id: check.id,
      category: check.category,
      title: check.title,
      description: check.description,
    };
    if (!missing && problems.size === 0) {
      return check.status === "failed"
        ? { ...check, details }
        : passedResult(meta, check.durationMs, details);
    }

    const toolMessage = resultTypeFailureMessage(
      missing ? ["tools/call"] : [],
      [...problems].map((problem) => ({ method: "tools/call", problem }))
    );
    return failedResult(
      meta,
      check.durationMs,
      check.status === "failed" && check.error?.message
        ? `${check.error.message}. ${toolMessage}`
        : toolMessage,
      details
    );
  });
}
