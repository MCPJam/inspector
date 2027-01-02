/**
 * Shared-trigger delivery group execution and push heartbeat verification.
 */

import {
  EVENTS_SUBSCRIPTION_ID_META_KEY,
  type EventDescriptorWire,
} from "../mcp-client-manager/events-ext-schemas.js";
import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import type { DeliveryMode } from "../events/profiles.js";
import {
  preparePollListener,
  preparePushListener,
  runBoundedCleanup,
  sleepWithSignal,
  watchPollDelivery,
  watchWebhookDelivery,
  type PreparedPollListener,
  type PreparedPushListener,
} from "./delivery-watchers.js";
import type { EventsConformanceReceiverPort } from "./receiver.js";
import {
  executeConformanceTrigger,
  planTriggerGroups,
  type ResolvedConformanceTrigger,
  type TriggerGroupInput,
} from "./triggers.js";
import type {
  EventsCheckId,
  EventsCheckResult,
  EventsConformanceDeliveryEvidence,
  EventsConformanceProgressEvent,
  EventsConformanceTriggerJournalEntry,
} from "./types.js";
import {
  keepWebhookActive,
  gradeWebhookDelivery,
  type MainWebhookState,
  type WebhookProbeContext,
} from "./webhook-checks.js";

export interface DeliveryGroupTarget {
  mode: DeliveryMode;
  descriptor: EventDescriptorWire;
  arguments: Record<string, unknown>;
  trigger?: ResolvedConformanceTrigger;
}

export interface RunDeliveryGroupsParams {
  manager: MCPClientManager;
  serverId: string;
  receiver?: EventsConformanceReceiverPort;
  mainWebhookState?: MainWebhookState;
  pollTarget?: DeliveryGroupTarget;
  pushTarget?: DeliveryGroupTarget;
  webhookCtx: WebhookProbeContext;
  selected: ReadonlySet<EventsCheckId>;
  webhookDeliveryChecks: readonly EventsCheckId[];
  remainingMs: () => number;
  cleanupTimeoutMs: number;
  signal?: AbortSignal;
  beforeTrigger?: () => Promise<void>;
  triggerFetch?: typeof fetch;
  onProgress?: (event: EventsConformanceProgressEvent) => void;
  triggerJournal: EventsConformanceTriggerJournalEntry[];
  onTriggerUpdate?: (journal: EventsConformanceTriggerJournalEntry[]) => void;
  deliveries: Partial<Record<DeliveryMode, EventsConformanceDeliveryEvidence>>;
  deliveredIds: Map<string, Set<string>>;
  cleanupErrors: string[];
  gradePollNullCursor: (listener: PreparedPollListener) => void;
  record: WebhookProbeContext["record"];
  skipAll: WebhookProbeContext["skipAll"];
}

