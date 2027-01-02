/**
 * `tasks-listen-no-progress-or-log`.
 *
 * Tasks extension, Task Status Notifications: "`notifications/progress` and
 * `notifications/message` notifications MUST NOT be sent on the
 * `subscriptions/listen` stream for a task".
 *
 * The check has its own run group and so its own task. It opens a listen
 * stream for that task, carrying the tasks declaration, and reads what the
 * server sends on that stream while the task runs. The run's shared message
 * log does not say which stream a message arrived on, so on HTTP the check
 * reads the body of the listen response itself. A transport with one channel
 * has no separate stream: there, the messages tagged with the listen
 * request's id are the stream.
 */
import { TaskLifecycleEngine } from "../mcp-client-manager/task-lifecycle.js";
import { setTimeout as delay } from "node:timers/promises";
import { SUBSCRIPTION_ID_META_KEY } from "../mcp-client-manager/subscription-coordinator.js";
import type { TasksWire } from "../mcp-client-manager/tasks-dispatch.js";
import { parseSseEvents } from "../mcp-conformance/raw-capture.js";
import type { TaskCheckContext } from "./check-context.js";
import {
  LISTEN_PROBE_TIMEOUT_MS,
  METHOD_NOT_FOUND,
  PARKED_INPUT_REQUIRED_POLLS,
  TERMINAL_STATUSES,
} from "./evidence.js";
import {
  couldNotRun,
  errorCode,
  errorMessage,
  failed,
  isRecord,
  notApplicable,
  passed,
} from "./metadata.js";
import type { MCPTasksCheckResult } from "./types.js";

const ID = "tasks-listen-no-progress-or-log";
const LISTEN = "subscriptions/listen";
const ACKNOWLEDGED = "notifications/subscriptions/acknowledged";
/** The two notifications a task's listen stream must not carry. */
const FORBIDDEN = ["notifications/progress", "notifications/message"];
/** How long a closed stream gets to hand over what it already sent. */
const DRAIN_MS = 500;
/**
 * How long the check keeps the stream open after it stops watching the task.
 * A task that is already done at the first read ends the watch a few
 * milliseconds after the acknowledgment, before a notification the server
 * sends right after it can arrive.
 */
const SETTLE_MS = 500;

type Opened =
  | {
      handle: Awaited<
        ReturnType<TaskCheckContext["manager"]["listenWithTasksDeclaration"]>
      >;
    }
  | { error: unknown }
  | { timedOut: true };

/** Reads one HTTP response body to its end, keeping the text. */
class StreamBody {
  text = "";
  /** Why the read stopped early: the usual end of a stream the check closed. */
  cutOff?: unknown;
  readonly done: Promise<void>;
  constructor(response: Response) {
    this.done = this.read(response).catch((error: unknown) => {
      this.cutOff = error;
    });
  }
  private async read(response: Response) {
    if (!response.body) return;
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      this.text += decoder.decode(value, { stream: true });
    }
  }
}

/** The JSON-RPC messages an SSE body carried, in order. */
export function sseMessages(body: string): Record<string, unknown>[] {
  return parseSseEvents(body)
    .filter((event) => event.terminated)
    .flatMap((event) => (Array.isArray(event.json) ? event.json : [event.json]))
    .filter(isRecord);
}

/**
 * The JSON-RPC code a refused listen carried. Off a 200 the client decodes
 * it; on another HTTP status (a 404 beside -32601) only the body has it.
 */
export function listenRefusalCode(
  error: unknown,
  body: string
): number | undefined {
  const decoded = errorCode(error);
  if (decoded !== undefined) return decoded;
  try {
    const reply: unknown = JSON.parse(body);
    const refusal = isRecord(reply) ? reply.error : undefined;
    return isRecord(refusal) && typeof refusal.code === "number"
      ? refusal.code
      : undefined;
  } catch {
    // Not one JSON document (an SSE stream, or no body): no code to read.
    return undefined;
  }
}

