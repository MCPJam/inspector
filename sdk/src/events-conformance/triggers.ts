/**
 * Trigger grouping, action preview, and trigger-safety execution for Events
 * conformance.
 *
 * Modes that target the same event name, subscription arguments, and trigger
 * configuration share one trigger group and fire at most once per run.
 * Following the Events tool journal pattern, every trigger attempt is recorded
 * before sending; if the response is lost or an error is thrown, the attempt is
 * marked `"uncertain"` and NEVER repeated automatically. Credentials (URL
 * paths/queries, custom headers) are never placed into previews, journals, or
 * error messages.
 */

import { canonicalJson } from "../contract/canonical.js";
import type { DeliveryMode } from "../events/profiles.js";
import type { MCPClientManager } from "../mcp-client-manager/MCPClientManager.js";
import { sleepWithSignal } from "./delivery-watchers.js";
import type {
  EventsConformanceActionPreview,
  EventsConformanceTargets,
  EventsConformanceTrigger,
  EventsConformanceTriggerJournalEntry,
} from "./types.js";

import { withEventsSignal } from "./deadline.js";

const DEFAULT_TRIGGER_URL_TIMEOUT_MS = 10_000;

export type ResolvedConformanceTrigger =
  | EventsConformanceTrigger
  | {
      kind: "callback";
      fn: (
        eventName: string,
        args: Record<string, unknown>,
        signal?: AbortSignal
      ) => Promise<void>;
    };

export interface TriggerGroupInput {
  mode: DeliveryMode;
  eventName: string;
  arguments: Record<string, unknown>;
  trigger?: ResolvedConformanceTrigger;
  /** Optional grouping key override so unresolved auto-selected modes never collapse into one group. */
  groupingEventKey?: string;
}

export interface PlannedTriggerGroup {
  groupId: string;
  canonicalKey: string;
  modes: DeliveryMode[];
  eventName: string;
  arguments: Record<string, unknown>;
  trigger: ResolvedConformanceTrigger;
  label: string;
}

/** Origin only: paths and query strings may carry webhook/deploy tokens. */
export function describeTriggerUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return "(invalid URL)";
  }
}

export interface EventsCatalogEntryLike {
  name: string;
  delivery?: readonly string[];
  inputSchema?: { required?: unknown };
}

function missingRequiredArgs(
  descriptor: EventsCatalogEntryLike,
  args: Record<string, unknown> | undefined
): string[] {
  const required = descriptor.inputSchema?.required;
  if (!Array.isArray(required)) return [];
  return required.filter(
    (key): key is string =>
      typeof key === "string" && (args === undefined || !(key in args))
  );
}

/**
 * Shared auto-selection rule used by both preview and execution so they always
 * pick the exact same event descriptor for a mode when no event name is set.
 */
export function resolveAutoEventForMode<T extends EventsCatalogEntryLike>(
  descriptors: readonly T[],
  mode: DeliveryMode,
  explicitArgs?: Record<string, unknown>,
  eventArguments?: Record<string, Record<string, unknown>>
): T | undefined {
  const offersMode = (d: T) =>
    Array.isArray(d.delivery) && d.delivery.includes(mode);
  return (
    descriptors.find(
      (d) =>
        offersMode(d) &&
        missingRequiredArgs(d, explicitArgs ?? eventArguments?.[d.name])
          .length === 0
    ) ?? descriptors.find(offersMode)
  );
}

export function describeTriggerLabel(
  trigger: ResolvedConformanceTrigger | undefined
): string {
  if (!trigger) return "No trigger";
  switch (trigger.kind) {
    case "wait":
      return "Wait for real event";
    case "tool": {
      const delay =
        trigger.delayMs && trigger.delayMs > 0
          ? ` (after ${trigger.delayMs}ms)`
          : "";
      return `Tool ${trigger.toolName}${delay}`;
    }
    case "url": {
      const delay =
        trigger.delayMs && trigger.delayMs > 0
          ? ` (after ${trigger.delayMs}ms)`
          : "";
      return `POST ${describeTriggerUrl(trigger.url)}${delay}`;
    }
    case "callback":
      return "Custom trigger callback";
  }
}

export function checkedDelay(trigger: ResolvedConformanceTrigger): number {
  if (trigger.kind !== "tool" && trigger.kind !== "url") return 0;
  const delay = trigger.delayMs ?? 0;
  if (!Number.isSafeInteger(delay) || delay < 0 || delay > 300_000) {
    throw new RangeError(
      "Trigger delayMs must be an integer from 0 to 300000."
    );
  }
  return delay;
}

