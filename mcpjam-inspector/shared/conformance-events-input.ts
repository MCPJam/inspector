/**
 * Persisted Events conformance inputs (non-secret fields only).
 * Custom trigger headers are intentionally excluded and never stored.
 */

export type EventsConformanceProfileInput = "draft" | "beta" | "chatgpt";

export interface EventsConformanceModeInput {
  enabled: boolean;
  eventName?: string;
  arguments?: Record<string, unknown>;
}

export interface EventsConformanceTriggerInput {
  kind: "wait" | "tool" | "url";
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  url?: string;
  urlBody?: Record<string, unknown>;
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

export interface StoredEventsConformanceModeInput {
  enabled: boolean;
  eventName?: string;
  arguments?: string;
}

export interface StoredEventsConformanceTriggerInput {
  kind: "wait" | "tool" | "url";
  toolName?: string;
  toolArguments?: string;
  url?: string;
  urlBody?: string;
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

function encodeMode(
  mode: EventsConformanceModeInput | undefined,
): StoredEventsConformanceModeInput | undefined {
  if (!mode) return undefined;
  const eventName = mode.eventName?.trim();
  return {
    enabled: mode.enabled,
    ...(eventName ? { eventName } : {}),
    ...(mode.arguments !== undefined
      ? { arguments: JSON.stringify(mode.arguments) }
      : {}),
  };
}

function decodeMode(
  mode: StoredEventsConformanceModeInput | undefined,
  parseObject: (text: string) => Record<string, unknown>,
): EventsConformanceModeInput | undefined {
  if (!mode) return undefined;
  return {
    enabled: mode.enabled,
    ...(mode.eventName ? { eventName: mode.eventName } : {}),
    ...(mode.arguments !== undefined
      ? { arguments: parseObject(mode.arguments) }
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
  if (input.trigger) {
    const toolName = input.trigger.toolName?.trim();
    const url = input.trigger.url?.trim();
    stored.trigger = {
      kind: input.trigger.kind,
      ...(toolName ? { toolName } : {}),
      ...(input.trigger.toolArguments !== undefined
        ? { toolArguments: JSON.stringify(input.trigger.toolArguments) }
        : {}),
      ...(url ? { url } : {}),
      ...(input.trigger.urlBody !== undefined
        ? { urlBody: JSON.stringify(input.trigger.urlBody) }
        : {}),
    };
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
  if (stored.trigger) {
    input.trigger = {
      kind: stored.trigger.kind,
      ...(stored.trigger.toolName ? { toolName: stored.trigger.toolName } : {}),
      ...(stored.trigger.toolArguments !== undefined
        ? { toolArguments: parseObject(stored.trigger.toolArguments) }
        : {}),
      ...(stored.trigger.url ? { url: stored.trigger.url } : {}),
      ...(stored.trigger.urlBody !== undefined
        ? { urlBody: parseObject(stored.trigger.urlBody) }
        : {}),
    };
  }
  if (stored.publicOrigin) input.publicOrigin = stored.publicOrigin;
  if (stored.listenPort !== undefined) input.listenPort = stored.listenPort;
  if (stored.waitForEventMs !== undefined) {
    input.waitForEventMs = stored.waitForEventMs;
  }
  return input;
}
