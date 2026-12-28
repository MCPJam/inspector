import { delay } from "@/lib/delay";
import {
  planTasksConformance,
  unfinishedTaskChecks,
  type MCPTasksRunGroup,
  mergeTasksConformanceResults,
  taskGroupFailure,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
  type MCPTasksRunOptions,
} from "@mcpjam/sdk/browser";
import type { MCPTasksConformanceResult } from "@mcpjam/sdk";
import type { ConformanceRunBudget } from "@/lib/apis/mcp-conformance-api";
import { runTasksConformance } from "@/lib/apis/mcp-conformance-api";

import {
  applyTaskStep,
  timeoutSnapshot,
  type TaskRunState,
} from "@/shared/conformance-task-state";

export { timeoutSnapshot, type TaskRunState };

export type TaskClaim = { runId: string; version: number };
export interface TaskSession {
  state?: TaskRunState;
  save: (
    state: TaskRunState,
    preview: MCPTasksConformanceResult,
    group?: MCPTasksRunGroup
  ) => Promise<TaskClaim | undefined>;
}

/** Save before dispatch and after receipt. A lost response is not safe to replay. */
export async function runTaskConformanceGroups(
  serverName: string,
  options: MCPTasksRunOptions,
  isActive: () => boolean,
  remainingBudget: () => ConformanceRunBudget = () => ({}),
  session?: TaskSession
) {
  const started = session?.state?.started ?? Date.now();
  if (!isActive()) return undefined;
  const budget = remainingBudget();
  const deadline = started + (budget.remainingRunTimeoutMs ?? Infinity);
  const state: TaskRunState = session?.state ?? {
    started,
    deadline,
    seconds: budget.runTimeoutSeconds ?? 0,
    options,
    index: 0,
    results: [],
    inFlight: false,
  };
  const results = state.results;
  const selected = options.checkIds ?? MCP_TASKS_CHECK_IDS;
  const missing = MCP_TASKS_TOOL_CHECK_IDS.filter(
    (id) =>
      selected.includes(id) &&
      options.checkOverrides?.[id]?.toolName.trim() === ""
  );
  const checkOverrides = { ...options.checkOverrides };
  for (const id of missing) delete checkOverrides[id];
  if (missing.length && !session?.state) {
    const result = taskGroupFailure(
      missing,
      "Select a tool for this check or choose Use suite default, then run again.",
      serverName
    );
    result.checks = result.checks.map((check) => ({
      ...check,
      details: { missingInput: "tasksProbe" },
    }));
    results.push(result);
  }
  // An unfinished custom selection must not inherit and call the suite tool.
  const groups = planTasksConformance({
    ...options,
    checkIds: selected.filter(
      (id) => !missing.some((missingId) => missingId === id)
    ),
    checkOverrides,
  });
  const save = async (group?: MCPTasksRunGroup) =>
    session?.save(state, timeoutSnapshot(state, serverName), group);
  const interrupt = (group: MCPTasksRunGroup, message: string) => {
    results.push(
      state.partial
        ? unfinishedTaskChecks(
            [state.partial],
            group.checkIds,
            serverName,
            message,
            Date.now() - started
          )
        : taskGroupFailure(group.checkIds, message, serverName, group.toolName)
    );
    state.index++;
    delete state.partial;
    state.inFlight = false;
  };
  while (state.index < groups.length) {
    const group = groups[state.index]!;
    if (!isActive()) return;
    if (state.inFlight) {
      interrupt(
        group,
        "Inspector closed before the response arrived and didn't repeat the request. Check the task status before running the checks again."
      );
      await save();
      continue;
    }
    const resume = state.partial?.nextPoll;
    if (resume) {
      const due = Math.min(state.deadline, resume.nextPollAt);
      while (Date.now() < due) {
        await delay(due - Date.now(), remainingBudget().signal);
        if (!isActive()) return;
      }
    }
    if (!isActive() || Date.now() >= state.deadline) return;
    state.inFlight = true;
    const claim = session ? await save(group) : undefined;
    if (!isActive() || Date.now() >= state.deadline) return;
    try {
      const result = (
        await runTasksConformance(serverName, {
          ...group,
          ...remainingBudget(),
          ...(claim
            ? { taskClaim: claim }
            : budget.runTimeoutSeconds
              ? { taskStep: { resume } }
              : {}),
        })
      ).result;
      if (!isActive()) return;
      applyTaskStep(state, result, group.checkIds);
    } catch (error) {
      if (!isActive()) return;
      interrupt(
        group,
        error instanceof Error
          ? error.message
          : "The task checks could not run. Try again."
      );
    }
    await save();
  }
  if (!isActive()) return;
  return mergeTasksConformanceResults(results, selected, Date.now() - started);
}
