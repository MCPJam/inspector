import {
  planTasksConformance,
  combineTaskSteps,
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

export interface TaskRunState {
  started: number;
  deadline: number;
  seconds: number;
  options: MCPTasksRunOptions;
  index: number;
  results: MCPTasksConformanceResult[];
  partial?: MCPTasksConformanceResult;
  inFlight: boolean;
}

export type TaskClaim = { runId: string; version: number };
export interface TaskSession {
  state?: TaskRunState;
  save: (
    state: TaskRunState,
    preview: MCPTasksConformanceResult,
    group?: MCPTasksRunGroup
  ) => Promise<TaskClaim | undefined>;
}

export function waitForTask(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export function timeoutSnapshot(state: TaskRunState, target: string) {
  return unfinishedTaskChecks(
    state.partial ? [...state.results, state.partial] : state.results,
    state.options.checkIds ?? MCP_TASKS_CHECK_IDS,
    target,
    "Run timed out after " + state.seconds + " seconds",
    state.deadline - state.started
  );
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
        "Inspector closed before the response arrived. The request was not repeated."
      );
      await save();
      continue;
    }
    const resume = state.partial?.nextPoll;
    if (resume) {
      const due = Math.min(state.deadline, resume.nextPollAt);
      while (Date.now() < due) {
        await waitForTask(due - Date.now(), remainingBudget().signal);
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
      const merged = combineTaskSteps(state.partial, result, group.checkIds);
      state.inFlight = false;
      if (merged.nextPoll) state.partial = merged;
      else {
        results.push(merged);
        delete state.partial;
        state.index++;
      }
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
