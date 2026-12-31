/**
 * Persisted Events conformance inputs (non-secret fields only).
 * Hosted POST details use the credential store. Headers are run-only.
 */

import { EVENTS_CHECK_CATALOG, EVENTS_RULE_CHECK_CATALOG } from "@mcpjam/sdk/browser";

// The SDK expects a URL. A reserved .invalid host keeps credentials out of
// action previews and reports. Only the hosted POST transport resolves it.
export const savedPostOrigin = "https://saved-post.invalid";
export function savedPostUrl(checkId: string, version: string) {
  return `${savedPostOrigin}/${checkId}/${version}`;
}

// These two probes supply their own deliberately invalid destinations.
export function needsEventsReceiver(checkIds: readonly string[]): boolean {
  const wanted = (check: { id: string; usesReceiver: boolean }) =>
    check.usesReceiver && checkIds.includes(check.id);
  return EVENTS_RULE_CHECK_CATALOG.some(wanted) || EVENTS_CHECK_CATALOG.some(({ id, mode }) =>
    mode === "webhook" &&
    id !== "events-subscribe-rejects-http-callback" &&
    id !== "events-private-callback-rejected" &&
    checkIds.includes(id),
  );
}

export type EventsConformanceProfileInput = "draft" | "beta" | "chatgpt";

export interface EventsConformanceTriggerInput {
  kind: "wait" | "tool" | "url";
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  delayMs?: number;
}

export interface EventsConformanceModeInput {
  enabled: boolean;
  eventName?: string;
  arguments?: Record<string, unknown>;
  trigger?: EventsConformanceTriggerInput;
  waitForEventMs?: number;
  /** How many missed events the server replays at most (`events-5`). */
  replayLimit?: number;
}

export interface EventsConformanceInput {
  checkInputs?: Record<string, EventsConformanceModeInput>;
  profile?: EventsConformanceProfileInput;
  modes?: {
    webhook?: EventsConformanceModeInput;
    poll?: EventsConformanceModeInput;
    push?: EventsConformanceModeInput;
  };
  trigger?: EventsConformanceTriggerInput;
  /** Read only for older runs. Receiver preferences belong to this device. */
  publicOrigin?: string;
  listenPort?: number;
  waitForEventMs?: number;
}

export interface StoredEventsConformanceTriggerInput {
  kind: "wait" | "tool" | "url";
  toolName?: string;
  toolArguments?: string;
  url?: string;
  urlBody?: string;
  delayMs?: number;
}

export interface StoredEventsConformanceModeInput {
  enabled: boolean;
  eventName?: string;
  arguments?: string;
  trigger?: StoredEventsConformanceTriggerInput;
  waitForEventMs?: number;
  replayLimit?: number;
}

export interface StoredEventsConformanceInput {
  checkInputs?: Record<string, StoredEventsConformanceModeInput>;
  profile?: EventsConformanceProfileInput;
  modes?: {
    webhook?: StoredEventsConformanceModeInput;
    poll?: StoredEventsConformanceModeInput;
    push?: StoredEventsConformanceModeInput;
  };
  trigger?: StoredEventsConformanceTriggerInput;
  /** Read only for older runs. Receiver preferences belong to this device. */
  publicOrigin?: string;
  listenPort?: number;
  waitForEventMs?: number;
}

function validDelayMs(value: number | undefined): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 300_000
    ? value
    : undefined;
}

function validWaitMs(value: number | undefined): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 100 &&
    value <= 300_000
    ? value
    : undefined;
}

function encodeTrigger(
  trigger: EventsConformanceTriggerInput | undefined,
): StoredEventsConformanceTriggerInput | undefined {
  if (!trigger) return undefined;
  const toolName = trigger.toolName?.trim();
  const delayMs = validDelayMs(trigger.delayMs);
  return {
    kind: trigger.kind,
    ...(toolName ? { toolName } : {}),
    ...(trigger.toolArguments !== undefined
      ? { toolArguments: JSON.stringify(trigger.toolArguments) }
      : {}),
    ...(delayMs !== undefined && delayMs > 0 ? { delayMs } : {}),
  };
}

function decodeTrigger(
  trigger: StoredEventsConformanceTriggerInput | undefined,
  parseObject: (text: string) => Record<string, unknown>,
): EventsConformanceTriggerInput | undefined {
  if (!trigger) return undefined;
  return {
    kind: trigger.kind,
    ...(trigger.toolName ? { toolName: trigger.toolName } : {}),
    ...(trigger.toolArguments !== undefined
      ? { toolArguments: parseObject(trigger.toolArguments) }
      : {}),
    ...(trigger.delayMs !== undefined ? { delayMs: trigger.delayMs } : {}),
  };
}