function canonicalTriggerValue(
  trigger: ResolvedConformanceTrigger
): Record<string, unknown> {
  checkedDelay(trigger);
  switch (trigger.kind) {
    case "wait":
      return { kind: "wait" };
    case "tool":
      return {
        kind: "tool",
        toolName: trigger.toolName,
        arguments: trigger.arguments ?? {},
        delayMs: trigger.delayMs ?? 0,
      };
    case "url": {
      const normalizedHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(trigger.headers ?? {})) {
        normalizedHeaders[key.toLowerCase()] = value;
      }
      return {
        kind: "url",
        url: trigger.url,
        headers: normalizedHeaders,
        body: trigger.body ?? null,
        delayMs: trigger.delayMs ?? 0,
      };
    }
    case "callback":
      // Callbacks are compared by identity within one run; since `EventsConformanceConfig`
      // carries a single `triggerEvent` callback, all modes using it share the same key.
      return { kind: "callback" };
  }
}

export function triggerGroupKey(
  eventName: string,
  args: Record<string, unknown>,
  trigger: ResolvedConformanceTrigger
): string {
  return canonicalJson({
    eventName,
    arguments: args,
    trigger: canonicalTriggerValue(trigger),
  });
}

/** Group modes that have a trigger by canonical `(eventName, arguments, trigger)`. */
export function planTriggerGroups(
  inputs: readonly TriggerGroupInput[]
): PlannedTriggerGroup[] {
  const byKey = new Map<string, PlannedTriggerGroup>();
  let index = 0;
  for (const input of inputs) {
    if (!input.trigger) continue;
    const resolvedKey = triggerGroupKey(
      input.eventName,
      input.arguments,
      input.trigger
    );
    const key =
      input.groupingEventKey === undefined
        ? resolvedKey
        : canonicalJson({ unresolved: input.groupingEventKey, resolvedKey });
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.modes.includes(input.mode)) existing.modes.push(input.mode);
      continue;
    }
    index += 1;
    byKey.set(key, {
      groupId: `trigger_${index}`,
      canonicalKey: key,
      modes: [input.mode],
      eventName: input.eventName,
      arguments: input.arguments,
      trigger: input.trigger,
      label: describeTriggerLabel(input.trigger),
    });
  }
  return [...byKey.values()];
}

/**
 * Pure preview of outgoing actions for UI and CLI before a run starts:
 * resolves auto-selected events first using the same rule as execution, and
 * never merges unresolved auto-selected modes into one action.
 */
export function previewEventsConformanceActions(
  targets: EventsConformanceTargets,
  fallbackCallback = false,
  catalog?: readonly EventsCatalogEntryLike[],
  eventArguments?: Record<string, Record<string, unknown>>
): { actions: EventsConformanceActionPreview[]; outgoingCallCount: number } {
  const inputs: TriggerGroupInput[] = [];
  const modes: DeliveryMode[] = ["webhook", "poll", "push"];
  const untriggered: EventsConformanceActionPreview[] = [];
  for (const mode of modes) {
    const target = targets[mode];
    if (!target) continue;
    const trimmedName = target.eventName.trim();
    const resolvedEventName =
      trimmedName ||
      (catalog
        ? (resolveAutoEventForMode(
            catalog,
            mode,
            target.arguments,
            eventArguments
          )?.name ?? "")
        : "");
    const resolvedArguments =
      target.arguments ??
      (resolvedEventName ? eventArguments?.[resolvedEventName] : undefined) ??
      {};
    const trigger: ResolvedConformanceTrigger | undefined =
      target.trigger ??
      (fallbackCallback
        ? { kind: "callback", fn: async () => undefined }
        : undefined);
    if (!trigger) {
      untriggered.push({
        groupId: `none_${mode}`,
        modes: [mode],
        eventName: resolvedEventName,
        triggerKind: "none",
        label: "No trigger configured",
        sendsRequest: false,
      });
      continue;
    }
    inputs.push({
      mode,
      eventName: resolvedEventName,
      arguments: resolvedArguments,
      trigger,
      ...(resolvedEventName ? {} : { groupingEventKey: `__auto__:${mode}` }),
    });
  }
  const planned = planTriggerGroups(inputs);
  const actions: EventsConformanceActionPreview[] = [
    ...planned.map((group) => ({
      groupId: group.groupId,
      modes: group.modes,
      eventName: group.eventName,
      triggerKind: group.trigger.kind,
      label: group.label,
      sendsRequest: group.trigger.kind !== "wait",
    })),
    ...untriggered,
  ];
  const outgoingCallCount = actions.filter((a) => a.sendsRequest).length;
  return { actions, outgoingCallCount };
}

function describeFetchError(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === "AbortError") {
    return "cancelled";
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return `timed out after ${timeoutMs}ms`;
  }
  const name = error instanceof Error ? error.name : "Error";
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    cause &&
    typeof cause === "object" &&
    "code" in cause &&
    typeof cause.code === "string"
      ? cause.code
      : undefined;
  return code ? `${name} (${code})` : name;
}

