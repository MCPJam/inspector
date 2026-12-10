import { findRawTaskStates, sentRequestIds } from "./evidence.js";
import { isRecord, notApplicable } from "./metadata.js";
import type { TaskCheckContext } from "./check-context.js";
import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";

/** The `tasks/get` answers a check can grade, or the verdict when there are none to ask for. */
export type ObservedTaskStates =
  | { verdict: MCPTasksCheckResult }
  | {
      taskId: string;
      /** Every `tasks/get` answer for the task, as it arrived, in order. */
      states: Array<Record<string, unknown>>;
      /** Why reading the task stopped early, when it did. */
      pollError?: unknown;
    };

/**
 * The raw `tasks/get` answers for the run's task on the extension wire. A
 * group whose other checks already polled the task shares those answers;
 * otherwise the task is polled here until it ends or waits for input.
 *
 * Raw, not decoded: the client refuses a task with a bad `status`, and those
 * are the answers these checks grade.
 */
export async function observeTaskStates(
  context: TaskCheckContext,
  id: MCPTasksCheckId
): Promise<ObservedTaskStates> {
  const { wire, createdTaskId, creationResult, received, sent } = context;
  if (wire !== "extension") {
    return {
      verdict: notApplicable(id, "check applies to the extension wire only"),
    };
  }
  if (!createdTaskId) {
    // The server may answer the call directly. No task was made, so there is
    // no task state to read. A call that threw is not such an answer: `noTask`
    // reports the failure, or the login it needs.
    return {
      verdict:
        isRecord(creationResult) &&
        !(creationResult instanceof Error) &&
        creationResult.isError !== true
          ? notApplicable(
              id,
              "the tool answered with a plain result and made no task, so there was no task to check"
            )
          : context.noTask(id),
    };
  }
  const read = () =>
    findRawTaskStates(
      received,
      createdTaskId,
      sentRequestIds(sent, "tasks/get")
    );
  let pollError = context.pollError;
  if (read().length === 0) {
    const polled = await context.operations.pollToTerminal(
      context.manager,
      context.serverId,
      wire,
      createdTaskId,
      { stopOnInputRequired: true }
    );
    pollError = polled.error;
  }
  return { taskId: createdTaskId, states: read(), pollError };
}
