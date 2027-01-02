import { createHash } from "node:crypto";
import { needsSetupDetails } from "../conformance-input.js";
import type { TaskCheckContext } from "./check-context.js";
import { TERMINAL_STATUSES } from "./evidence.js";
import type { InputRequiredLeg } from "./evidence.js";
import { followTask } from "./observed-task-states.js";
import {
  couldNotRun,
  errorMessage,
  failed,
  isRecord,
  notApplicable,
  passed,
} from "./metadata.js";
import { canonical } from "./plan.js";
import type { MCPTasksCheckId, MCPTasksCheckResult } from "./types.js";

/**
 * The input request key checks (tasks.md, Task Update Requests): "Each request
 * key in `inputRequests` MUST be unique over the lifetime of a single task. A
 * server MUST NOT reuse a key for a subsequent server-to-client request after
 * a response for that key has been delivered, and MUST NOT use the same key to
 * refer to two distinct requests over a task's lifetime."
 *
 * All of them read the same record: every `tasks/get` answer the run got for
 * the task, and every `tasks/update` the server acknowledged, in the order
 * they arrived.
 *
 * `tasks/update` is eventually consistent: a `tasks/get` sent right after an
 * answer may still show the answered request. So a key that is still there
 * with the same request is never a failure. Only two things are: the key
 * holds a different request, or the key is shown again after a `tasks/get`
 * showed it gone.
 */
export const INPUT_KEY_ONE_REQUEST_ID =
  "tasks-input-request-key-one-request" satisfies MCPTasksCheckId;

export const INPUT_KEY_NOT_REUSED_ID =
  "tasks-input-request-key-not-reused" satisfies MCPTasksCheckId;

export const INPUT_KEYS_UNIQUE_ID =
  "tasks-input-request-keys-unique" satisfies MCPTasksCheckId;

export type InputKeyEvent =
  /** A `tasks/get` answer: the task's status and the requests it showed. */
  | { kind: "read"; status: unknown; requests: Record<string, unknown> }
  /** A `tasks/update` the server acknowledged, with the keys it answered. */
  | { kind: "answered"; keys: string[] };

/**
 * Whether two requests shown under one key are the same request. Key order
 * does not count, and neither does `params._meta`: it is metadata about the
 * message, not part of the question, and a server may stamp it fresh on every
 * `tasks/get` (a new `traceparent`, say) while it asks the same thing. So a
 * request with no `params` (they are optional on `roots/list`), with `{}` or
 * with only `_meta` is one request.
 */
export function sameInputRequest(a: unknown, b: unknown): boolean {
  return canonical(withoutRequestMeta(a)) === canonical(withoutRequestMeta(b));
}

