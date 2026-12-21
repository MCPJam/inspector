import { runInputRequestsCompleteCheck } from "./input-requests-complete.js";
import { missingAnswerMessage } from "./input-request-keys.js";
import { TASKS_READINESS_CATALOG } from "../conformance-catalog.js";

import {
  isRecord,
  errorCode,
  errorMessage,
  passed,
  failed,
  notApplicable,
  couldNotRun,
} from "./metadata.js";
import {
  validateTaskTtlShape,
  validateTaskStatusPayload,
  failedTaskLacksStatusMessage,
  validateTaskTtlIntegerShape,
} from "./shapes.js";
import {
  TERMINAL_STATUSES,
  METHOD_NOT_FOUND,
  findRawTaskStates,
  findRawCreationTask,
  isRawTaskShaped,
  sentRequestIds,
} from "./evidence.js";
import {
  completedTaskResultProblem,
  failedTaskErrorProblem,
  findRawTaskResults,
  taskResultPayloadViolations,
} from "./task-result-payload.js";
import type { TaskCheckContext } from "./check-context.js";
import { needsSetupDetails } from "../conformance-input.js";
import { runGetStatusValidCheck } from "./get-status-valid.js";

const TASK_ANSWERS_REJECTED_MESSAGE =
  "The server rejected your input answers, so there was nothing to check. Fix the answers in setup, then run again.";