export async function runDeliveryGroups(
  params: RunDeliveryGroupsParams
): Promise<{ pollNullCursorGraded: boolean }> {
  const {
    manager,
    serverId,
    receiver,
    mainWebhookState,
    pollTarget,
    pushTarget,
    webhookCtx,
    selected,
    webhookDeliveryChecks,
    remainingMs,
    cleanupTimeoutMs,
    signal,
    triggerFetch,
    onProgress,
    triggerJournal,
    deliveries,
    cleanupErrors,
    gradePollNullCursor,
    record,
    skipAll,
  } = params;

  const hasAnySelected = (ids: readonly EventsCheckId[]) =>
    ids.some((id) => selected.has(id));
  const skipGroupDeliveryChecks = (
    modes: readonly DeliveryMode[],
    message: string,
    details: Record<string, unknown>
  ) => {
    if (modes.includes("webhook")) {
      skipAll(webhookDeliveryChecks, message, "could-not-run", {
        mode: "webhook",
        ...details,
      });
    }
    if (modes.includes("poll")) {
      record("events-poll-delivery", "skipped", message, {
        skipReason: "could-not-run",
        details: { mode: "poll", ...details },
      });
    }
    if (modes.includes("push")) {
      record("events-push-delivery", "skipped", message, {
        skipReason: "could-not-run",
        details: { mode: "push", ...details },
      });
    }
  };

  const deliveryInputs: TriggerGroupInput[] = [];
  let pollNullCursorGraded = false;

  if (mainWebhookState && hasAnySelected(webhookDeliveryChecks)) {
    if (!mainWebhookState.target.trigger) {
      skipAll(
        webhookDeliveryChecks,
        "provide triggerEvent or target.trigger to verify webhook delivery",
        "could-not-run",
        { mode: "webhook", eventName: mainWebhookState.target.descriptor.name }
      );
    } else {
      deliveryInputs.push({
        mode: "webhook",
        eventName: mainWebhookState.target.descriptor.name,
        arguments: mainWebhookState.target.arguments,
        trigger: mainWebhookState.target.trigger,
      });
    }
  }

  if (pollTarget && selected.has("events-poll-delivery")) {
    if (!pollTarget.trigger) {
      record(
        "events-poll-delivery",
        "skipped",
        "provide a trigger (wait, tool, or URL) to verify polling delivery",
        {
          skipReason: "could-not-run",
          details: { mode: "poll", eventName: pollTarget.descriptor.name },
        }
      );
    } else {
      deliveryInputs.push({
        mode: "poll",
        eventName: pollTarget.descriptor.name,
        arguments: pollTarget.arguments,
        trigger: pollTarget.trigger,
      });
    }
  }

  if (pushTarget && selected.has("events-push-delivery")) {
    if (!pushTarget.trigger) {
      record(
        "events-push-delivery",
        "skipped",
        "provide a trigger (wait, tool, or URL) to verify push delivery",
        {
          skipReason: "could-not-run",
          details: { mode: "push", eventName: pushTarget.descriptor.name },
        }
      );
    } else {
      deliveryInputs.push({
        mode: "push",
        eventName: pushTarget.descriptor.name,
        arguments: pushTarget.arguments,
        trigger: pushTarget.trigger,
      });
    }
  }

  const groups = planTriggerGroups(deliveryInputs);
  groups.sort(
    (a, b) =>
      Number(a.trigger.kind === "wait") - Number(b.trigger.kind === "wait")
  );
  for (const group of groups) {
    const previousIds =
      params.deliveredIds.get(group.eventName) ?? new Set<string>();
    const entry: EventsConformanceTriggerJournalEntry = {
      groupId: group.groupId,
      modes: [...group.modes],
      eventName: group.eventName,
      triggerKind: group.trigger.kind,
      label: group.label,
      status: "pending",
    };
    const publish = () =>
      params.onTriggerUpdate?.(triggerJournal.map((item) => ({ ...item })));
    triggerJournal.push(entry);
    publish();

    if (signal?.aborted) {
      entry.status = "cancelled";
      skipGroupDeliveryChecks(group.modes, "run cancelled before trigger", {
        triggerStatus: "cancelled",
      });
      continue;
    }

    let pollListener: PreparedPollListener | undefined;
    let pushListener: PreparedPushListener | undefined;
    let baselineSequence: number | undefined;
    let webhookBaselineObs = 0;
    let webhookBaselineRej = 0;
    const readyModes: DeliveryMode[] = [];

    if (group.modes.includes("webhook") && mainWebhookState && receiver) {
      const baseline = await receiver.getObservations(mainWebhookState.slotId);
      webhookBaselineObs = baseline.length;
      baselineSequence =
        baseline.at(-1)?.seq ??
        (receiver.waitForObservation && !baseline.length ? 0 : undefined);
      webhookBaselineRej = (
        await receiver.getRejections(mainWebhookState.slotId)
      ).length;
      readyModes.push("webhook");
    }

    if (group.modes.includes("poll") && pollTarget) {
      try {
        pollListener = await preparePollListener(
          manager,
          serverId,
          pollTarget.descriptor,
          pollTarget.arguments
        );
        gradePollNullCursor(pollListener);
        pollNullCursorGraded = true;
        readyModes.push("poll");
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        record("events-poll-null-cursor", "violation", msg, {
          details: { mode: "poll", eventName: pollTarget.descriptor.name },
        });
        pollNullCursorGraded = true;
        record(
          "events-poll-delivery",
          "skipped",
          `initial poll failed: ${msg}`,
          {
            skipReason: "could-not-run",
            details: { mode: "poll", eventName: pollTarget.descriptor.name },
          }
        );
      }
    }

    if (group.modes.includes("push") && pushTarget) {
      pushListener = await preparePushListener({
        manager,
        serverId,
        previousIds,
        descriptor: pushTarget.descriptor,
        arguments: pushTarget.arguments,
        maxLifetimeMs: remainingMs(),
        signal,
      });
      const streamErr = pushListener.getStreamError();
      if (streamErr !== undefined) {
        const msg =
          streamErr instanceof Error ? streamErr.message : String(streamErr);
        await pushListener.close();
        pushListener = undefined;
        record(
          "events-push-delivery",
          "violation",
          `push stream failed: ${msg}`,
          {
            details: { mode: "push", eventName: pushTarget.descriptor.name },
          }
        );
      } else {
        readyModes.push("push");
      }
    }

    const stopRefresh =
      readyModes.includes("webhook") && mainWebhookState
        ? keepWebhookActive(webhookCtx, mainWebhookState)
        : undefined;
    try {
      if (readyModes.length === 0) {
        entry.status = "cancelled";
        continue;
      }

      onProgress?.({
        phase: "modes_ready",
        groupId: group.groupId,
        modes: readyModes,
        eventName: group.eventName,
        triggerKind: group.trigger.kind,
        label: group.label,
      });

      if (signal?.aborted) {
        entry.status = "cancelled";
        skipGroupDeliveryChecks(readyModes, "run cancelled before trigger", {
          triggerStatus: "cancelled",
        });
        continue;
      }

      if (group.trigger.kind !== "wait") {
        onProgress?.({
          phase: "trigger_started",
          groupId: group.groupId,
          modes: readyModes,
          eventName: group.eventName,
          triggerKind: group.trigger.kind,
          label: group.label,
        });
      }

      await executeConformanceTrigger({
        remainingMs,
        onStarted: publish,
        group,
        entry,
        manager,
        serverId,
        beforeTrigger: params.beforeTrigger,
        triggerFetch,
        signal,
      });

      publish();
      if (entry.status === "completed" || entry.status === "uncertain") {
        onProgress?.({
          phase: "trigger_finished",
          groupId: group.groupId,
          status: entry.status,
          ...(entry.note ? { note: entry.note } : {}),
        });
      }

      if (signal?.aborted) {
        skipGroupDeliveryChecks(readyModes, "run cancelled", {
          triggerStatus: entry.status,
          ...(entry.note ? { triggerNote: entry.note } : {}),
        });
        continue;
      }

      const deadlineMs = Date.now() + remainingMs();
      const triggerDetails: Record<string, unknown> = {
        triggerStatus: entry.status,
        ...(entry.status === "uncertain" ? { triggerUncertain: true } : {}),
        ...(entry.note ? { triggerNote: entry.note } : {}),
      };

      await Promise.all([
        (async () => {
          if (!readyModes.includes("webhook") || !mainWebhookState || !receiver)
            return;
          const watched = await watchWebhookDelivery({
            receiver,
            previousIds,
            slotId: mainWebhookState.slotId,
            eventName: mainWebhookState.target.descriptor.name,
            ...(baselineSequence !== undefined ? { baselineSequence } : {}),
            baselineObservationCount: webhookBaselineObs,
            baselineRejectionCount: webhookBaselineRej,
            deadlineMs,
            signal,
          });
          const refreshed = await stopRefresh?.();
          if (refreshed === false && watched.status === "timeout") {
            triggerDetails.refreshFailed = true;
          }
          const evidence = gradeWebhookDelivery(
            webhookCtx,
            mainWebhookState,
            watched,
            triggerDetails
          );
          if (evidence) deliveries.webhook = evidence;
        })(),
        (async () => {
          if (!readyModes.includes("poll") || !pollListener) return;
          const watched = await watchPollDelivery({
            manager,
            serverId,
            previousIds,
            listener: pollListener,
            deadlineMs,
            signal,
          });
          if (watched.status === "delivered" && watched.evidence) {
            deliveries.poll = watched.evidence;
            onProgress?.({
              phase: "delivery_observed",
              mode: "poll",
              evidence: watched.evidence,
            });
            record(
              "events-poll-delivery",
              "passed",
              `received ${watched.evidence.eventName} (${watched.evidence.eventId ?? "event"}) after ${watched.pollsMade} poll(s)`,
              {
                details: {
                  mode: "poll",
                  eventName: watched.evidence.eventName,
                  eventId: watched.evidence.eventId,
                  pollsMade: watched.pollsMade,
                  ...triggerDetails,
                },
              }
            );
          } else if (watched.status === "error") {
            record(
              "events-poll-delivery",
              "violation",
              `poll failed: ${watched.error}`,
              {
                details: {
                  mode: "poll",
                  eventName: pollListener.descriptor.name,
                  ...triggerDetails,
                },
              }
            );
          } else {
            const reason =
              watched.status === "cancelled"
                ? "run cancelled before poll delivery arrived"
                : entry.status === "uncertain"
                  ? `no event arrived via polling in time (trigger outcome uncertain: ${entry.note ?? "unknown"})`
                  : "no fresh event arrived via polling in time";
            record("events-poll-delivery", "skipped", reason, {
              skipReason: "could-not-run",
              details: {
                mode: "poll",
                eventName: pollListener.descriptor.name,
                pollsMade: watched.pollsMade,
                ...triggerDetails,
              },
            });
          }
        })(),
        (async () => {
          if (!readyModes.includes("push") || !pushListener) return;
          const watched = await pushListener.waitForDelivery(
            deadlineMs,
            signal
          );
          if (watched.status === "delivered" && watched.evidence) {
            deliveries.push = watched.evidence;
            onProgress?.({
              phase: "delivery_observed",
              mode: "push",
              evidence: watched.evidence,
            });
            record(
              "events-push-delivery",
              "passed",
              `received ${watched.evidence.eventName} (${watched.evidence.eventId ?? "event"}) on push stream`,
              {
                details: {
                  mode: "push",
                  eventName: watched.evidence.eventName,
                  eventId: watched.evidence.eventId,
                  ...triggerDetails,
                },
              }
            );
          } else if (watched.status === "error") {
            record(
              "events-push-delivery",
              "violation",
              `push stream failed: ${watched.error}`,
              {
                details: {
                  mode: "push",
                  eventName: pushListener.descriptor.name,
                  ...triggerDetails,
                },
              }
            );
          } else {
            const hbNote =
              watched.heartbeats > 0
                ? ` (${watched.heartbeats} heartbeat(s) observed, which do not satisfy delivery)`
                : "";
            const reason =
              watched.status === "cancelled"
                ? "run cancelled before push delivery arrived"
                : entry.status === "uncertain"
                  ? `no event arrived on push stream in time${hbNote} (trigger outcome uncertain: ${entry.note ?? "unknown"})`
                  : `no fresh event arrived on push stream in time${hbNote}`;
            record("events-push-delivery", "skipped", reason, {
              skipReason: "could-not-run",
              details: {
                mode: "push",
                eventName: pushListener.descriptor.name,
                heartbeats: watched.heartbeats,
                ...triggerDetails,
              },
            });
          }
        })(),
      ]);
      // The modes of a shared trigger can all report the same occurrence.
      // Exclude it only once the whole group finishes.
      for (const mode of readyModes) {
        const id = deliveries[mode]?.eventId;
        if (id) previousIds.add(id);
      }
      params.deliveredIds.set(group.eventName, previousIds);
    } finally {
      await stopRefresh?.();
      if (pushListener) {
        const listenerToClose = pushListener;
        const errs = await runBoundedCleanup(
          [{ label: "close push stream", run: () => listenerToClose.close() }],
          cleanupTimeoutMs
        );
        cleanupErrors.push(...errs);
      }
    }
  }

  return { pollNullCursorGraded };
}

