/**
 * Persisted Events conformance inputs (non-secret fields only).
 * Custom trigger headers are intentionally excluded and never stored.
 */

export type EventsConformanceProfileInput = "draft" | "beta" | "chatgpt";

export interface EventsConformanceTriggerInput {
  kind: "wait" | "tool" | "url";
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  url?: string;
  urlBody?: Record<string, unknown>;
  delayMs?: number;
}

export interface EventsConformanceModeInput {
  enabled: boolean;
  eventName?: string;
  arguments?: Record<string, unknown>;
  trigger?: EventsConformanceTriggerInput;
  waitForEventMs?: number;
}

export interface EventsConformanceInput {
  profile?: EventsConformanceProfileInput;
  modes?: {
    webhook?: EventsConformanceModeInput;
    poll?: EventsConformanceModeInput;
    push?: EventsConformanceModeInput;
  };
  trigger?: EventsConformanceTriggerInput;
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
}

export interface StoredEventsConformanceInput {
  profile?: EventsConformanceProfileInput;
  modes?: {
    webhook?: StoredEventsConformanceModeInput;
    poll?: StoredEventsConformanceModeInput;
    push?: StoredEventsConformanceModeInput;
  };
  trigger?: StoredEventsConformanceTriggerInput;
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
  const url = trigger.url?.trim();
  const delayMs = validDelayMs(trigger.delayMs);
  return {
    kind: trigger.kind,
    ...(toolName ? { toolName } : {}),
    ...(trigger.toolArguments !== undefined
      ? { toolArguments: JSON.stringify(trigger.toolArguments) }
      : {}),
    ...(url ? { url } : {}),
    ...(trigger.urlBody !== undefined
      ? { urlBody: JSON.stringify(trigger.urlBody) }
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
    ...(trigger.url ? { url: trigger.url } : {}),
    ...(trigger.urlBody !== undefined
      ? { urlBody: parseObject(trigger.urlBody) }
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
  };
}

export function encodeStoredEventsInput(
  input: EventsConformanceInput,
): StoredEventsConformanceInput {
  const stored: StoredEventsConformanceInput = {};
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
  const publicOrigin = input.publicOrigin?.trim();
  if (publicOrigin) stored.publicOrigin = publicOrigin;
  if (
    typeof input.listenPort === "number" &&
    Number.isInteger(input.listenPort) &&
    input.listenPort >= 0 &&
    input.listenPort <= 65535
  ) {
    stored.listenPort = input.listenPort;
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
