import type { MCPTasksConformanceResult } from "@mcpjam/sdk";
import {
  combineTaskSteps,
  MCP_TASKS_CHECK_IDS,
  type MCPTasksRunGroup,
  type MCPTasksRunOptions,
  unfinishedTaskChecks,
} from "@mcpjam/sdk/browser";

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

export function timeoutSnapshot(state: TaskRunState, target: string) {
  return unfinishedTaskChecks(
    state.partial ? [...state.results, state.partial] : state.results,
    state.options.checkIds ?? MCP_TASKS_CHECK_IDS,
    target,
    `The run reached its ${state.seconds}-second limit. Check the task status before running the checks again.`,
    state.deadline - state.started
  );
}

/** Both sides must resume at the same group if the HTTP response is lost. */
export function applyTaskStep(
  state: TaskRunState,
  result: MCPTasksConformanceResult,
  checkIds: MCPTasksRunGroup["checkIds"]
) {
  const merged = combineTaskSteps(state.partial, result, checkIds);
  state.inFlight = false;
  if (merged.nextPoll) state.partial = merged;
  else {
    state.results.push(merged);
    delete state.partial;
    state.index++;
  }
}
