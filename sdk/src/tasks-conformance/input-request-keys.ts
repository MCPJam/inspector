import type { MCPServerConfig } from "../mcp-client-manager/index.js";
import { isTasksExtensionEra } from "../mcp-client-manager/tasks-dispatch.js";
import type { TaskCheckContext } from "./check-context.js";
import { TERMINAL_STATUSES } from "./evidence.js";
import {
  couldNotRun,
  errorMessage,
  failed,
  isRecord,
  notApplicable,
  passed,
} from "./metadata.js";
import { canonical } from "./plan.js";
import {
  taskCheckUsesInput,
  type MCPTasksCheckId,
  type MCPTasksCheckResult,
} from "./types.js";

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

export type InputKeyEvent =
  /** A `tasks/get` answer: the task's status and the requests it showed. */
  | { kind: "read"; status: unknown; requests: Record<string, unknown> }
  /** A `tasks/update` the server acknowledged, with the keys it answered. */
  | { kind: "answered"; keys: string[] };

/** The run's `tasks/get` answers and acknowledged answers for one task, in order. */
export function readInputKeyTimeline(
  sent: unknown[],
  received: unknown[],
  taskId: string
): InputKeyEvent[] {
  const requests = new Map<string, { method: string; params: Record<string, unknown> }>();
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
  /** Answered keys that a later `tasks/get` no longer showed. */
  goneKeys: string[];
  /** The last `tasks/get` answer showed a finished task. */
  ended: boolean;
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
}

export function findInputKeyProblems(
  events: InputKeyEvent[]
): InputKeyFindings {
  const first = new Map<string, unknown>();
  const last = new Map<string, unknown>();
  const shownIn = new Map<string, number>();
  /** Answered keys, each with the request it held when the answer went in. */
  const delivered = new Map<string, unknown>();
  const gone = new Set<string>();
  const findings: InputKeyFindings = {
    reads: 0,
    keys: [],
    comparedKeys: [],
    deliveredKeys: [],
    goneKeys: [],
    ended: false,
  };
  const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
  for (const event of events) {
    if (event.kind === "answered") {
      for (const key of event.keys) {
        if (!delivered.has(key)) delivered.set(key, last.get(key));
      }
      continue;
    }
    findings.reads += 1;
    findings.ended = TERMINAL_STATUSES.has(String(event.status));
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
  findings.goneKeys = [...gone];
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
  const { operations, manager, serverId, wire, createdTaskId, selected } =
    context;
  if (wire !== "extension" || !createdTaskId) {
    return { findings: findInputKeyProblems([]) };
  }
  let pollError = context.pollError;
  if (![...selected].some(taskCheckUsesInput)) {
    const polled = await operations.pollToTerminal(
      manager,
      serverId,
      wire,
      createdTaskId,
      { stopOnInputRequired: true }
    );
    pollError = polled.error;
  }
  return {
    findings: findInputKeyProblems(
      readInputKeyTimeline(context.sent, context.received, createdTaskId)
    ),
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
      `task ${createdTaskId} neither finished nor asked for input within ${operations.config.pollTimeoutMs}ms, so there was no input request key to check`
    );
  }
  return notApplicable(
    id,
    `task ${createdTaskId} never asked for input, so there was no input request key to check`
  );
}

const quote = (key: string) => JSON.stringify(key);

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
    return failed(id, Date.now() - startedAt, swappedMessage(findings.swapped), {
      key: findings.swapped.key,
      firstRequest: findings.swapped.firstRequest,
      laterRequest: findings.swapped.laterRequest,
    });
  }
  const early = withoutInputRequests(id, context, observation);
  if (early) return early;
  if (findings.comparedKeys.length === 0) {
    return couldNotRun(
      id,
      `only one tasks/get answer showed ${findings.keys.map(quote).join(", ")}, so there was no second answer to compare the request with`,
      { keys: findings.keys }
    );
  }
  return passed(id, Date.now() - startedAt, {
    keys: findings.comparedKeys,
    reads: findings.reads,
  });
}

const INPUT_KEY_CHECK_IDS: readonly MCPTasksCheckId[] = [INPUT_KEY_ONE_REQUEST_ID];

/**
 * A run pinned to a version before the tasks extension cannot reach the
 * extension wire, so these checks do not apply to it even when the server
 * could not be reached at all (a login wall). `undefined` for any other check
 * or run.
 */
export function inputKeyCheckOffPinnedVersion(
  id: MCPTasksCheckId,
  serverConfig: MCPServerConfig
): MCPTasksCheckResult | undefined {
  if (!INPUT_KEY_CHECK_IDS.includes(id)) return undefined;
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

export async function runInputRequestKeyChecks(context: TaskCheckContext) {
  const { selected, checks } = context;
  if (!selected.has(INPUT_KEY_ONE_REQUEST_ID)) return;
  const startedAt = Date.now();
  const observation = await observeInputKeys(context);
  checks.push(oneRequestResult(context, observation, startedAt));
}
