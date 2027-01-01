import { couldNotRun, errorMessage, failed, passed } from "./metadata.js";
import { TASK_STATUSES } from "./shapes.js";
import { observeTaskStates } from "./observed-task-states.js";
import type { TaskCheckContext } from "./check-context.js";
import type { MCPTasksCheckId } from "./types.js";

export const GET_STATUS_VALID_ID =
  "tasks-get-status-valid" satisfies MCPTasksCheckId;

/**
 * `tasks-get-status-valid` (tasks.md:326-332): a `tasks/get` answer is a
 * `Task` with the task's current status, one of the five values.
 *
 * `tasks-status-payload-shape` fails the same answers; this check grades the
 * status alone, so the rule has a verdict of its own.
 */
export async function runGetStatusValidCheck(
  context: TaskCheckContext
): Promise<void> {
  const id = GET_STATUS_VALID_ID;
  if (!context.selected.has(id)) return;
  const startedAt = Date.now();
  const observed = await observeTaskStates(context, id);
  if ("verdict" in observed) {
    context.checks.push(observed.verdict);
    return;
  }
  const { states, taskId, pollError } = observed;
  if (states.length === 0) {
    context.checks.push(
      couldNotRun(
        id,
        `no tasks/get answer for task ${taskId} was seen, so there was no status to check${
          pollError === undefined ? "" : `: ${errorMessage(pollError)}`
        }`
      )
    );
    return;
  }
  const allowed = [...TASK_STATUSES].join(", ");
  // One line per distinct problem: a server repeats the same answer on every poll.
  const problems = new Set<string>();
  for (const state of states) {
    if (state.status === undefined) {
      problems.add("a tasks/get answer has no status");
    } else if (
      typeof state.status !== "string" ||
      !TASK_STATUSES.has(state.status)
    ) {
      problems.add(
        `a tasks/get answer has status ${JSON.stringify(state.status)}, which is not one of ${allowed}`
      );
    }
  }
  const details = {
    observedStatuses: [
      ...new Set(states.map((state) => state.status ?? null)),
    ],
    inspectedAnswers: states.length,
  };
  context.checks.push(
    problems.size === 0
      ? passed(id, Date.now() - startedAt, details)
      : failed(
          id,
          Date.now() - startedAt,
          `${[...problems].join("; ")}; every tasks/get answer must carry the task's current status`,
          details
        )
  );
}
