/**
 * `tasks-partial-update-keeps-unanswered`.
 *
 * Tasks extension, Task Polling: on `input_required` "the `inputRequests`
 * field MUST contain all outstanding requests from the server to the client
 * that need to be fulfilled before the task can proceed". A server MAY accept
 * an answer to only some of them, and "in that case the task remains in
 * `input_required` until the remaining responses arrive" (Task Update
 * Requests). So after a partial `tasks/update`, a task that still waits for
 * input must still list every request that got no answer.
 *
 * The check has its own run group and so its own task: the group's poll
 * answers the requests the configured `inputResponses` cover, then reads the
 * task until it is seen waiting again. This file only grades what that left.
 */
import { needsSetupDetails } from "../conformance-input.js";
import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import { isTasksExtensionEra } from "../mcp-client-manager/tasks-dispatch.js";
import type { TaskCheckContext } from "./check-context.js";
import {
  couldNotRun,
  errorMessage,
  failed,
  isRecord,
  notApplicable,
  passed,
} from "./metadata.js";
import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";

const ID = "tasks-partial-update-keeps-unanswered";

const ANSWER_ONE_ONLY_MESSAGE =
  "The prefilled answers covered every request the task made, so nothing was left unanswered. Remove the answer to one request, then run again.";
const NO_MATCHING_ANSWER_MESSAGE =
  "The prefilled answers did not match any key the task requested.";

const quote = (keys: readonly string[]) =>
  keys.map((key) => JSON.stringify(key)).join(", ");

export function partialUpdateKeepsUnanswered(
  context: TaskCheckContext
): MCPTasksCheckResult {
  const startedAt = Date.now();
  const { wire, createdTaskId, inputRequiredTask, inputLeg, finalTask } =
    context;
  if (wire !== "extension")
    return notApplicable(ID, "tasks/update is an extension-wire method");
  if (!createdTaskId) return context.noTask(ID);
  if (!inputRequiredTask)
    return notApplicable(
      ID,
      `task ${createdTaskId} never reported input_required, so there was no input request to answer`
    );
  const requested = isRecord(inputRequiredTask.inputRequests)
    ? Object.keys(inputRequiredTask.inputRequests)
    : [];
  if (requested.length < 2)
    return notApplicable(
      ID,
      `The task asked for ${requested.length === 1 ? "one input" : "no input"} only, so no answer could be partial. This check needs a task that asks for two or more inputs at once.`,
      { requested }
    );
  if (!inputLeg || inputLeg.outcome === "no-responses-configured")
    // Answers are opt-in operator setup, not a server obligation.
    return notApplicable(
      ID,
      `The task asked for ${quote(requested)} but no inputResponses were configured; supply an answer to one of them to send a partial tasks/update`,
      { requested }
    );
  if (inputLeg.outcome === "no-matching-responses")
    return couldNotRun(ID, NO_MATCHING_ANSWER_MESSAGE, {
      requested,
      ...needsSetupDetails("tasksProbe", NO_MATCHING_ANSWER_MESSAGE),
    });
  const answered = inputLeg.answered ?? [];
  const unanswered = requested.filter((key) => !answered.includes(key));
  if (unanswered.length === 0)
    return couldNotRun(ID, ANSWER_ONE_ONLY_MESSAGE, {
      requested,
      answered,
      ...needsSetupDetails("tasksProbe", ANSWER_ONE_ONLY_MESSAGE),
    });
  const details = { requested, answered, unanswered };
  if (inputLeg.outcome === "update-rejected")
    // Accepting a partial set is a MAY, so a refusal breaks nothing here.
    return notApplicable(
      ID,
      `The server refused the partial tasks/update (${inputLeg.code ?? "no code"}: ${
        inputLeg.message ?? "no message"
      }), which it may do, so there was nothing to check. If the answer itself is wrong, fix it in setup.`,
      details
    );
  if (context.pollError !== undefined)
    return couldNotRun(
      ID,
      `reading task ${createdTaskId} after the partial tasks/update failed: ${errorMessage(
        context.pollError
      )}`,
      details
    );
  // The frame the answer was sent from is not a read of what came after it.
  if (!finalTask || finalTask === context.inputSnapshots.at(-1))
    return couldNotRun(
      ID,
      `task ${createdTaskId} was not read again after the partial tasks/update within ${context.operations.config.pollTimeoutMs}ms`,
      details
    );
  if (finalTask.status !== "input_required")
    return notApplicable(
      ID,
      `After the partial answer the task went to ${JSON.stringify(
        finalTask.status
      )} and did not wait for the rest, so there was no unanswered request left to list.`,
      { ...details, status: finalTask.status }
    );
  const listed = isRecord(finalTask.inputRequests)
    ? Object.keys(finalTask.inputRequests)
    : [];
  const missing = unanswered.filter((key) => !listed.includes(key));
  return missing.length === 0
    ? passed(ID, Date.now() - startedAt, { ...details, listed })
    : failed(
        ID,
        Date.now() - startedAt,
        `After an answer to ${quote(answered)} only, the task still reports input_required but its inputRequests ${
          listed.length === 0 ? "is empty" : `lists only ${quote(listed)}`
        }: ${quote(missing)} got no answer and is missing. inputRequests must contain every outstanding request.`,
        { ...details, listed, missing }
      );
}

/**
 * A run pinned to a version before the tasks extension cannot reach the
 * extension wire, so this check does not apply to it even when the server
 * could not be reached at all (a login wall). `undefined` for any other check
 * or run.
 */
export function partialUpdateCheckOffPinnedVersion(
  id: MCPTasksCheckId,
  serverConfig: MCPServerConfig
): MCPTasksCheckResult | undefined {
  if (id !== ID) return undefined;
  const pinned = (serverConfig as { mcpProtocolVersion?: unknown })
    .mcpProtocolVersion;
  if (typeof pinned !== "string" || isTasksExtensionEra(pinned)) {
    return undefined;
  }
  return notApplicable(
    id,
    `check applies to the extension wire only, and this run is pinned to ${pinned}`
  );
}