export async function runReadChecks(context: TaskCheckContext) {
  const {
    operations,
    wire,
    finalTask,
    createdTaskId,
    noTask,
    selected,
    checks,
    manager,
    serverId,
    inputRequiredTask,
    inputLeg,
    received,
    sent,
    rawCreation,
    readiness,
    uncheckedAdvice,
    passedAdvice,
  } = context;
  if (selected.has("tasks-ttl-shape")) {
    const stepStartedAt = Date.now();
    const tasks = [...context.inputSnapshots];
    if (finalTask) tasks.push(finalTask);
    // The raw tasks/get answers on both wires: the client refuses a task
    // whose ttlMs is not a number, so the decoded view never shows the frames
    // this check grades (T6.F1). A creation missing fields is T3's (T3.F4).
    if (createdTaskId) {
      const getIds = sentRequestIds(sent, "tasks/get");
      tasks.push(...findRawTaskStates(received, createdTaskId, getIds));
    }
    const sawTaskRead = tasks.length > 0;
    // A bad legacy creation TTL can fail the check, but passing needs a task read.
    if (wire === "legacy" && createdTaskId && context.legacyCreatedTask) {
      tasks.push(context.legacyCreatedTask);
    }
    const observed = tasks.map((task) => validateTaskTtlShape(wire, task));
    const violations = [
      ...new Set(observed.flatMap((result) => result.violations)),
    ];
    if (violations.length) {
      checks.push(
        failed(
          "tasks-ttl-shape",
          Date.now() - stepStartedAt,
          `${violations.length} TTL shape violation(s)`,
          { violations }
        )
      );
    } else if (!sawTaskRead) {
      checks.push(noTask("tasks-ttl-shape"));
    } else {
      const warnings = [
        ...new Set(observed.flatMap((result) => result.warnings)),
      ];
      checks.push(
        passed(
          "tasks-ttl-shape",
          Date.now() - stepStartedAt,
          undefined,
          warnings
        )
      );
    }
  }

  if (selected.has("tasks-inline-result")) {
    const stepStartedAt = Date.now();
    // 2025-11-25: the `tasks/result` this run sent while the task was asking
    // for input. Shown on every verdict, so the report says it came first.
    const leg = context.resultLeg;
    const resultCall = leg?.details();
    // 2026-07-28: the client refuses a completed task with no `result` (or a
    // failed one with no `error`), so the poll stops before the terminal
    // status. The raw `tasks/get` answer still shows it, and is graded.
    const rawTerminal =
      wire === "extension" &&
      createdTaskId &&
      finalTask &&
      !TERMINAL_STATUSES.has(String(finalTask.status))
        ? findRawTaskStates(
            received,
            createdTaskId,
            sentRequestIds(sent, "tasks/get")
          )
            .filter((state) => TERMINAL_STATUSES.has(String(state.status)))
            .pop()
        : undefined;
    const graded:
      { status?: unknown; result?: unknown; error?: unknown } | undefined =
      rawTerminal ?? finalTask;
    // The answer the server rejected, which stopped the poll.
    const rejected =
      context.rejectedInputLeg ??
      (inputLeg?.outcome === "update-rejected" ? inputLeg : undefined);
    // Keys the task waits on that no answer went to and setup has none for.
    // The run stops at once on them, so no time limit was reached either.
    const configured = operations.config.inputResponses ?? {};
    const waitingOn =
      wire === "extension" &&
      finalTask?.status === "input_required" &&
      isRecord(finalTask.inputRequests)
        ? Object.keys(finalTask.inputRequests).filter(
            (key) =>
              !(context.answeredInputKeys ?? []).includes(key) &&
              !Object.hasOwn(configured, key)
          )
        : [];
    if (!finalTask || !graded || !createdTaskId) {
      checks.push(noTask("tasks-inline-result"));
    } else if (
      !TERMINAL_STATUSES.has(String(graded.status)) &&
      rejected &&
      context.pollError === undefined
    ) {
      // A rejected answer stops the run at once, so no time limit was reached.
      // Answers that cannot satisfy what the task asked for are the caller's
      // setup to fix; a rejection of answers that fit is the server's.
      checks.push(
        rejected.answersProblem
          ? couldNotRun("tasks-inline-result", TASK_ANSWERS_REJECTED_MESSAGE, {
              requested: rejected.requested,
              answered: rejected.answered,
              answersProblem: rejected.answersProblem,
              ...needsSetupDetails("tasksProbe", TASK_ANSWERS_REJECTED_MESSAGE),
            })
          : couldNotRun(
              "tasks-inline-result",
              `tasks/update was rejected (${rejected.code ?? "no code"}: ${
                rejected.message ?? "no message"
              }), so the task stayed waiting for input and never reached a terminal status; check the configured inputResponses`,
              { requested: rejected.requested, answered: rejected.answered }
            )
      );
    } else if (
      !TERMINAL_STATUSES.has(String(graded.status)) &&
      waitingOn.length > 0 &&
      context.pollError === undefined
    ) {
      const message = missingAnswerMessage(waitingOn);
      checks.push(
        couldNotRun("tasks-inline-result", message, {
          requested: waitingOn,
          ...needsSetupDetails("tasksProbe", message),
        })
      );
    } else if (!TERMINAL_STATUSES.has(String(graded.status))) {
      checks.push(
        couldNotRun(
          "tasks-inline-result",
          context.pollError !== undefined
            ? `reading task ${createdTaskId} failed before it reached a terminal status (last status: ${String(
                finalTask.status
              )}): ${errorMessage(context.pollError)}`
            : context.changedInputKeys
              ? `The server put a new request under keys this run already answered: ${JSON.stringify(context.changedInputKeys)}. This run does not answer a key twice, so the task stayed waiting for input and never reached a terminal status.`
              : context.repeatedInputKeys
                ? `The server kept requesting keys this run already answered: ${JSON.stringify(context.repeatedInputKeys)}. The task was still waiting for input at the polling deadline.`
                : `task did not reach a terminal status within ${
                    operations.config.pollTimeoutMs
                  }ms (last status: ${String(
                    finalTask.status
                  )}); raise --poll-timeout (SDK: pollTimeoutMs) or probe a shorter-lived task`,
          resultCall
        )
      );
    } else if (wire === "extension" && graded.status === "cancelled") {
      // tasks.md:331: a cancelled task comes back with its status and nothing
      // else. The result and error rules are for completed and failed tasks
      // (:330, :332), so there is no payload to grade (catalog T7.S1).
      checks.push(
        notApplicable(
          "tasks-inline-result",
          "the task ended cancelled, which carries no result or error to check",
          { status: graded.status }
        )
      );
    } else if (wire === "extension") {
      // The inline result is the tools/call result, and the error a JSON-RPC
      // error: each is graded against the schema, not just for presence.
      const problem =
        graded.status === "completed"
          ? completedTaskResultProblem(graded.result)
          : graded.status === "failed"
            ? failedTaskErrorProblem(graded.error)
            : undefined;
      checks.push(
        problem === undefined
          ? passed("tasks-inline-result", Date.now() - stepStartedAt, {
              status: graded.status,
            })
          : failed("tasks-inline-result", Date.now() - stepStartedAt, problem, {
              status: graded.status,
              ...(rawTerminal
                ? { clientRefused: errorMessage(context.pollError) }
                : {}),
            })
      );
    } else if (
      leg &&
      resultCall &&
      finalTask.status !== "completed" &&
      leg.couldNotAnswer()
    ) {
      // The task was waiting on an answer this run could not give, and ended
      // without a result. That is not the server breaking a rule. When every
      // question got an answer that fits, the task is graded below like any
      // other finished task.
      const reason = leg.unfinishedReason(String(finalTask.status));
      checks.push(
        couldNotRun("tasks-inline-result", reason.message, {
          status: finalTask.status,
          ...resultCall,
          ...(reason.setup
            ? needsSetupDetails("tasksProbe", reason.message)
            : {}),
        })
      );
    } else {
      // "it MUST return the final result of the underlying request, whether
      // that is a successful result or a JSON-RPC error" (2025-11-25
      // tasks.mdx:464). For a task that failed or was cancelled, the
      // JSON-RPC error IS that result, as the extension branch above grades.
      // Not -32601: that says the server never ran `tasks/result` at all.
      const isFinalError = (code: number | undefined): code is number =>
        code !== undefined &&
        code !== METHOD_NOT_FOUND &&
        finalTask.status !== "completed";
      // A call that already brought the final result (or, for a task that
      // ended without completing, its final error) is graded as it came,
      // rather than asked for again.
      const held = leg?.returnedResult();
      const heldError = leg?.returnedError();
      if (!held && heldError && isFinalError(heldError.code)) {
        checks.push(
          passed("tasks-inline-result", Date.now() - stepStartedAt, {
            status: finalTask.status,
            errorCode: heldError.code,
            ...resultCall,
          })
        );
      } else {
        try {
          const result = held
            ? held.result
            : await manager.getTaskResult(serverId, createdTaskId);
          const raw = findRawTaskResults(
            received,
            sentRequestIds(sent, "tasks/result")
          ).pop();
          const payload = raw ?? (isRecord(result) ? result : undefined);
          const violations = payload
            ? taskResultPayloadViolations(
                payload,
                createdTaskId,
                raw !== undefined
              )
            : ["legacy tasks/result must return the original request's result"];
          checks.push(
            violations.length === 0
              ? passed("tasks-inline-result", Date.now() - stepStartedAt, {
                  status: finalTask.status,
                  ...resultCall,
                })
              : failed(
                  "tasks-inline-result",
                  Date.now() - stepStartedAt,
                  violations.join("; "),
                  { ...resultCall, violations }
                )
          );
        } catch (error) {
          const code = errorCode(error);
          checks.push(
            isFinalError(code)
              ? passed("tasks-inline-result", Date.now() - stepStartedAt, {
                  status: finalTask.status,
                  errorCode: code,
                  ...resultCall,
                })
              : failed(
                  "tasks-inline-result",
                  Date.now() - stepStartedAt,
                  `legacy tasks/result failed: ${errorMessage(error)}`,
                  resultCall,
                  error
                )
          );
        }
      }
    }
  }

  // Grades only the acknowledgement: "On success, the server MUST
  // acknowledge the request with an empty result" and "MUST be set to
  // `complete` on UpdateTaskResult". What the task does afterwards is
  // not graded — it may go back to `working`, ask for more input, or
  // take longer than `pollTimeoutMs`, and the extension allows all three.
  if (selected.has("tasks-update-ack-shape")) {
    const stepStartedAt = Date.now();
    if (wire !== "extension") {
      checks.push(
        notApplicable(
          "tasks-update-ack-shape",
          "tasks/update is an extension-wire method"
        )
      );
    } else if (!createdTaskId) {
      // NO TASK is a gap, not an inapplicability: the obligation went
      // untested because the run could not provoke a task at all.
      // `noTask` already draws that distinction (and reports the
      // no-probe-tool case the way resolution decided).
      checks.push(noTask("tasks-update-ack-shape"));
    } else if (
      !inputRequiredTask &&
      (!finalTask || context.pollError !== undefined)
    ) {
      // A read that failed or never worked is not a task that never asked:
      // the run never got to an update, and `noTask` says the poll failed.
      checks.push(noTask("tasks-update-ack-shape"));
    } else if (!inputRequiredTask) {
      // A task that completes without ever asking for anything is the
      // normal case, and there is genuinely no update to grade — so
      // this one IS an inapplicability.
      checks.push(
        notApplicable(
          "tasks-update-ack-shape",
          `task ${createdTaskId} never reported input_required, so there was no tasks/update to send`
        )
      );
    } else if (!inputLeg || inputLeg.outcome === "no-responses-configured") {
      // Answers are opt-in operator setup, not a server obligation, so
      // leaving them out costs the server nothing.
      checks.push(
        notApplicable(
          "tasks-update-ack-shape",
          `task requested input for ${JSON.stringify(
            inputLeg?.requested ?? []
          )} but no matching inputResponses were configured; supply inputResponses to exercise tasks/update`
        )
      );
    } else if (inputLeg.outcome === "no-matching-responses") {
      const message =
        "The prefilled answers did not match any key the task requested.";
      checks.push(
        couldNotRun("tasks-update-ack-shape", message, {
          requested: inputLeg.requested,
          ...needsSetupDetails("tasksProbe", message),
        })
      );
    } else if (inputLeg.outcome === "update-rejected") {
      // The MUST is conditioned on success, and the answers are
      // operator-supplied, so a rejection leaves no acknowledgement to
      // grade rather than proving a defect.
      // Answers that cannot satisfy what the task asked for are the caller's
      // setup to fix; a rejection of answers that fit is the server's.
      checks.push(
        inputLeg.answersProblem
          ? couldNotRun(
              "tasks-update-ack-shape",
              TASK_ANSWERS_REJECTED_MESSAGE,
              {
                requested: inputLeg.requested,
                answered: inputLeg.answered,
                answersProblem: inputLeg.answersProblem,
                ...needsSetupDetails(
                  "tasksProbe",
                  TASK_ANSWERS_REJECTED_MESSAGE
                ),
              }
            )
          : couldNotRun(
              "tasks-update-ack-shape",
              `tasks/update was rejected (${inputLeg.code ?? "no code"}: ${
                inputLeg.message ?? "no message"
              }), so there was no acknowledgement to grade; check the configured inputResponses`,
              { requested: inputLeg.requested, answered: inputLeg.answered }
            )
      );
    } else {
      const violations = inputLeg.ackVerdict?.violations ?? [];
      const details = {
        requested: inputLeg.requested,
        answered: inputLeg.answered,
      };
      checks.push(
        violations.length === 0
          ? passed(
              "tasks-update-ack-shape",
              Date.now() - stepStartedAt,
              details,
              inputLeg.ackVerdict?.warnings ?? []
            )
          : failed(
              "tasks-update-ack-shape",
              Date.now() - stepStartedAt,
              `tasks/update was not acknowledged with an empty result: ${violations.join(
                "; "
              )}`,
              details
            )
      );
    }
  }

  await runGetStatusValidCheck(context);

  if (selected.has("tasks-status-payload-shape")) {
    const stepStartedAt = Date.now();
    // The payload rules below are the EXTENSION's (`result` inline on
    // `completed`, `error` on `failed`, `inputRequests` on
    // `input_required`). The legacy 2025-11-25 wire delivers a
    // completed task's result through a separate `tasks/result` call,
    // so grading a legacy payload against them reports a violation the
    // server never committed. Every sibling check gates on this; this
    // one did not.
    //
    // RAW, not the decoded task: the SDK's own payload schema rejects a
    // `failed` task with no `error` before any check sees it, so
    // reading the decoded task would score a server green on exactly
    // the malformed states this check exists to catch.
    //
    // EVERY observed payload, not just the final one. A run that
    // answers an `input_required` gate sees several statuses, and
    // grading only the state the task ended in would let a malformed
    // `input_required` frame pass behind a well-formed `completed` one.
    const rawStates =
      createdTaskId && wire === "extension"
        ? findRawTaskStates(
            received,
            createdTaskId,
            sentRequestIds(sent, "tasks/get")
          )
        : [];
    if (wire !== "extension") {
      checks.push(
        notApplicable(
          "tasks-status-payload-shape",
          "check applies to the extension wire only"
        )
      );
    } else if (rawStates.length === 0) {
      checks.push(
        createdTaskId
          ? couldNotRun(
              "tasks-status-payload-shape",
              `no raw tasks/get payload for task ${createdTaskId} was observed, so no status payload could be inspected`
            )
          : noTask("tasks-status-payload-shape")
      );
    } else {
      // Deduped by status + text: a server re-sends the same snapshot on
      // every poll while a gate is open, and reporting one violation
      // per poll would bury the finding in repeats of itself.
      const violations = new Set<string>();
      const warnings = new Set<string>();
      for (const state of rawStates) {
        const verdict = validateTaskStatusPayload(state);
        for (const violation of verdict.violations) {
          violations.add(`${String(state.status)}: ${violation}`);
        }
        for (const warning of verdict.warnings) {
          warnings.add(`${String(state.status)}: ${warning}`);
        }
      }
      if (rawStates.some(failedTaskLacksStatusMessage)) {
        readiness.push({
          id: "tasks-readiness-failed-status-message",
          checkId: "tasks-status-payload-shape",
          title:
            TASKS_READINESS_CATALOG["tasks-readiness-failed-status-message"]
              .title,
          severity: "warning",
          specStrength: "SHOULD",
          message:
            "A failed task carries no `statusMessage`; the extension recommends one so a human can see why it failed.",
          informational: true,
        });
      } else if (rawStates.some((state) => state.status === "failed")) {
        passedAdvice.push({
          id: "tasks-readiness-failed-status-message",
          title:
            TASKS_READINESS_CATALOG["tasks-readiness-failed-status-message"]
              .title,
          specStrength: "SHOULD",
        });
      } else {
        uncheckedAdvice.push({
          id: "tasks-readiness-failed-status-message",
          title:
            TASKS_READINESS_CATALOG["tasks-readiness-failed-status-message"]
              .title,
          reason:
            "Not checked: the task didn't fail, so there was no failure reason to look at.",
        });
      }
      const observedStatuses = [
        ...new Set(rawStates.map((state) => String(state.status))),
      ];
      const details = {
        observedStatuses,
        inspectedPayloads: rawStates.length,
      };
      checks.push(
        violations.size === 0
          ? passed(
              "tasks-status-payload-shape",
              Date.now() - stepStartedAt,
              details,
              warnings.size > 0 ? [...warnings] : undefined
            )
          : failed(
              "tasks-status-payload-shape",
              Date.now() - stepStartedAt,
              `task status payload is incomplete: ${[...violations].join(
                "; "
              )}`,
              details
            )
      );
    }
  }

  await runInputRequestsCompleteCheck(context);

  if (selected.has("tasks-ttl-integer-shape")) {
    const stepStartedAt = Date.now();
    let integerTaskId = createdTaskId;
    if (!integerTaskId && rawCreation) {
      // The client could not decode the creation as a task, but the raw
      // frame names one. Use it only when the frame is task-shaped, not
      // an ordinary tool result that carries a `taskId` field.
      const raw = findRawCreationTask(
        received,
        rawCreation.taskId,
        sentRequestIds(sent, "tools/call")
      );
      if (raw && isRawTaskShaped(raw)) {
        integerTaskId = rawCreation.taskId;
      }
    }
    // Both wires. 2025-11-25 schema.json types `Task.ttl` as integer or null
    // and `Task.pollInterval` as integer, as the extension types its fields.
    if (!integerTaskId) {
      checks.push(noTask("tasks-ttl-integer-shape"));
    } else {
      // EVERY task payload the server sent, not just the last. The
      // creation result and each `tasks/get` answer are all a `Task`,
      // both values MAY change across polls (tasks.md:308, :340), so a
      // fractional value on any one of them breaks the schema even when
      // the final one is clean. Read raw, like the status-payload check,
      // so the decoder cannot hide a value — and so a bad creation
      // result is still judged when no `tasks/get` was ever answered,
      // or when the client could not decode the creation as a task at
      // all (the raw frame still names its `taskId`). The decoded final
      // task is the fallback when no raw frame was captured.
      // On 2025-11-25 the creation's `Task` sits under `result.task`, which
      // the raw lookup (a flat extension task) does not read.
      const creationPayload =
        wire === "legacy"
          ? context.legacyCreatedTask
          : findRawCreationTask(
              received,
              integerTaskId,
              sentRequestIds(sent, "tools/call")
            );
      const rawStates = findRawTaskStates(
        received,
        integerTaskId,
        sentRequestIds(sent, "tasks/get")
      );
      const payloads: Array<{ source: string; task: unknown }> = [
        // A flat extension creation is a `Task` only when task-shaped; an
        // ordinary tool result may carry a `taskId` and other extra fields.
        // A 2025-11-25 `CreateTaskResult.task` is the `Task` by position, so
        // it is graded as it is, extra fields and all.
        ...(creationPayload &&
        (wire === "legacy" || isRawTaskShaped(creationPayload))
          ? [{ source: "tools/call", task: creationPayload }]
          : []),
        ...rawStates.map((state) => ({
          source: `tasks/get ${String(state.status)}`,
          task: state,
        })),
      ];
      if (payloads.length === 0 && finalTask) {
        payloads.push({ source: "final task", task: finalTask });
      }
      if (payloads.length === 0) {
        checks.push(noTask("tasks-ttl-integer-shape"));
      } else {
        // Deduped: a server re-sends the same snapshot on every poll.
        const violations = new Set<string>();
        const warnings = new Set<string>();
        for (const { source, task } of payloads) {
          const verdict = validateTaskTtlIntegerShape(wire, task);
          for (const violation of verdict.violations) {
            violations.add(`${source}: ${violation}`);
          }
          for (const warning of verdict.warnings) {
            warnings.add(`${source}: ${warning}`);
          }
        }
        const details = { inspectedPayloads: payloads.length };
        checks.push(
          violations.size === 0
            ? passed(
                "tasks-ttl-integer-shape",
                Date.now() - stepStartedAt,
                details,
                warnings.size > 0 ? [...warnings] : undefined
              )
            : failed(
                "tasks-ttl-integer-shape",
                Date.now() - stepStartedAt,
                `task TTL/poll interval are not integer milliseconds: ${[
                  ...violations,
                ].join("; ")}`,
                details
              )
        );
      }
    }
  }
}