function withoutRequestMeta(request: unknown): unknown {
  if (!isRecord(request) || !isRecord(request.params)) return request;
  const { _meta: _ignored, ...params } = request.params;
  const { params: _params, ...rest } = request;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

/** The run's `tasks/get` answers and acknowledged answers for one task, in order. */
export function readInputKeyTimeline(
  sent: unknown[],
  received: unknown[],
  taskId: string
): InputKeyEvent[] {
  const requests = new Map<
    string,
    { method: string; params: Record<string, unknown> }
  >();
  for (const message of sent) {
    if (!isRecord(message) || !isRecord(message.params)) continue;
    if (message.method !== "tasks/get" && message.method !== "tasks/update")
      continue;
    if (message.params.taskId !== taskId) continue;
    if (typeof message.id !== "string" && typeof message.id !== "number")
      continue;
    requests.set(String(message.id), {
      method: message.method,
      params: message.params,
    });
  }
  const events: InputKeyEvent[] = [];
  for (const message of received) {
    if (!isRecord(message) || !isRecord(message.result)) continue;
    const request = requests.get(String(message.id));
    if (!request) continue;
    if (request.method === "tasks/get") {
      const shown = message.result.inputRequests;
      events.push({
        kind: "read",
        status: message.result.status,
        requests: isRecord(shown) ? shown : {},
      });
    } else if (isRecord(request.params.inputResponses)) {
      events.push({
        kind: "answered",
        keys: Object.keys(request.params.inputResponses),
      });
    }
  }
  return events;
}

export interface InputKeyFindings {
  /** How many `tasks/get` answers were read. */
  reads: number;
  /** Every key any answer showed. */
  keys: string[];
  /** Keys that two or more answers showed, so their requests were compared. */
  comparedKeys: string[];
  /** Keys whose answer the server acknowledged. */
  deliveredKeys: string[];
  /** The last `tasks/get` answer showed a finished task. */
  ended: boolean;
  /** The last `tasks/get` answer showed a task waiting for input (`input_required`). */
  waiting: boolean;
  /** The first key that held two different requests. */
  swapped?: {
    key: string;
    firstRequest: unknown;
    laterRequest: unknown;
    /** The other request showed up after the key's answer was delivered. */
    afterAnswer: boolean;
  };
  /** The first key the server used again after its answer was delivered. */
  reused?: {
    key: string;
    /** `came-back`: shown again after a read without it. `new-request`: it holds another request. */
    how: "came-back" | "new-request";
    request: unknown;
  };
  /**
   * Keys the last `tasks/get` answer was waiting on (`input_required`) that
   * no answer was delivered for.
   */
  unansweredKeys: string[];
}

export function findInputKeyProblems(
  events: InputKeyEvent[]
): InputKeyFindings {
  const first = new Map<string, unknown>();
  const last = new Map<string, unknown>();
  const shownIn = new Map<string, number>();
  /** Answered keys, each with the request it held when the answer went in. */
  const delivered = new Map<string, unknown>();
  /** Answered keys that a later `tasks/get` no longer showed. */
  const gone = new Set<string>();
  const findings: InputKeyFindings = {
    reads: 0,
    keys: [],
    unansweredKeys: [],
    comparedKeys: [],
    deliveredKeys: [],
    ended: false,
    waiting: false,
  };
  const same = sameInputRequest;
  for (const event of events) {
    if (event.kind === "answered") {
      for (const key of event.keys) {
        if (!delivered.has(key)) delivered.set(key, last.get(key));
      }
      continue;
    }
    findings.reads += 1;
    findings.ended = TERMINAL_STATUSES.has(String(event.status));
    findings.waiting = event.status === "input_required";
    for (const [key, request] of Object.entries(event.requests)) {
      shownIn.set(key, (shownIn.get(key) ?? 0) + 1);
      if (!first.has(key)) first.set(key, request);
      else if (!findings.swapped && !same(first.get(key), request)) {
        findings.swapped = {
          key,
          firstRequest: first.get(key),
          laterRequest: request,
          afterAnswer: delivered.has(key),
        };
      }
      if (!findings.reused && delivered.has(key)) {
        if (gone.has(key)) {
          findings.reused = { key, how: "came-back", request };
        } else if (!same(delivered.get(key), request)) {
          findings.reused = { key, how: "new-request", request };
        }
      }
      last.set(key, request);
    }
    for (const key of delivered.keys()) {
      if (!Object.hasOwn(event.requests, key)) gone.add(key);
    }
  }
  findings.keys = [...first.keys()];
  findings.comparedKeys = findings.keys.filter(
    (key) => (shownIn.get(key) ?? 0) > 1
  );
  findings.deliveredKeys = [...delivered.keys()];
  const lastRead = events.filter((event) => event.kind === "read").at(-1);
  if (lastRead?.kind === "read" && lastRead.status === "input_required") {
    findings.unansweredKeys = Object.keys(lastRead.requests).filter(
      (key) => !delivered.has(key)
    );
  }
  return findings;
}

/** What the checks need beyond the findings: why reading stopped early, if it did. */
interface InputKeyObservation {
  findings: InputKeyFindings;
  pollError?: unknown;
}

/**
 * Reads the task until it finishes or waits for input, when no other check in
 * the group already did. A task that waits is read three times before the
 * read stops, which is what lets one key's request be compared across reads.
 */
async function observeInputKeys(
  context: TaskCheckContext
): Promise<InputKeyObservation> {
  const { wire, createdTaskId } = context;
  if (wire !== "extension" || !createdTaskId) {
    return { findings: findInputKeyProblems([]) };
  }
  const pollError = await followTask(context, createdTaskId);
  const events = readInputKeyTimeline(
    context.sent,
    context.received,
    createdTaskId
  );
  const step = context.operations.step;
  // Compare stable request fingerprints across reconnects without storing prompts.
  const timeline = step
    ? [
        ...(step.resume?.timeline ?? []),
        ...events.map((event) =>
          event.kind === "answered"
            ? event
            : {
                kind: event.kind,
                status: String(event.status),
                requests: Object.fromEntries(
                  Object.entries(event.requests).map(([key, value]) => [
                    key,
                    createHash("sha256")
                      .update(canonical(withoutRequestMeta(value)))
                      .digest("hex"),
                  ])
                ),
              }
        ),
      ]
    : undefined;
  if (step?.next && timeline) step.next.timeline = timeline;
  return {
    findings: findInputKeyProblems(timeline ?? events),
    ...(pollError === undefined ? {} : { pollError }),
  };
}

/**
 * The verdicts every input key check shares, before its own rule: nothing to
 * look at, or a task that never asked for input.
 */
function withoutInputRequests(
  id: MCPTasksCheckId,
  context: TaskCheckContext,
  { findings, pollError }: InputKeyObservation
): MCPTasksCheckResult | undefined {
  const { wire, createdTaskId, noTask, operations } = context;
  if (wire !== "extension") {
    return notApplicable(id, "check applies to the extension wire only");
  }
  if (!createdTaskId) return noTask(id);
  if (findings.keys.length > 0) return undefined;
  if (pollError !== undefined) {
    return couldNotRun(
      id,
      `polling task ${createdTaskId} failed before it asked for input: ${errorMessage(pollError)}`
    );
  }
  if (findings.reads === 0) {
    return couldNotRun(
      id,
      `no tasks/get answer for task ${createdTaskId} was observed, so its input requests could not be read`
    );
  }
  if (!findings.ended) {
    return couldNotRun(
      id,
      findings.waiting
        ? `task ${createdTaskId} is waiting for input (input_required), but no tasks/get answer showed an input request, so there was no input request key to check`
        : `task ${createdTaskId} neither finished nor asked for input within ${operations.config.pollTimeoutMs}ms, so there was no input request key to check`
    );
  }
  return notApplicable(
    id,
    `task ${createdTaskId} never asked for input, so there was no input request key to check`
  );
}

const quote = (key: string) => JSON.stringify(key);

/** The setup to add when the task waits on keys this check has no answer for. */
export function missingAnswerMessage(keys: string[]): string {
  const one = keys.length === 1;
  return `The task is waiting for input under ${keys.map(quote).join(", ")}, but this check has no answer for ${
    one ? "that key" : "those keys"
  }. Add ${one ? "an answer for it" : "answers for them"} in setup, then run again.`;
}

function swappedMessage(swapped: NonNullable<InputKeyFindings["swapped"]>) {
  return `key ${quote(swapped.key)} held two different requests: a later tasks/get showed another request under it ${
    swapped.afterAnswer
      ? "after its answer was delivered"
      : "before any answer was sent"
  }. A server must not use one key for two requests over a task's lifetime`;
}

function oneRequestResult(
  context: TaskCheckContext,
  observation: InputKeyObservation,
  startedAt: number
): MCPTasksCheckResult {
  const id = INPUT_KEY_ONE_REQUEST_ID;
  const { findings } = observation;
  if (context.wire === "extension" && findings.swapped) {
    return failed(
      id,
      Date.now() - startedAt,
      swappedMessage(findings.swapped),
      {
        key: findings.swapped.key,
        firstRequest: findings.swapped.firstRequest,
        laterRequest: findings.swapped.laterRequest,
      }
    );
  }
  const early = withoutInputRequests(id, context, observation);
  if (early) return early;
  if (findings.comparedKeys.length === 0) {
    const shown = findings.keys.map(quote).join(", ");
    return couldNotRun(
      id,
      observation.pollError === undefined
        ? `only one tasks/get answer showed ${shown}, so there was no second answer to compare the request with`
        : `polling task ${context.createdTaskId} failed after one tasks/get answer showed ${shown}, so there was no second answer to compare the request with: ${errorMessage(observation.pollError)}`,
      { keys: findings.keys }
    );
  }
  return passed(id, Date.now() - startedAt, {
    keys: findings.comparedKeys,
    reads: findings.reads,
  });
}

function reusedMessage(reused: NonNullable<InputKeyFindings["reused"]>) {
  return `key ${quote(reused.key)} ${
    reused.how === "came-back"
      ? "came back in inputRequests after its answer was delivered and a tasks/get had shown it gone"
      : "held a new request after its answer was delivered"
  }. A server must not reuse a key after the response for it was delivered`;
}

/**
 * A rejected `tasks/update`. Answers that cannot fit what the task asked for
 * are the caller's setup to fix. `delivered` names the keys answered before
 * it, when the rejection came later in the run.
 */
function answersRejected(
  id: MCPTasksCheckId,
  leg: InputRequiredLeg,
  delivered: string[] = []
): MCPTasksCheckResult {
  const lost =
    delivered.length > 0
      ? `the answer to ${(leg.answered ?? []).map(quote).join(", ")} was not delivered`
      : "no answer was delivered";
  const details = { requested: leg.requested, answered: leg.answered };
  if (leg.answersProblem) {
    const message = `The server rejected your input answers, so ${lost}. Fix the answers in setup, then run again.`;
    return couldNotRun(id, message, {
      ...details,
      answersProblem: leg.answersProblem,
      ...needsSetupDetails("tasksProbe", message),
    });
  }
  return couldNotRun(
    id,
    `tasks/update was rejected (${leg.code ?? "no code"}: ${
      leg.message ?? "no message"
    }), so ${lost}; check the configured inputResponses`,
    details
  );
}

const ANSWERS_UNMATCHED_MESSAGE =
  "The prefilled answers did not match any key the task requested.";
const ANSWERS_MISSING_MESSAGE =
  "The task asked for input, but this check has no input answers. Add answers in setup, then run again.";

/**
 * What is still unknown after a run with no reuse in sight: no answer reached
 * the server, or the task was not seen to its end. `undefined` once an answer
 * was delivered and the task finished.
 */
function answerNotFollowed(
  id: MCPTasksCheckId,
  context: TaskCheckContext,
  { findings, pollError }: InputKeyObservation
): MCPTasksCheckResult | undefined {
  const { inputLeg, createdTaskId, operations } = context;
  if (findings.deliveredKeys.length > 0) {
    if (findings.ended) return undefined;
    // A later answer the server rejected stopped the run, not a time limit.
    if (context.rejectedInputLeg) {
      return answersRejected(
        id,
        context.rejectedInputLeg,
        findings.deliveredKeys
      );
    }
    // The run stops at once when the task waits on a key it has no answer
    // for, so no time limit was reached: the answer is the setup to add.
    const configured = operations.config.inputResponses ?? {};
    const waitingOn = findings.unansweredKeys.filter(
      (key) => !Object.hasOwn(configured, key)
    );
    if (pollError === undefined && waitingOn.length > 0) {
      const message = missingAnswerMessage(waitingOn);
      return couldNotRun(id, message, {
        answered: findings.deliveredKeys,
        requested: waitingOn,
        ...needsSetupDetails("tasksProbe", message),
      });
    }
    return couldNotRun(
      id,
      pollError === undefined
        ? `task ${createdTaskId} did not finish within ${operations.config.pollTimeoutMs}ms after the answer was delivered, so it is unknown whether ${findings.deliveredKeys.map(quote).join(", ")} comes back`
        : `polling task ${createdTaskId} failed after the answer was delivered: ${errorMessage(pollError)}`,
      { answered: findings.deliveredKeys }
    );
  }
  if (!inputLeg) {
    // The task never stayed waiting, so no answer was sent. That is not a
    // setup problem: say what stopped the read instead.
    const shown = findings.keys.map(quote).join(", ");
    return couldNotRun(
      id,
      pollError !== undefined
        ? `polling task ${createdTaskId} failed before an answer to ${shown} could be sent: ${errorMessage(pollError)}`
        : findings.ended
          ? `task ${createdTaskId} finished before an answer to ${shown} could be sent, so no key was answered`
          : `task ${createdTaskId} did not stay waiting for input within ${operations.config.pollTimeoutMs}ms, so no answer to ${shown} was sent`,
      { requested: findings.keys }
    );
  }
  const requested = inputLeg.requested;
  if (inputLeg.outcome === "update-rejected") {
    // No response was delivered, so there is no key to watch afterwards.
    return answersRejected(id, inputLeg);
  }
  if (inputLeg.outcome === "updated") {
    return couldNotRun(
      id,
      "tasks/update was not acknowledged with a result object, so it is unknown whether the answer was delivered",
      { requested, answered: inputLeg.answered }
    );
  }
  const message =
    inputLeg.outcome === "no-matching-responses"
      ? ANSWERS_UNMATCHED_MESSAGE
      : ANSWERS_MISSING_MESSAGE;
  return couldNotRun(id, message, {
    requested,
    ...needsSetupDetails("tasksProbe", message),
  });
}

function notReusedResult(
  context: TaskCheckContext,
  observation: InputKeyObservation,
  startedAt: number
): MCPTasksCheckResult {
  const id = INPUT_KEY_NOT_REUSED_ID;
  const { findings } = observation;
  if (context.wire === "extension" && findings.reused) {
    return failed(id, Date.now() - startedAt, reusedMessage(findings.reused), {
      key: findings.reused.key,
      request: findings.reused.request,
    });
  }
  return (
    withoutInputRequests(id, context, observation) ??
    answerNotFollowed(id, context, observation) ??
    passed(id, Date.now() - startedAt, {
      answered: findings.deliveredKeys,
      reads: findings.reads,
    })
  );
}

/**
 * The rule the other two spell out: a key is used once, for one request. It
 * fails where either of them fails, and passes only where the answered key
 * was followed to the end of the task.
 */
function uniqueResult(
  context: TaskCheckContext,
  observation: InputKeyObservation,
  startedAt: number
): MCPTasksCheckResult {
  const id = INPUT_KEYS_UNIQUE_ID;
  const { swapped, reused } = observation.findings;
  if (context.wire === "extension" && (swapped || reused)) {
    // A new request under one key right after its answer is one event the
    // two rules both name; say it once.
    const sameEvent =
      swapped?.afterAnswer === true &&
      reused?.how === "new-request" &&
      reused.key === swapped.key;
    const problems = [
      ...(swapped && !sameEvent ? [swappedMessage(swapped)] : []),
      ...(reused ? [reusedMessage(reused)] : []),
    ];
    return failed(id, Date.now() - startedAt, problems.join(". Also, "), {
      ...(swapped
        ? {
            swapped: {
              key: swapped.key,
              firstRequest: swapped.firstRequest,
              laterRequest: swapped.laterRequest,
            },
          }
        : {}),
      ...(reused
        ? { reused: { key: reused.key, request: reused.request } }
        : {}),
    });
  }
  return (
    withoutInputRequests(id, context, observation) ??
    answerNotFollowed(id, context, observation) ??
    passed(id, Date.now() - startedAt, {
      answered: observation.findings.deliveredKeys,
      reads: observation.findings.reads,
    })
  );
}

const INPUT_KEY_CHECKS = {
  [INPUT_KEY_ONE_REQUEST_ID]: oneRequestResult,
  [INPUT_KEY_NOT_REUSED_ID]: notReusedResult,
  [INPUT_KEYS_UNIQUE_ID]: uniqueResult,
} satisfies Partial<Record<MCPTasksCheckId, typeof oneRequestResult>>;
const INPUT_KEY_CHECK_IDS = Object.keys(INPUT_KEY_CHECKS) as Array<
  keyof typeof INPUT_KEY_CHECKS
>;

export async function runInputRequestKeyChecks(context: TaskCheckContext) {
  const { selected, checks } = context;
  const ids = INPUT_KEY_CHECK_IDS.filter((id) => selected.has(id));
  if (ids.length === 0) return;
  const startedAt = Date.now();
  const observation = await observeInputKeys(context);
  for (const id of ids) {
    checks.push(INPUT_KEY_CHECKS[id](context, observation, startedAt));
  }
}