/**
 * Execute one trigger group at most once, updating its journal entry before
 * and after sending. Never retries on error or lost response.
 */
export async function executeConformanceTrigger(args: {
  group: PlannedTriggerGroup;
  entry: EventsConformanceTriggerJournalEntry;
  onStarted?: () => void;
  manager: MCPClientManager;
  serverId: string;
  beforeTrigger?: () => Promise<void>;
  triggerFetch?: typeof fetch;
  signal?: AbortSignal;
  remainingMs?: () => number;
}): Promise<void> {
  const { group, entry, manager, serverId, signal } = args;
  if (group.trigger.kind === "wait") {
    entry.status = "skipped_wait";
    return;
  }
  if (signal?.aborted) {
    entry.status = "cancelled";
    return;
  }
  const delayMs = checkedDelay(group.trigger);
  if (delayMs > 0) {
    await sleepWithSignal(delayMs, signal);
    if (signal?.aborted) {
      entry.status = "cancelled";
      return;
    }
  }
  args.remainingMs?.();
  if (!signal?.aborted && args.beforeTrigger) {
    try {
      await withEventsSignal(signal, args.beforeTrigger);
    } catch (error) {
      if (!signal?.aborted) throw error;
      entry.status = "cancelled";
      return;
    }
  }
  const remaining = args.remainingMs?.();
  if (signal?.aborted) {
    entry.status = "cancelled";
    return;
  }
  entry.startedAt = Date.now();
  entry.status = "started";
  args.onStarted?.();

  try {
    if (group.trigger.kind === "callback") {
      const { fn } = group.trigger;
      await withEventsSignal(signal, () =>
        fn(group.eventName, group.arguments, signal)
      );
      args.remainingMs?.();
      signal?.throwIfAborted();
      entry.status = "completed";
      entry.finishedAt = Date.now();
      return;
    }
    if (group.trigger.kind === "tool") {
      const tool = group.trigger;
      const result = await withEventsSignal(signal, () =>
        manager.executeTool(serverId, tool.toolName, tool.arguments ?? {}, {
          request: { signal, timeout: remaining },
          respectCancellationPolicy: true,
        })
      );
      args.remainingMs?.();
      signal?.throwIfAborted();
      entry.finishedAt = Date.now();
      if (result?.isError === true) {
        entry.status = "uncertain";
        entry.note = `tool "${group.trigger.toolName}" returned isError: true`;
        return;
      }
      entry.status = "completed";
      return;
    }
    // kind === "url"
    const parsedUrl = new URL(group.trigger.url);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      entry.status = "uncertain";
      entry.finishedAt = Date.now();
      entry.note = `unsupported trigger URL protocol (${parsedUrl.protocol})`;
      return;
    }
    if (parsedUrl.username || parsedUrl.password) {
      entry.status = "uncertain";
      entry.finishedAt = Date.now();
      entry.note = "trigger URL must not contain credentials";
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(group.trigger.headers ?? {})) {
      headers.set(name, value);
    }
    const body =
      group.trigger.body !== undefined
        ? JSON.stringify(group.trigger.body)
        : undefined;
    if (body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    const timeoutMs = group.trigger.timeoutMs ?? DEFAULT_TRIGGER_URL_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;
    const doFetch = args.triggerFetch ?? fetch;
    const response = await withEventsSignal(requestSignal, () =>
      doFetch(parsedUrl.toString(), {
        method: "POST",
        headers,
        ...(body !== undefined ? { body } : {}),
        redirect: "manual",
        signal: requestSignal,
      })
    );
    args.remainingMs?.();
    signal?.throwIfAborted();
    entry.finishedAt = Date.now();
    void response.body?.cancel().then(
      () => undefined,
      () => undefined
    );
    if (response.status >= 300 && response.status < 400) {
      entry.status = "uncertain";
      entry.note = `POST ${parsedUrl.origin} returned HTTP ${response.status} (redirects are not followed)`;
    } else if (!response.ok) {
      entry.status = "uncertain";
      entry.note = `POST ${parsedUrl.origin} returned HTTP ${response.status}`;
    } else {
      entry.status = "completed";
    }
  } catch (error) {
    entry.finishedAt = Date.now();
    if (signal?.aborted) {
      entry.status = "cancelled";
      entry.note = "cancelled while trigger was in flight; outcome unknown";
      return;
    }
    entry.status = "uncertain";
    entry.note =
      group.trigger.kind === "url"
        ? `POST ${describeTriggerUrl(group.trigger.url)} outcome unknown: ${describeFetchError(
            error,
            group.trigger.timeoutMs ?? DEFAULT_TRIGGER_URL_TIMEOUT_MS
          )}`
        : `trigger outcome unknown: ${error instanceof Error ? error.message : String(error)}`;
  }
}
