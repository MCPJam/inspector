import {
  buildConformanceProfileStamp,
  conformanceProfile,
  partitionByProfile,
} from "../conformance-profile.js";
import {
  buildOutcomeSummary,
  decideConformanceOutcome,
} from "../conformance-outcome.js";
import {
  TASKS_CHECK_SOURCES,
  type ConformanceCheckSource,
} from "../conformance-sources.js";
import { CHECK_METADATA } from "./check-metadata.js";
import { summarizeChecks } from "./check-summary.js";
import {
  MCP_TASKS_CHECK_IDS,
  isTasksToolCheck,
  type MCPTasksCheckId,
  type MCPTasksCheckResult,
  type MCPTasksConformanceResult,
} from "./types.js";

export function taskGroupFailure(
  checkIds: MCPTasksCheckId[],
  message: string,
  target: string,
  toolName?: string
): MCPTasksConformanceResult {
  const checks: MCPTasksCheckResult[] = checkIds.map((id) => ({
    ...CHECK_METADATA[id],
    status: "skipped",
    skipReason: "could-not-run",
    durationMs: 0,
    error: { message },
    ...(toolName && isTasksToolCheck(id) ? { details: { toolName } } : {}),
  }));
  return {
    passed: false,
    outcome: "incomplete",
    target,
    checks,
    summary: buildOutcomeSummary(checks),
    durationMs: 0,
    categorySummary: summarizeChecks(checks),
    discovery: {
      wire: "none",
      toolCount: 0,
      taskCapableToolCount: 0,
      ...(toolName ? { probedTool: toolName } : {}),
    },
  };
}

/** Score the selected checks once, irrespective of how many sessions observed them. */
export function mergeTasksConformanceResults(
  results: MCPTasksConformanceResult[],
  selected: readonly MCPTasksCheckId[] = MCP_TASKS_CHECK_IDS,
  durationMs?: number
): MCPTasksConformanceResult {
  const checks: MCPTasksCheckResult[] = [...new Set(selected)].map((id) => {
    const observations = results.flatMap((r) =>
      r.checks.filter((c) => c.id === id)
    );
    if (!observations.length)
      return {
        ...CHECK_METADATA[id],
        status: "skipped",
        skipReason: "could-not-run",
        durationMs: 0,
        error: { message: "The selected check produced no result." },
      };
    return (
      observations.find((c) => c.status === "failed") ??
      observations.find((c) => c.skipReason === "could-not-run") ??
      observations.find((c) => c.status === "passed") ??
      observations[0]!
    );
  });
  const profile = conformanceProfile("mcp-tasks");
  const { scored, pending } = partitionByProfile(checks, profile);
  const verdict =
    scored.length === 0 && pending.length > 0
      ? {
          outcome: "incomplete" as const,
          incompleteReason: `all ${pending.length} selected check(s) ran but are unscored by profile ${profile.id}@${profile.version}, so this run establishes no conformance verdict`,
        }
      : decideConformanceOutcome(scored);
  const readiness = results
    .flatMap((r) => r.readiness ?? [])
    .filter((r, i, all) => all.findIndex((other) => other.id === r.id) === i);
  const uncheckedAdvice = results
    .flatMap((r) => r.uncheckedAdvice ?? [])
    .filter(
      (r, i, all) =>
        !readiness.some((other) => other.id === r.id) &&
        all.findIndex((other) => other.id === r.id) === i
    );
  // A matrix run can pass advice on one group and miss it on another; the
  // miss wins, so a pass is listed only where no group warned or went
  // unchecked.
  const passedAdvice = results
    .flatMap((r) => r.passedAdvice ?? [])
    .filter(
      (r, i, all) =>
        !readiness.some((other) => other.id === r.id) &&
        !uncheckedAdvice.some((other) => other.id === r.id) &&
        all.findIndex((other) => other.id === r.id) === i
    );
  const observed =
    results.find((r) => r.discovery.protocolVersion) ?? results[0];
  const discovery = observed?.discovery ?? {
    wire: "none" as const,
    toolCount: 0,
    taskCapableToolCount: 0,
  };
  const toolNames = new Set(
    results.map((r) => r.discovery.probedTool).filter(Boolean)
  );
  const taskIds = new Set(
    results.map((r) => r.discovery.createdTaskId).filter(Boolean)
  );
  const {
    probedTool: _probedTool,
    createdTaskId: _createdTaskId,
    ...common
  } = discovery;
  return {
    ...verdict,
    passed: verdict.outcome === "passed",
    target: observed?.target ?? "",
    checks,
    summary:
      buildOutcomeSummary(scored) +
      (pending.length
        ? `, ${pending.length} pending (unscored by profile ${profile.id}@${profile.version})`
        : ""),
    durationMs: durationMs ?? results.reduce((sum, r) => sum + r.durationMs, 0),
    categorySummary: summarizeChecks(checks),
    profile: buildConformanceProfileStamp({
      profile,
      checks,
      ...(discovery.protocolVersion
        ? { protocolVersion: discovery.protocolVersion }
        : {}),
    }),
    discovery: {
      ...common,
      toolCount: Math.max(
        0,
        ...results.map((result) => result.discovery.toolCount)
      ),
      taskCapableToolCount: Math.max(
        0,
        ...results.map((result) => result.discovery.taskCapableToolCount)
      ),
      ...(toolNames.size === 1 ? { probedTool: [...toolNames][0] } : {}),
      ...(taskIds.size === 1 ? { createdTaskId: [...taskIds][0] } : {}),
    },
    ...(readiness.length ? { readiness } : {}),
    ...(uncheckedAdvice.length ? { uncheckedAdvice } : {}),
    ...(passedAdvice.length ? { passedAdvice } : {}),
  };
}

