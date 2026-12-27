import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import type { TasksWire } from "../mcp-client-manager/tasks-dispatch.js";
import type {
  MCPTasksCheckId,
  MCPTasksCheckResult,
  MCPTasksPassedAdvice,
  MCPTasksReadinessWarning,
  MCPTasksUncheckedAdvice,
} from "./types.js";
import type { TaskOperations } from "./task-operations.js";
import type { InputRequiredLeg, RawTaskResponse } from "./evidence.js";
import type { InputRequiredResultLeg } from "./input-required-result.js";
export interface TaskCheckContext {
  operations: TaskOperations;
  wire: TasksWire;
  inputSnapshots: Record<string, unknown>[];
  repeatedInputKeys?: string[];
  /** Answered keys that later held another request, which stopped the poll. */
  changedInputKeys?: string[];
  legacyCreatedTask?: Record<string, unknown>;
  finalTask?: Record<string, unknown>;
  createdTaskId?: string;
  /** The decoded answer to the creation call, or the error it threw. */
  creationResult?: unknown;
  noTask: (id: MCPTasksCheckId) => MCPTasksCheckResult;
  selected: Set<MCPTasksCheckId>;
  checks: MCPTasksCheckResult[];
  manager: MCPClientManager;
  serverId: string;
  inputRequiredTask?: Record<string, unknown>;
  inputLeg?: InputRequiredLeg;
  /** A later `tasks/update` the server rejected after an earlier answer went in. It stopped the poll. */
  rejectedInputLeg?: InputRequiredLeg;
  /**
   * Every key a `tasks/update` of this run delivered, from all its updates.
   * `inputLeg` holds one update only: a later one with a bad ack replaces it.
   */
  answeredInputKeys?: string[];
  /** The 2025-11-25 `tasks/result` calls made for a task parked on `input_required`. */
  resultLeg?: InputRequiredResultLeg;
  /** Why polling stopped, when a task read failed after an earlier one worked. */
  pollError?: unknown;
  /**
   * The poll a check made itself because the group made none, so the checks
   * after it reuse it (`followTask`).
   */
  checkPoll?: { error?: unknown };
  received: unknown[];
  sent: unknown[];
  rawCreation?: RawTaskResponse;
  readiness: MCPTasksReadinessWarning[];
  uncheckedAdvice: MCPTasksUncheckedAdvice[];
  /** Advice the run checked and the server already meets. */
  passedAdvice: MCPTasksPassedAdvice[];
}
