import { findRawTaskStates, sentRequestIds } from "./evidence.js";
import { isRecord, notApplicable } from "./metadata.js";
import type { TaskCheckContext } from "./check-context.js";
import {
  taskCheckUsesInput,
  type MCPTasksCheckId,
  type MCPTasksCheckResult,
} from "./types.js";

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
 * The raw `tasks/get` answers for the run's task on the extension wire, once
 * the task was read until it ends or waits for input (see {@link followTask}).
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
  const pollError = await followTask(context, createdTaskId);
  return {
    taskId: createdTaskId,
    states: findRawTaskStates(
      received,
      createdTaskId,
      sentRequestIds(sent, "tasks/get")
    ),
    pollError,
  };
}

/**
 * Reads the task until it ends or waits for input, once per group, and gives
 * why that stopped early, when it did. The group runner does it when one of
 * the group's checks uses input. Otherwise the first check to ask polls the
 * task here, and later checks reuse that poll instead of waiting on the task
 * again. An answer seen already is not enough: `tasks-created-task-readable`
 * reads the task once, right after it is made, and the states after that read
 * would go unchecked.
 */
export async function followTask(
  context: TaskCheckContext,
  taskId: string
): Promise<unknown> {
  if ([...context.selected].some(taskCheckUsesInput)) return context.pollError;
  if (!context.checkPoll) {
    const polled = await context.operations.pollToTerminal(
      context.manager,
      context.serverId,
      context.wire,
      taskId,
      { stopOnInputRequired: true }
    );
    context.checkPoll = { error: polled.error };
  }
  return context.checkPoll.error;
}