function encodeMode(
  mode: EventsConformanceModeInput | undefined,
): StoredEventsConformanceModeInput | undefined {
  if (!mode) return undefined;
  const eventName = mode.eventName?.trim();
  const trigger = encodeTrigger(mode.trigger);
  const waitForEventMs = validWaitMs(mode.waitForEventMs);
  return {
    enabled: mode.enabled,
    ...(eventName ? { eventName } : {}),
    ...(mode.arguments !== undefined
      ? { arguments: JSON.stringify(mode.arguments) }
      : {}),
    ...(trigger ? { trigger } : {}),
    ...(waitForEventMs !== undefined ? { waitForEventMs } : {}),
    ...(mode.replayLimit !== undefined ? { replayLimit: mode.replayLimit } : {}),
  };
}

function decodeMode(
  mode: StoredEventsConformanceModeInput | undefined,
  parseObject: (text: string) => Record<string, unknown>,
): EventsConformanceModeInput | undefined {
  if (!mode) return undefined;
  const trigger = decodeTrigger(mode.trigger, parseObject);
  return {
    enabled: mode.enabled,
    ...(mode.eventName ? { eventName: mode.eventName } : {}),
    ...(mode.arguments !== undefined
      ? { arguments: parseObject(mode.arguments) }
      : {}),
    ...(trigger ? { trigger } : {}),
    ...(mode.waitForEventMs !== undefined
      ? { waitForEventMs: mode.waitForEventMs }
      : {}),
    ...(mode.replayLimit !== undefined ? { replayLimit: mode.replayLimit } : {}),
  };
}

export function encodeStoredEventsInput(
  input: EventsConformanceInput,
): StoredEventsConformanceInput {
  const stored: StoredEventsConformanceInput = {};
  if (input.checkInputs) {
    stored.checkInputs = Object.fromEntries(Object.entries(input.checkInputs).map(
      ([id, value]) => [id, encodeMode(value)!],
    ));
  }
  if (input.profile) stored.profile = input.profile;
  if (input.modes) {
    const webhook = encodeMode(input.modes.webhook);
    const poll = encodeMode(input.modes.poll);
    const push = encodeMode(input.modes.push);
    if (webhook || poll || push) {
      stored.modes = {
        ...(webhook ? { webhook } : {}),
        ...(poll ? { poll } : {}),
        ...(push ? { push } : {}),
      };
    }
  }
  const trigger = encodeTrigger(input.trigger);
  if (trigger) {
    stored.trigger = trigger;
  }
  if (
    typeof input.waitForEventMs === "number" &&
    Number.isFinite(input.waitForEventMs) &&
    input.waitForEventMs >= 100 &&
    input.waitForEventMs <= 300_000
  ) {
    stored.waitForEventMs = input.waitForEventMs;
  }
  return stored;
}

export function decodeStoredEventsInput(
  stored: StoredEventsConformanceInput,
  parseObject: (text: string) => Record<string, unknown>,
): EventsConformanceInput {
  const input: EventsConformanceInput = {};
  if (stored.checkInputs) {
    input.checkInputs = Object.fromEntries(Object.entries(stored.checkInputs).map(
      ([id, value]) => [id, decodeMode(value, parseObject)!],
    ));
  }
  if (stored.profile) input.profile = stored.profile;
  if (stored.modes) {
    const webhook = decodeMode(stored.modes.webhook, parseObject);
    const poll = decodeMode(stored.modes.poll, parseObject);
    const push = decodeMode(stored.modes.push, parseObject);
    if (webhook || poll || push) {
      input.modes = {
        ...(webhook ? { webhook } : {}),
        ...(poll ? { poll } : {}),
        ...(push ? { push } : {}),
      };
    }
  }
  const trigger = decodeTrigger(stored.trigger, parseObject);
  if (trigger) {
    input.trigger = trigger;
  }
  if (stored.publicOrigin) input.publicOrigin = stored.publicOrigin;
  if (stored.listenPort !== undefined) input.listenPort = stored.listenPort;
  if (stored.waitForEventMs !== undefined) {
    input.waitForEventMs = stored.waitForEventMs;
  }
  return input;
}
