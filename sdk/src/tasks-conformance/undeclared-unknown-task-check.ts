/**
 * `tasks-undeclared-unknown-task-rejected`: ruling CQT-185-B.
 *
 * Tasks extension, Protocol Errors (tasks.md:793-799): a server MUST answer a
 * client that did not declare the extension with `-32021` on `tasks/get`,
 * `tasks/update` and `tasks/cancel`, and MUST answer `tasks/get` for a task it
 * does not have with `-32602` (a SHOULD on the other two). A non-declaring
 * client asking about a task the server does not have meets both, and the spec
 * does not say which wins.
 *
 * MCPJam's ruling (Marcelo, 18 Dec; `conformance-rulings.ts` and the Lean model
 * `sdk/verification/Conformance/UndeclaredUnknownTask.lean`): `tasks/get`
 * passes with `-32021` on HTTP 400 or with `-32602`. `tasks/update` and
 * `tasks/cancel` pass only with `-32021` on HTTP 400, because `-32602` is a
 * SHOULD there and `-32021` a MUST.
 *
 * The three requests go without the declaration and with a task id the server
 * never issued, so nothing real can change. `tasks-undeclared-capability-rejected`
 * sends the live task id and still needs `-32021` for it; this check leaves it
 * alone. Anything that is not a refusal as ruled (an answer, any other code, no
 * answer, a probe that never left) fails, as it does there.
 */
import type { TaskCheckContext } from "./check-context.js";
import {
  INVALID_PARAMS,
  describeUndeclaredProbe,
  rejectedOnWrongStatus,
  unknownTaskId,
  type UndeclaredProbe,
} from "./evidence.js";
import { couldNotRun, failed, notApplicable, passed } from "./metadata.js";
import type { MCPTasksCheckResult } from "./types.js";

const ID = "tasks-undeclared-unknown-task-rejected";

/** What the check reads of a run: the connection, and the seam that sends the probes. */
export type UnknownTaskCheckContext = Pick<
  TaskCheckContext,
  "wire" | "manager" | "serverId" | "sent"
> & {
  operations: Pick<
    TaskCheckContext["operations"],
    "probeUndeclaredTaskMethods"
  >;
};

/** Whether `probe` shows the server refusing the request as the ruling requires. */
function refusedAsRuled(probe: UndeclaredProbe): boolean {
  if (probe.outcome === "rejected") return !rejectedOnWrongStatus(probe);
  return (
    probe.method === "tasks/get" &&
    probe.outcome === "wrong-code" &&
    probe.code === INVALID_PARAMS
  );
}

function describeOffender(probe: UndeclaredProbe): string {
  return probe.outcome === "wrong-code" && probe.code === INVALID_PARAMS
    ? `${probe.method} was rejected with -32602. Only tasks/get may answer an undeclared request for an unknown task that way; ${probe.method} must be refused with -32021, because the extension makes -32602 a SHOULD there and -32021 a MUST`
    : describeUndeclaredProbe(probe);
}

export async function undeclaredUnknownTaskRejected(
  context: UnknownTaskCheckContext
): Promise<MCPTasksCheckResult> {
  if (context.wire !== "extension")
    return notApplicable(ID, "check applies to the extension wire only");
  const startedAt = Date.now();
  const taskId = unknownTaskId();
  const probes = await context.operations.probeUndeclaredTaskMethods(
    context.manager,
    context.serverId,
    taskId,
    context.sent,
    { listen: false }
  );
  if (probes === undefined)
    return couldNotRun(
      ID,
      "the connection exposes no raw request seam, so an undeclared call could not be sent and the unknown-task requirement was not tested"
    );
  const offenders = probes.filter((probe) => !refusedAsRuled(probe));
  const details = { probedTaskId: taskId, probes };
  return offenders.length === 0
    ? passed(ID, Date.now() - startedAt, details)
    : failed(
        ID,
        Date.now() - startedAt,
        `${offenders.length} undeclared request(s) for an unknown task were not refused as required: ${offenders
          .map(describeOffender)
          .join("; ")}`,
        details
      );
}
