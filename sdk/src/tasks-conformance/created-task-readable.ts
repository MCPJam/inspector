import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import type { TasksWire } from "../mcp-client-manager/tasks-dispatch.js";
import {
  extractAuthChallenge,
  getNumericStatus,
} from "../mcp-client-manager/errors.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  isAuthorizationRefusal,
} from "../conformance-authorization.js";
import {
  credentialsFromServerConfig,
  loginRequiredDetails,
} from "../conformance-login.js";
import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import { INVALID_PARAMS } from "./evidence.js";
import {
  couldNotRun,
  errorMessage,
  failed,
  isRecord,
  notApplicable,
  passed,
} from "./metadata.js";
import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";

/**
 * `tasks-created-task-readable` (tasks.md:300): "A server MUST NOT return
 * `CreateTaskResult` until the task is durably created — that is, until a
 * `tasks/get` for the returned `taskId` would resolve."
 *
 * The run sends one `tasks/get` for the new task before anything else touches
 * it, and this file reads how the server answered that one request.
 */
export const CREATED_TASK_READABLE_ID =
  "tasks-created-task-readable" satisfies MCPTasksCheckId;

/** How the server answered the `tasks/get` sent right after the creation. */
export type CreatedTaskRead =
  /** A result came back: the task resolves. */
  | { outcome: "resolved"; durationMs: number; task?: Record<string, unknown> }
  /** A JSON-RPC error came back. */
  | { outcome: "refused"; code: number; message: string; durationMs: number }
  /** No JSON-RPC answer at all (a 401, a dropped connection, a time-out). */
  | { outcome: "no-answer"; error: unknown; durationMs: number };

/**
 * Sends one `tasks/get` for `taskId` and reads the answer off the wire. The
 * wire, not the decoded task: the client refuses a task it cannot decode (a
 * status outside the five), but the server did resolve the id.
 */
export async function readCreatedTask(
  manager: MCPClientManager,
  serverId: string,
  taskId: string,
  sent: unknown[],
  received: unknown[]
): Promise<CreatedTaskRead> {
  const startedAt = Date.now();
  const sentBefore = sent.length;
  const receivedBefore = received.length;
  let failure: unknown;
  try {
    await manager.getTaskExt(serverId, taskId);
  } catch (error) {
    failure = error;
  }
  const durationMs = Date.now() - startedAt;
  const request = sent
    .slice(sentBefore)
    .find(
      (message) =>
        isRecord(message) &&
        message.method === "tasks/get" &&
        isRecord(message.params) &&
        message.params.taskId === taskId
    );
  const requestId = isRecord(request) ? request.id : undefined;
  // Only a response that came after the request. A frame that came earlier,
  // or a server's own request with the same id, is not the answer.
  const answer =
    typeof requestId === "string" || typeof requestId === "number"
      ? received
          .slice(receivedBefore)
          .find(
            (message) =>
              isRecord(message) &&
              message.id === requestId &&
              ("result" in message || "error" in message)
          )
      : undefined;
  if (isRecord(answer) && isRecord(answer.result)) {
    return { outcome: "resolved", durationMs, task: answer.result };
  }
  if (isRecord(answer) && isRecord(answer.error)) {
    return {
      outcome: "refused",
      code: Number(answer.error.code),
      message:
        typeof answer.error.message === "string" ? answer.error.message : "",
      durationMs,
    };
  }
  return { outcome: "no-answer", error: failure, durationMs };
}

export function createdTaskReadableResult(input: {
  wire: TasksWire;
  toolName?: string;
  /** The decoded creation answer, or the error the call threw. */
  creationResult: unknown;
  createdTaskId?: string;
  read?: CreatedTaskRead;
  serverConfig: MCPServerConfig;
  /** The suite's shared verdict for a run that has no task to look at. */
  noTask: (id: MCPTasksCheckId) => MCPTasksCheckResult;
}): MCPTasksCheckResult {
  const id = CREATED_TASK_READABLE_ID;
  const { wire, toolName, creationResult, createdTaskId, read } = input;
  if (wire !== "extension") {
    return notApplicable(id, "check applies to the extension wire only");
  }
  if (!createdTaskId || !read) {
    // The server may answer the call directly. No task was returned, so there
    // is no task to read. A call that threw is not such an answer: `noTask`
    // reports the failure, or the login it needs.
    if (
      toolName &&
      !createdTaskId &&
      isRecord(creationResult) &&
      !(creationResult instanceof Error) &&
      creationResult.isError !== true
    ) {
      return notApplicable(
        id,
        `${JSON.stringify(toolName)} answered with a plain result and made no task, so there was no task to read`,
        { tool: toolName }
      );
    }
    return input.noTask(id);
  }
  if (read.outcome === "resolved") {
    return passed(id, read.durationMs, { tasksGet: "resolved" });
  }
  if (read.outcome === "refused") {
    const details = {
      tasksGet: "refused",
      code: read.code,
      message: read.message,
    };
    return read.code === INVALID_PARAMS
      ? failed(
          id,
          read.durationMs,
          `the server returned task ${createdTaskId}, but the tasks/get sent right after was answered with -32602 (${read.message || "no message"}); a server must not return a task before tasks/get can read it`,
          details
        )
      : couldNotRun(
          id,
          `the tasks/get sent right after task ${createdTaskId} was created was refused with ${read.code} (${read.message || "no message"}), which does not say whether the task exists`,
          details
        );
  }
  const error = read.error;
  if (
    isAuthorizationRefusal(error) ||
    getNumericStatus(error) === 401 ||
    extractAuthChallenge(error)?.source === "http_401"
  ) {
    return couldNotRun(
      id,
      AUTHORIZATION_REQUIRED_MESSAGE,
      loginRequiredDetails(
        error,
        credentialsFromServerConfig(input.serverConfig)
      )
    );
  }
  return couldNotRun(
    id,
    `the tasks/get sent right after task ${createdTaskId} was created got no answer${
      error === undefined ? "" : `: ${errorMessage(error)}`
    }`
  );
}