/** A later read can settle a pending check, but never erase a violation. */
export function combineTaskSteps(
  previous: MCPTasksConformanceResult | undefined,
  current: MCPTasksConformanceResult,
  selected: readonly MCPTasksCheckId[]
): MCPTasksConformanceResult {
  if (!previous) return current;
  const prior = previous.checks.filter(
    (check) =>
      check.status === "failed" ||
      check.status === "passed" ||
      !current.checks.some((next) => next.id === check.id)
  );
  const result = mergeTasksConformanceResults(
    [
      { ...previous, checks: prior },
      {
        ...current,
        checks: current.checks.filter(
          (next) =>
            next.status !== "skipped" ||
            !prior.some((check) => check.id === next.id)
        ),
      },
    ],
    selected
  );
  if (current.nextPoll) result.nextPoll = current.nextPoll;
  return result;
}

/** Snapshot for a deadline or interruption, including checks yet to start. */
export function unfinishedTaskChecks(
  results: MCPTasksConformanceResult[],
  selected: readonly MCPTasksCheckId[],
  target: string,
  message: string,
  durationMs: number
): MCPTasksConformanceResult {
  const seen = new Set(
    results.flatMap((result) => result.checks.map((check) => check.id))
  );
  const missing = taskGroupFailure(
    selected.filter((id) => !seen.has(id)),
    message,
    target
  );
  if (results.some((result) => result.discovery.wire === "legacy")) {
    for (const check of missing.checks) {
      const source: ConformanceCheckSource = TASKS_CHECK_SOURCES[check.id];
      if (!source.legacy) {
        check.skipReason = "not-applicable";
        check.error = { message: "Check applies to the extension wire only." };
      }
    }
  }
  const observed = results.map((result) =>
    !result.nextPoll
      ? result
      : {
          ...result,
          checks: result.checks.map((check) =>
            check.skipReason === "could-not-run" ||
            (check.id === "tasks-update-ack-shape" &&
              result.discovery.wire === "extension" &&
              check.status === "skipped")
              ? {
                  ...check,
                  skipReason: "could-not-run" as const,
                  error: { message },
                }
              : check
          ),
        }
  );
  return mergeTasksConformanceResults(
    [...observed, missing],
    selected,
    durationMs
  );
}
