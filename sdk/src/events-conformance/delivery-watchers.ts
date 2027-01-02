/**
 * Mode-specific delivery listeners and watchers for Events conformance:
 * webhook observations, cursor-based polling, and temporary push streams.
 *
 * Each listener is prepared BEFORE any trigger runs so that events published
 * prior to the test cannot satisfy delivery checks, and every listener closes
 * within a bounded cleanup window even after cancellation or timeout.
 */

import { withDeadline } from "../conformance-timeout.js";
import { MAX_TIMER_MS } from "../events/push.js";
import { assertEventOccurrence } from "../mcp-client-manager/events-ext-guards.js";
import {
  EVENTS_SUBSCRIPTION_ID_META_KEY,
  type EventDescriptorWire,
  type EventOccurrenceWire,
} from "../mcp-client-manager/events-ext-schemas.js";
import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import type {
  EventsConformanceReceiverPort,
  ReceiverObservation,
  ReceiverRejection,
} from "./receiver.js";
import type { EventsConformanceDeliveryEvidence } from "./types.js";

export function sleepWithSignal(
  ms: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Run cleanup tasks in parallel, bounded by `timeoutMs`. Returns error notes. */
export async function runBoundedCleanup(
  tasks: Array<{ label: string; run: () => Promise<void> }>,
  timeoutMs: number
): Promise<string[]> {
  if (tasks.length === 0) return [];
  const errors: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const all = Promise.all(
    tasks.map(async (task) => {
      try {
        await task.run();
      } catch (error) {
        errors.push(
          `${task.label}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    })
  );
  const timedOut = await Promise.race([
    all.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), Math.max(100, timeoutMs));
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (timedOut) {
    errors.push(`cleanup exceeded ${timeoutMs}ms timeout`);
  }
  return errors;
}

// ── Poll listener ────────────────────────────────────────────────────────────

export interface PreparedPollListener {
  descriptor: EventDescriptorWire;
  arguments: Record<string, unknown>;
  cursor: string | null;
  nextPollMs?: number;
  nullCursorEvents: EventOccurrenceWire[];
  startedAt: number;
}

export async function preparePollListener(
  manager: MCPClientManager,
  serverId: string,
  descriptor: EventDescriptorWire,
  args: Record<string, unknown>
): Promise<PreparedPollListener> {
  const startedAt = Date.now();
  const initial = await manager.pollServerEvents(serverId, {
    name: descriptor.name,
    arguments: args,
    cursor: null,
  });
  return {
    descriptor,
    arguments: args,
    cursor: initial.cursor ?? null,
    nextPollMs: initial.nextPollMs,
    nullCursorEvents: initial.events,
    startedAt,
  };
}

export interface PollDeliveryWatchResult {
  status: "delivered" | "timeout" | "cancelled" | "error";
  evidence?: EventsConformanceDeliveryEvidence;
  pollsMade: number;
  error?: string;
}

export async function watchPollDelivery(args: {
  manager: MCPClientManager;
  serverId: string;
  listener: PreparedPollListener;
  previousIds?: ReadonlySet<string>;
  deadlineMs: number;
  signal?: AbortSignal;
}): Promise<PollDeliveryWatchResult> {
  const { manager, serverId, listener, deadlineMs, signal } = args;
  let cursor = listener.cursor;
  let nextPollMs = listener.nextPollMs;
  const baseline = new Set(
    listener.nullCursorEvents.map((event) => event.eventId)
  );
  let pollsMade = 0;

  while (Date.now() < deadlineMs) {
    if (signal?.aborted) {
      return { status: "cancelled", pollsMade };
    }
    if (pollsMade > 0) {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) break;
      const delay = Math.min(Math.max(nextPollMs ?? 100, 50), remaining);
      const ok = await sleepWithSignal(delay, signal);
      if (!ok) return { status: "cancelled", pollsMade };
    }
    if (Date.now() >= deadlineMs) break;
    pollsMade += 1;
    try {
      const remaining = Math.max(1, deadlineMs - Date.now());
      const page = await withDeadline(
        (pollSignal) =>
          manager.pollServerEvents(
            serverId,
            {
              name: listener.descriptor.name,
              arguments: listener.arguments,
              cursor,
            },
            { signal: pollSignal, timeout: remaining }
          ),
        remaining,
        () => null,
        signal
      );
      if (!page) break;
      if (signal?.aborted) return { status: "cancelled", pollsMade };
      if (Date.now() >= deadlineMs) break;
      if (page.cursor !== undefined) cursor = page.cursor;
      if (page.nextPollMs !== undefined) nextPollMs = page.nextPollMs;
      const fresh = page.events.find(
        (evt) =>
          evt.name === listener.descriptor.name &&
          !baseline.has(evt.eventId) &&
          !args.previousIds?.has(evt.eventId)
      );
      if (fresh) {
        return {
          status: "delivered",
          pollsMade,
          evidence: {
            mode: "poll",
            eventName: fresh.name,
            eventId: fresh.eventId,
            timestamp: fresh.timestamp,
            receivedAt: Date.now(),
            data: fresh.data,
          },
        };
      }
    } catch (error) {
      if (signal?.aborted) return { status: "cancelled", pollsMade };
      if (Date.now() >= deadlineMs) break;
      return {
        status: "error",
        pollsMade,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { status: signal?.aborted ? "cancelled" : "timeout", pollsMade };
}

// ── Push listener ────────────────────────────────────────────────────────────

export interface PreparedPushListener {
  descriptor: EventDescriptorWire;
  arguments: Record<string, unknown>;
  /** Fresh matching event observed on this stream (heartbeats never count). */
  getDelivery(): EventsConformanceDeliveryEvidence | undefined;
  /** Number of heartbeats observed (tracked for diagnostics, never satisfies delivery). */
  getHeartbeatCount(): number;
  getStreamError(): unknown;
  waitForDelivery(
    deadlineMs: number,
    signal?: AbortSignal
  ): Promise<{
    status: "delivered" | "timeout" | "cancelled" | "error";
    evidence?: EventsConformanceDeliveryEvidence;
    heartbeats: number;
    error?: string;
  }>;
  close(): Promise<void>;
}

export async function preparePushListener(args: {
  manager: MCPClientManager;
  serverId: string;
  descriptor: EventDescriptorWire;
  arguments: Record<string, unknown>;
  maxLifetimeMs: number;
  previousIds?: ReadonlySet<string>;
  signal?: AbortSignal;
}): Promise<PreparedPushListener> {
  const {
    manager,
    serverId,
    descriptor,
    arguments: eventArgs,
    maxLifetimeMs,
    signal,
  } = args;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });

  let requestId: string | number | undefined;
  let delivery: EventsConformanceDeliveryEvidence | undefined;
  let heartbeats = 0;
  let streamError: unknown;
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let resolveDelivery: (() => void) | undefined;

  let activeReceived = false;
  const activeHandler = (notification: {
    params?: Record<string, unknown>;
  }) => {
    const meta = notification.params?._meta as
      Record<string, unknown> | undefined;
    if (
      requestId !== undefined &&
      meta?.[EVENTS_SUBSCRIPTION_ID_META_KEY] === requestId
    ) {
      activeReceived = true;
      resolveReady();
    }
  };

  const eventHandler = (notification: { params?: Record<string, unknown> }) => {
    const params = notification.params;
    const meta = params?._meta as Record<string, unknown> | undefined;
    if (
      requestId === undefined ||
      meta?.[EVENTS_SUBSCRIPTION_ID_META_KEY] !== requestId
    ) {
      return;
    }
    if (!activeReceived) {
      activeReceived = true;
      resolveReady();
    }
    let occurrence: EventOccurrenceWire;
    try {
      const { _meta: _ignored, ...rest } = params ?? {};
      occurrence = assertEventOccurrence(rest);
    } catch {
      return;
    }
    if (
      occurrence.name !== descriptor.name ||
      args.previousIds?.has(occurrence.eventId)
    )
      return;
    if (!delivery) {
      delivery = {
        mode: "push",
        eventName: occurrence.name,
        eventId: occurrence.eventId,
        timestamp: occurrence.timestamp,
        receivedAt: Date.now(),
        ...(occurrence.data &&
        typeof occurrence.data === "object" &&
        !Array.isArray(occurrence.data)
          ? { data: occurrence.data as Record<string, unknown> }
          : {}),
      };
      resolveDelivery?.();
    }
  };

  const heartbeatHandler = (notification: {
    params?: Record<string, unknown>;
  }) => {
    const meta = notification.params?._meta as
      Record<string, unknown> | undefined;
    if (
      requestId !== undefined &&
      meta?.[EVENTS_SUBSCRIPTION_ID_META_KEY] === requestId
    ) {
      if (!activeReceived) {
        activeReceived = true;
        resolveReady();
      }
      heartbeats += 1;
    }
  };

  manager.addNotificationHandler(
    serverId,
    "notifications/events/active",
    activeHandler as never
  );
  manager.addNotificationHandler(
    serverId,
    "notifications/events/event",
    eventHandler as never
  );
  manager.addNotificationHandler(
    serverId,
    "notifications/events/heartbeat",
    heartbeatHandler as never
  );

  const streamPromise = (async () => {
    try {
      await manager.openEventsStream(
        serverId,
        { name: descriptor.name, arguments: eventArgs, cursor: null },
        {
          signal: controller.signal,
          timeout: Math.min(maxLifetimeMs + 30_000, MAX_TIMER_MS),
          onRequestId: (id) => {
            requestId = id;
          },
          onRequestStreamEnd: () => {},
        }
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        streamError = error;
      }
      resolveReady();
      resolveDelivery?.();
    }
  })();

  // Wait until the server confirms stream activation (`notifications/events/active`,
  // or first frame) before allowing a one-shot trigger to fire.
  const activation = new AbortController();
  await Promise.race([
    ready,
    sleepWithSignal(
      2_000,
      AbortSignal.any([activation.signal, controller.signal])
    ),
  ]);
  activation.abort();

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", onParentAbort);
    controller.abort();
    await streamPromise;
    manager.removeNotificationHandler(
      serverId,
      "notifications/events/active",
      activeHandler as never
    );
    manager.removeNotificationHandler(
      serverId,
      "notifications/events/event",
      eventHandler as never
    );
    manager.removeNotificationHandler(
      serverId,
      "notifications/events/heartbeat",
      heartbeatHandler as never
    );
  };

  return {
    descriptor,
    arguments: eventArgs,
    getDelivery: () => delivery,
    getHeartbeatCount: () => heartbeats,
    getStreamError: () => streamError,
    waitForDelivery: async (deadlineMs, waitSignal) => {
      if (delivery) {
        return { status: "delivered", evidence: delivery, heartbeats };
      }
      const err = streamError as unknown;
      if (err !== undefined) {
        return {
          status: "error",
          heartbeats,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      if (waitSignal?.aborted) {
        return { status: "cancelled", heartbeats };
      }
      const remaining = deadlineMs - Date.now();
      if (remaining > 0) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            waitSignal?.removeEventListener("abort", finish);
            resolve();
          };
          const timer = setTimeout(finish, remaining);
          resolveDelivery = finish;
          waitSignal?.addEventListener("abort", finish, { once: true });
        });
        resolveDelivery = undefined;
      }
      if (delivery) {
        return { status: "delivered", evidence: delivery, heartbeats };
      }
      if (waitSignal?.aborted) {
        return { status: "cancelled", heartbeats };
      }
      const afterErr: unknown = streamError;
      if (afterErr !== undefined) {
        return {
          status: "error",
          heartbeats,
          error:
            afterErr instanceof Error ? afterErr.message : String(afterErr),
        };
      }
      return { status: "timeout", heartbeats };
    },
    close,
  };
}

// ── Webhook delivery watcher ─────────────────────────────────────────────────

export interface WebhookDeliveryWatchResult {
  status: "delivered" | "timeout" | "cancelled";
  observation?: ReceiverObservation;
  rejections: ReceiverRejection[];
}

export async function watchWebhookDelivery(args: {
  receiver: EventsConformanceReceiverPort;
  slotId: string;
  eventName?: string;
  baselineSequence?: number;
  baselineObservationCount: number;
  baselineRejectionCount: number;
  previousIds?: ReadonlySet<string>;
  deadlineMs: number;
  signal?: AbortSignal;
}): Promise<WebhookDeliveryWatchResult> {
  const {
    receiver,
    slotId,
    baselineObservationCount,
    baselineRejectionCount,
    deadlineMs,
    signal,
  } = args;

  let after = args.baselineSequence;
  const findFresh = async (): Promise<ReceiverObservation | undefined> => {
    const all = await receiver.getObservations(slotId);
    const fresh =
      after === undefined || all.at(-1)?.seq === undefined
        ? all.slice(baselineObservationCount)
        : all.filter((o) => (o.seq ?? 0) > (after ?? 0));
    after = all.at(-1)?.seq ?? after;
    return fresh.find(
      (o) =>
        o.bodyKind === "event" &&
        (args.eventName === undefined || o.eventName === args.eventName) &&
        (!o.eventId || !args.previousIds?.has(o.eventId))
    );
  };

  const intervalMs = receiver.observationPollIntervalMs ?? 50;
  let observation = await findFresh();
  while (!observation && Date.now() < deadlineMs) {
    if (receiver.waitForObservation && after !== undefined) {
      await receiver.waitForObservation(slotId, after, deadlineMs, signal);
    } else {
      await sleepWithSignal(
        Math.min(intervalMs, Math.max(0, deadlineMs - Date.now())),
        signal
      );
    }
    if (signal?.aborted) {
      const rejections = (await receiver.getRejections(slotId)).slice(
        baselineRejectionCount
      );
      return { status: "cancelled", rejections };
    }
    observation = await findFresh();
  }
  const rejections = (await receiver.getRejections(slotId)).slice(
    baselineRejectionCount
  );
  if (!observation) {
    return {
      status: signal?.aborted ? "cancelled" : "timeout",
      rejections,
    };
  }
  return { status: "delivered", observation, rejections };
}