export async function runPushHeartbeatCheck(params: {
  manager: MCPClientManager;
  serverId: string;
  descriptor: EventDescriptorWire;
  args: Record<string, unknown>;
  waitMs: number;
  title: string;
  signal?: AbortSignal;
  record: WebhookProbeContext["record"];
  setResult: (result: EventsCheckResult) => void;
}): Promise<void> {
  const {
    manager,
    serverId,
    descriptor,
    args,
    waitMs,
    title,
    signal,
    record,
    setResult,
  } = params;
  const startedAt = Date.now();
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  let requestId: string | number | undefined;
  const heartbeats: number[] = [];
  const handler = (notification: { params?: Record<string, unknown> }) => {
    const meta = notification.params?._meta as
      Record<string, unknown> | undefined;
    if (
      requestId !== undefined &&
      meta?.[EVENTS_SUBSCRIPTION_ID_META_KEY] === requestId
    ) {
      heartbeats.push(Date.now());
    }
  };
  manager.addNotificationHandler(
    serverId,
    "notifications/events/heartbeat",
    handler as never
  );
  let streamError: unknown;
  const stream = (async () => {
    try {
      await manager.openEventsStream(
        serverId,
        { name: descriptor.name, arguments: args, cursor: null },
        {
          signal: controller.signal,
          timeout: waitMs + 30_000,
          onRequestId: (id) => {
            requestId = id;
          },
          onRequestStreamEnd: () => {},
        }
      );
    } catch (error) {
      if (!controller.signal.aborted) streamError = error;
    }
  })();
  const deadline = Date.now() + waitMs;
  while (heartbeats.length < 2 && Date.now() < deadline && !signal?.aborted) {
    await sleepWithSignal(100, signal);
  }
  controller.abort();
  await stream;
  signal?.removeEventListener("abort", onParentAbort);
  manager.removeNotificationHandler(
    serverId,
    "notifications/events/heartbeat",
    handler as never
  );
  if (signal?.aborted) {
    record("events-push-heartbeat", "skipped", "run cancelled", {
      skipReason: "could-not-run",
      startedAt,
    });
    return;
  }
  if (heartbeats.length === 0) {
    const cause =
      streamError === undefined
        ? ""
        : `; the stream failed: ${streamError instanceof Error ? streamError.message : String(streamError)}`;
    record(
      "events-push-heartbeat",
      "violation",
      `no heartbeat within ${waitMs} ms${cause}`,
      {
        startedAt,
      }
    );
    return;
  }
  const firstGap = heartbeats[0]! - startedAt;
  const cadenceOk =
    firstGap <= 31_000 &&
    (heartbeats.length < 2 || heartbeats[1]! - heartbeats[0]! <= 31_000);
  setResult({
    id: "events-push-heartbeat",
    title,
    strength: "MUST",
    status: cadenceOk ? "passed" : "warned",
    message: cadenceOk
      ? `heartbeats observed (${heartbeats.length})`
      : "heartbeats observed, but slower than the 30 s SHOULD",
    durationMs: Date.now() - startedAt,
  });
}
