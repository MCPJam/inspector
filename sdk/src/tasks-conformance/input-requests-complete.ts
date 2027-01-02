import {
  TERMINAL_STATUSES,
  findRawTaskStates,
  sentRequestIds,
} from "./evidence.js";
import {
  couldNotRun,
  errorMessage,
  failed,
  isRecord,
  notApplicable,
  passed,
} from "./metadata.js";
import { observeTaskStates } from "./observed-task-states.js";
import type { TaskCheckContext } from "./check-context.js";
import type { MCPTasksCheckId } from "./types.js";

export const INPUT_REQUESTS_COMPLETE_ID =
  "tasks-input-requests-complete" satisfies MCPTasksCheckId;

/**
 * How many answers in `received` came before the run's first acknowledged
 * `tasks/update`. After an answer is delivered the server may still report
 * `input_required` for a moment (the acknowledgement is eventually
 * consistent, tasks.md:377), so only the answers before it are graded.
 */
function answersBeforeFirstUpdate(
  sent: unknown[],
  received: unknown[]
): number {
  const updateIds = sentRequestIds(sent, "tasks/update");
  const index = received.findIndex(
    (message) =>
      isRecord(message) &&
      (typeof message.id === "string" || typeof message.id === "number") &&
      updateIds.has(String(message.id)) &&
      "result" in message
  );
  return index === -1 ? received.length : index;
}

/**
 * `tasks-input-requests-complete` (tasks.md:329): an `input_required` task's
 * `inputRequests` "MUST contain all outstanding requests from the server to
 * the client that need to be fulfilled before the task can proceed".
 *
 * A task that waits for input has at least one outstanding request, so a
 * missing or empty `inputRequests` leaves one out. Which requests a server
 * has in mind cannot be seen from outside, so a list with any entry passes.
 * `tasks-status-payload-shape` fails the same answers; this check grades the
 * rule alone.
 */
export async function runInputRequestsCompleteCheck(
  context: TaskCheckContext
): Promise<void> {
  const id = INPUT_REQUESTS_COMPLETE_ID;
  if (!context.selected.has(id)) return;
  const startedAt = Date.now();
  const observed = await observeTaskStates(context, id);
  if ("verdict" in observed) {
    context.checks.push(observed.verdict);
    return;
  }
  const { states, taskId, pollError } = observed;
  const { sent, received } = context;
  const waiting = findRawTaskStates(
    received.slice(0, answersBeforeFirstUpdate(sent, received)),
    taskId,
    sentRequestIds(sent, "tasks/get")
  ).filter((state) => state.status === "input_required");
  if (waiting.length === 0) {
    const ended = states.some((state) =>
      TERMINAL_STATUSES.has(String(state.status))
    );
    context.checks.push(
      ended
        ? notApplicable(
            id,
            `task ${taskId} finished without asking for input, so there were no input requests to check`
          )
        : couldNotRun(
            id,
            states.length === 0
              ? `no tasks/get answer for task ${taskId} was seen, so there were no input requests to check${
                  pollError === undefined ? "" : `: ${errorMessage(pollError)}`
                }`
              : pollError !== undefined
                ? `polling task ${taskId} failed before it asked for input or finished, so there were no input requests to check: ${errorMessage(pollError)}`
                : `task ${taskId} did not ask for input or finish within ${context.operations.config.pollTimeoutMs}ms, so there were no input requests to check`
          )
    );
    return;
  }
  const problems = new Set<string>();
  const keys = new Set<string>();
  for (const state of waiting) {
    if (state.inputRequests === undefined) {
      problems.add("an input_required task has no inputRequests");
    } else if (!isRecord(state.inputRequests)) {
      problems.add("an input_required task's inputRequests is not an object");
    } else if (Object.keys(state.inputRequests).length === 0) {
      problems.add("an input_required task's inputRequests is empty");
    } else {
      for (const key of Object.keys(state.inputRequests)) keys.add(key);
    }
  }
  const details = {
    inspectedAnswers: waiting.length,
    requestKeys: [...keys],
  };
  context.checks.push(
    problems.size === 0
      ? passed(id, Date.now() - startedAt, details)
      : failed(
          id,
          Date.now() - startedAt,
          `${[...problems].join("; ")}; it must list every request the task is waiting on`,
          details
        )
  );
}