/**
 * Whether the check can open a task stream on this wire. Only the tasks
 * extension has one: on any other wire the check is not applicable, so a run
 * makes no task for it.
 */
export function listenCheckApplies(wire: TasksWire): boolean {
  return wire === "extension";
}

export async function listenCarriesNoProgressOrLog(
  context: TaskCheckContext
): Promise<MCPTasksCheckResult> {
  const startedAt = Date.now();
  const { operations, manager, serverId, wire, createdTaskId } = context;
  const { signal, pollTimeoutMs, serverConfig } = operations.config;
  if (!listenCheckApplies(wire))
    return notApplicable(
      ID,
      "The server does not declare the tasks extension, so there is no task stream to open."
    );
  if (!createdTaskId) return context.noTask(ID);
  if (!manager.supportsTaskDeclaredListen(serverId))
    return couldNotRun(
      ID,
      "This connection cannot open a subscriptions/listen stream that declares the tasks extension, so no task stream was opened."
    );

  const isHttp = "url" in serverConfig;
  const sentBefore = context.sent.length;
  const receivedBefore = context.received.length;
  let body: StreamBody | undefined;
  // The check sends one listen, but the client sends it again after a 401
  // or a scope step-up. The last response is the stream that opened.
  const stopObserving = operations.responseStatuses.onResponse(
    (method, response) => {
      if (method === LISTEN) body = new StreamBody(response.clone());
    }
  );
  /** A failed close is reported in the details, never as the verdict. */
  let closeError: string | undefined;
  const close = async (handle: { close(): Promise<void> }) => {
    try {
      await handle.close();
    } catch (error) {
      closeError = errorMessage(error);
    }
  };
  let opened: Opened;
  let closedBy: "server" | "check" = "check";
  try {
    signal?.throwIfAborted();
    const opening = manager.listenWithTasksDeclaration(serverId, {
      taskIds: [createdTaskId],
    });
    opened = await Promise.race([
      opening.then(
        (handle): Opened => ({ handle }),
        (error): Opened => ({ error })
      ),
      // Not ref'd, so a stream that opened at once leaves no timer holding the process.
      delay(LISTEN_PROBE_TIMEOUT_MS, undefined, { signal, ref: false }).then(
        (): Opened => ({ timedOut: true })
      ),
    ]);
    if ("timedOut" in opened)
      // Whenever it does open, do not leave it subscribed. A late refusal
      // leaves nothing to close.
      void opening.then(close, () => undefined);
    if ("handle" in opened) {
      const { handle } = opened;
      let closed = false;
      const whenClosed = handle.closed.then(
        (reason) => {
          closed = true;
          if (reason !== "local") closedBy = "server";
        },
        () => {
          closed = true;
        }
      );
      // Watch while the task runs: until the server ends the stream, the task
      // ends or parks on input, or the poll budget is spent.
      const deadline = Date.now() + pollTimeoutMs;
      const scheduler = new TaskLifecycleEngine({ absoluteFloorMs: 1 });
      const identity = {
        serverId,
        taskId: createdTaskId,
        wire: "extension" as const,
      };
      scheduler.register(identity);
      let parked = 0;
      while (!closed && Date.now() < deadline) {
        signal?.throwIfAborted();
        let task: unknown;
        try {
          task = await manager.getTaskExt(serverId, createdTaskId);
        } catch {
          // The poll is only this watch's clock: without it, stop watching.
          break;
        }
        const status = isRecord(task) ? String(task.status) : "";
        if (TERMINAL_STATUSES.has(status)) break;
        parked = status === "input_required" ? parked + 1 : 0;
        if (parked >= PARKED_INPUT_REQUIRED_POLLS) break;
        const suggested = isRecord(task) ? Number(task.pollIntervalMs) : NaN;
        const { nextPollAt } = scheduler.observe(identity, {
          status: status === "input_required" ? "input_required" : "working",
          pollIntervalMs:
            Number.isFinite(suggested) && suggested > 0
              ? suggested
              : (scheduler.get(identity)?.pollIntervalMs ?? 250),
        });
        const waitMs = Math.max(0, nextPollAt - Date.now());
        await Promise.race([
          whenClosed,
          delay(
            Math.min(waitMs, Math.max(deadline - Date.now(), 0)),
            undefined,
            {
              ref: false,
            }
          ),
        ]);
      }
      if (!closed)
        await Promise.race([
          whenClosed,
          delay(SETTLE_MS, undefined, { ref: false }),
        ]);
      if (!closed) await close(handle);
    }
  } finally {
    stopObserving();
  }
  // A stream the check closed, or never saw open, may never end by itself.
  const streamBody = body as StreamBody | undefined;
  if (streamBody)
    await Promise.race([
      streamBody.done,
      delay(DRAIN_MS, undefined, { ref: false }),
    ]);

  const listenId = context.sent
    .slice(sentBefore)
    .filter(isRecord)
    .filter((message) => message.method === LISTEN)
    .at(-1)?.id;
  const onStream = isHttp
    ? sseMessages(streamBody?.text ?? "")
    : context.received
        .slice(receivedBefore)
        .filter(isRecord)
        .filter((message) => {
          const meta = isRecord(message.params)
            ? message.params._meta
            : undefined;
          return (
            listenId !== undefined &&
            isRecord(meta) &&
            meta[SUBSCRIPTION_ID_META_KEY] === listenId
          );
        });
  const notifications = onStream
    .map((message) => message.method)
    .filter((method): method is string => typeof method === "string");
  const forbidden = FORBIDDEN.map((method) => ({
    method,
    count: notifications.filter((seen) => seen === method).length,
  })).filter((entry) => entry.count > 0);
  const details = {
    taskId: createdTaskId,
    notifications,
    ...(closeError ? { closeError } : {}),
  };

  // What the stream carried is evidence however the stream ended.
  if (forbidden.length > 0)
    return failed(
      ID,
      Date.now() - startedAt,
      `The subscriptions/listen stream opened for task ${createdTaskId} carried ${forbidden
        .map((entry) => `${entry.count} ${entry.method}`)
        .join(
          " and "
        )}. Progress and log notifications must not be sent on a task's listen stream.`,
      { ...details, forbidden }
    );
  if ("timedOut" in opened)
    return couldNotRun(
      ID,
      `The server did not acknowledge the subscriptions/listen for task ${createdTaskId} within ${LISTEN_PROBE_TIMEOUT_MS}ms, so there was no task stream to check.`,
      details
    );
  if ("error" in opened) {
    const code = listenRefusalCode(opened.error, streamBody?.text ?? "");
    if (code === METHOD_NOT_FOUND)
      return notApplicable(
        ID,
        "The server does not support subscriptions/listen (-32601), so there is no task stream to open.",
        details
      );
    return couldNotRun(
      ID,
      `The subscriptions/listen for task ${createdTaskId} did not open (${code ?? "no code"}: ${errorMessage(
        opened.error
      )}), so there was no task stream to check.`,
      details
    );
  }
  // The acknowledgment as it arrived on the stream, else as the client kept it.
  const ackParams = onStream.find(
    (message) => message.method === ACKNOWLEDGED
  )?.params;
  const ackFilter = isRecord(ackParams) ? ackParams.notifications : undefined;
  const honored = isRecord(ackFilter)
    ? ackFilter.taskIds
    : opened.handle.honoredFilter?.taskIds;
  const acknowledgedTaskIds = Array.isArray(honored) ? [...honored] : [];
  if (!acknowledgedTaskIds.includes(createdTaskId))
    return notApplicable(
      ID,
      `The server acknowledged the stream without task ${createdTaskId}, so it sends no task notifications on it and there is no task stream to check.`,
      { ...details, acknowledgedTaskIds }
    );
  return passed(ID, Date.now() - startedAt, {
    ...details,
    acknowledgedTaskIds,
    closedBy,
  });
}
