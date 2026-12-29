import {
  MAX_REPLAY_LIMIT,
  resolveAutoEventForMode,
  type EventsCatalogEntryLike,
  type EventsConformanceModeTarget,
  type EventsConformanceTargets,
  type EventsConformanceTrigger,
} from "@mcpjam/sdk/browser";
import type {
  EventsConformanceInput,
  EventsConformanceModeInput,
  EventsConformanceProfileInput,
  EventsConformanceTriggerInput,
} from "@/shared/conformance-events-input";
import type { EventDescriptorView } from "@/shared/events-api";

export type DeliveryModeKey = "webhook" | "poll" | "push";
export type TriggerKind = "wait" | "tool" | "url";

export interface HeaderDraft {
  id: string;
  key: string;
  value: string;
}

export interface ModeDraft {
  enabled: boolean;
  eventName: string;
  argumentsJson: string;
  triggerKind: TriggerKind;
  triggerToolName: string;
  triggerToolArgsJson: string;
  replacingPost?: string;
  triggerUrl: string;
  triggerUrlBodyJson: string;
  triggerHeaders: HeaderDraft[];
  triggerDelayMs: string;
  waitForEventMs: string;
  replayLimit: string;
}

export const MODE_LABELS: Record<DeliveryModeKey, string> = {
  webhook: "Webhook",
  poll: "Polling",
  push: "Push",
};

const ALL_MODES: readonly DeliveryModeKey[] = ["webhook", "poll", "push"];

export function extractServerDeliveryModes(catalog: {
  events?: Array<{ delivery?: string[] }>;
  support?: { capability?: Record<string, unknown> };
}): DeliveryModeKey[] {
  const found = new Set<DeliveryModeKey>();
  for (const event of catalog.events ?? []) {
    for (const mode of event.delivery ?? []) {
      if (mode === "webhook" || mode === "poll" || mode === "push") {
        found.add(mode);
      }
    }
  }
  const cap = catalog.support?.capability;
  if (cap && found.size === 0) {
    const raw = Array.isArray(cap.delivery)
      ? cap.delivery
      : Array.isArray(cap.deliveryModes)
        ? cap.deliveryModes
        : [];
    for (const mode of raw) {
      if (mode === "webhook" || mode === "poll" || mode === "push") {
        found.add(mode);
      }
    }
  }
  return ALL_MODES.filter((mode) => found.has(mode));
}

/**
 * Intersect the modes supported by this runtime + profile with the modes
 * advertised by the server (when known).
 */
export function resolveCompatibleDeliveryModes({
  hosted,
  profile,
  serverModes,
}: {
  hosted: boolean;
  profile: EventsConformanceProfileInput;
  serverModes: readonly DeliveryModeKey[] | null;
}): DeliveryModeKey[] {
  const runtimeModes: readonly DeliveryModeKey[] = hosted
    ? ["webhook", "poll"]
    : ["webhook", "poll", "push"];
  const profileModes: readonly DeliveryModeKey[] =
    profile === "chatgpt" ? ["webhook"] : ALL_MODES;
  const checkModes = runtimeModes.filter((mode) => profileModes.includes(mode));
  if (!serverModes || serverModes.length === 0) {
    return checkModes;
  }
  return checkModes.filter((mode) => serverModes.includes(mode));
}

export function parseJsonObject(
  raw: string,
  fieldLabel: string,
):
  | { ok: true; value: Record<string, unknown> | undefined }
  | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        error: `${fieldLabel} must be a JSON object wrapped in { }. Fix the value before starting.`,
      };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      error: `${fieldLabel} could not be read as JSON. Check quotes and braces before starting.`,
    };
  }
}

export function formatOptionalJson(
  value: Record<string, unknown> | undefined,
): string {
  return value ? JSON.stringify(value, null, 2) : "";
}

export function parseOptionalDelayMs(
  raw: string,
  fieldLabel: string,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 300_000) {
    return {
      ok: false,
      error: `${fieldLabel} must be a whole number from 0 to 300000 ms. Update it before starting.`,
    };
  }
  return { ok: true, value: parsed > 0 ? parsed : undefined };
}

export function parseOptionalWaitMs(
  raw: string,
  fieldLabel: string,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 100 || parsed > 300_000) {
    return {
      ok: false,
      error: `${fieldLabel} must be a whole number from 100 to 300000 ms. Update it before starting.`,
    };
  }
  return { ok: true, value: parsed };
}

export function parseOptionalReplayLimit(
  raw: string,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_REPLAY_LIMIT) {
    return {
      ok: false,
      error: `Replay limit must be a whole number from 1 to ${MAX_REPLAY_LIMIT}. Update it before starting.`,
    };
  }
  return { ok: true, value: parsed };
}

/** The events that a check can use: those sent in one of its modes. */
export function eventsInModes(
  events: readonly EventDescriptorView[],
  modes: readonly DeliveryModeKey[],
): EventDescriptorView[] {
  return events.filter(
    ({ delivery }) =>
      Array.isArray(delivery) && modes.some((mode) => delivery.includes(mode)),
  );
}

/** What a check with a replay limit still needs, as the text at each box. */
export interface InputNeeds {
  event?: string;
  limit?: string;
  trigger?: string;
}

export function replayLimitNeeds(
  draft: ModeDraft,
  savedPost: boolean,
): InputNeeds {
  const limit = parseOptionalReplayLimit(draft.replayLimit);
  const needs: InputNeeds = {};
  if (!draft.eventName.trim()) {
    needs.event = "Choose the event your trigger makes.";
  }
  if (!limit.ok || limit.value === undefined) {
    needs.limit = `Enter a whole number from 1 to ${MAX_REPLAY_LIMIT}.`;
  }
  if (draft.triggerKind === "tool" && !draft.triggerToolName.trim()) {
    needs.trigger = "Choose a tool that makes this event.";
  }
  if (draft.triggerKind === "url" && !savedPost && !draft.triggerUrl.trim()) {
    needs.trigger = "Enter a URL that makes this event.";
  }
  return needs;
}

export function defaultModeDraft(
  enabled: boolean,
  savedMode: EventsConformanceModeInput | undefined,
  legacyTrigger: EventsConformanceTriggerInput | undefined,
  legacyWaitMs: number | undefined,
): ModeDraft {
  const trigger = savedMode?.trigger ?? legacyTrigger;
  const triggerKind: TriggerKind = trigger?.kind ?? "wait";
  const waitMs =
    savedMode?.waitForEventMs ??
    legacyWaitMs ??
    (triggerKind === "wait" ? 60_000 : 5_000);
  return {
    enabled: savedMode?.enabled ?? enabled,
    eventName: savedMode?.eventName ?? "",
    argumentsJson: formatOptionalJson(savedMode?.arguments),
    triggerKind,
    triggerToolName: trigger?.toolName ?? "",
    triggerToolArgsJson: formatOptionalJson(trigger?.toolArguments),
    triggerUrl: "",
    triggerUrlBodyJson: "",
    triggerHeaders: [],
    triggerDelayMs:
      trigger?.delayMs && trigger.delayMs > 0 ? String(trigger.delayMs) : "",
    waitForEventMs: String(waitMs),
    replayLimit:
      savedMode?.replayLimit === undefined ? "" : String(savedMode.replayLimit),
  };
}

export function initialModesFromInput(
  hosted: boolean,
  savedInput: EventsConformanceInput | undefined,
): Record<DeliveryModeKey, ModeDraft> {
  return {
    webhook: defaultModeDraft(
      true,
      savedInput?.modes?.webhook,
      savedInput?.trigger,
      savedInput?.waitForEventMs,
    ),
    poll: defaultModeDraft(
      true,
      savedInput?.modes?.poll,
      savedInput?.trigger,
      savedInput?.waitForEventMs,
    ),
    push: defaultModeDraft(
      !hosted,
      savedInput?.modes?.push,
      savedInput?.trigger,
      savedInput?.waitForEventMs,
    ),
  };
}

function buildModeTriggerStrict(
  mode: DeliveryModeKey,
  draft: ModeDraft,
):
  | { ok: true; trigger: EventsConformanceTrigger }
  | { ok: false; error: string } {
  const label = MODE_LABELS[mode];
  if (draft.triggerKind === "wait") {
    return { ok: true, trigger: { kind: "wait" } };
  }
  const parsedDelay = parseOptionalDelayMs(
    draft.triggerDelayMs,
    `${label} trigger delay`,
  );
  if (!parsedDelay.ok) return parsedDelay;

  if (draft.triggerKind === "tool") {
    const toolName = draft.triggerToolName.trim();
    if (!toolName) {
      return {
        ok: false,
        error: `${label} trigger needs an MCP tool name. Pick a tool or switch trigger mode.`,
      };
    }
    const parsedArgs = parseJsonObject(
      draft.triggerToolArgsJson,
      `${label} tool arguments`,
    );
    if (!parsedArgs.ok) return parsedArgs;
    return {
      ok: true,
      trigger: {
        kind: "tool",
        toolName,
        ...(parsedArgs.value ? { arguments: parsedArgs.value } : {}),
        ...(parsedDelay.value !== undefined
          ? { delayMs: parsedDelay.value }
          : {}),
      },
    };
  }

  const url = draft.triggerUrl.trim();
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    return {
      ok: false,
      error: `${label} trigger needs an HTTP POST URL. Enter a URL or switch trigger mode.`,
    };
  }
  const parsedBody = parseJsonObject(
    draft.triggerUrlBodyJson,
    `${label} POST body`,
  );
  if (!parsedBody.ok) return parsedBody;
  const headers: Record<string, string> = {};
  for (const h of draft.triggerHeaders) {
    if (h.key.trim()) headers[h.key.trim()] = h.value;
  }
  return {
    ok: true,
    trigger: {
      kind: "url",
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(parsedBody.value ? { body: parsedBody.value } : {}),
      ...(parsedDelay.value !== undefined
        ? { delayMs: parsedDelay.value }
        : {}),
    },
  };
}

/**
 * Build EventsConformanceTargets from the current draft for execution (strict
 * validation) or preview (lenient, resolving auto-selected events first using
 * the exact same rule as execution).
 */
export function buildEventsModeTargets({
  activeModes,
  triggerModes = activeModes,
  modes,
  catalog,
}: {
  activeModes: readonly DeliveryModeKey[];
  triggerModes?: readonly DeliveryModeKey[];
  modes: Record<DeliveryModeKey, ModeDraft>;
  catalog?: readonly EventsCatalogEntryLike[];
}):
  | { ok: true; targets: EventsConformanceTargets; maxWaitMs: number }
  | { ok: false; error: string } {
  const targets: EventsConformanceTargets = {};
  let maxWaitMs = 5_000;

  for (const mode of activeModes) {
    const draft = modes[mode];
    const label = MODE_LABELS[mode];
    const parsedArgs = parseJsonObject(
      draft.argumentsJson,
      `${label} arguments`,
    );
    if (!parsedArgs.ok) return parsedArgs;
    const parsedLimit = parseOptionalReplayLimit(draft.replayLimit);
    if (!parsedLimit.ok) return parsedLimit;
    const replayLimit =
      parsedLimit.value === undefined ? {} : { replayLimit: parsedLimit.value };

    if (!triggerModes.includes(mode)) {
      targets[mode] = {
        eventName: draft.eventName.trim(),
        ...(parsedArgs.value ? { arguments: parsedArgs.value } : {}),
        ...replayLimit,
      };
      continue;
    }

    const triggerResult = buildModeTriggerStrict(mode, draft);
    if (!triggerResult.ok) return triggerResult;

    const waitResult = parseOptionalWaitMs(
      draft.waitForEventMs,
      `${label} event wait timeout`,
    );
    if (!waitResult.ok) return waitResult;

    const trimmedName = draft.eventName.trim();
    const resolvedName =
      trimmedName ||
      (catalog
        ? (resolveAutoEventForMode(catalog, mode, parsedArgs.value)?.name ?? "")
        : "");

    const target: EventsConformanceModeTarget = {
      eventName: resolvedName,
      ...(parsedArgs.value ? { arguments: parsedArgs.value } : {}),
      trigger: triggerResult.trigger,
      ...(waitResult.value !== undefined
        ? { waitForEventMs: waitResult.value }
        : {}),
      ...replayLimit,
    };
    targets[mode] = target;
    if (waitResult.value !== undefined && waitResult.value > maxWaitMs) {
      maxWaitMs = waitResult.value;
    }
  }

  return { ok: true, targets, maxWaitMs };
}

/**
 * Build lenient targets for live trigger preview while editing. Resolves
 * auto-selected events against `catalog` using the same rule as execution.
 */
export function buildPreviewModeTargets({
  activeModes,
  modes,
  catalog,
}: {
  activeModes: readonly DeliveryModeKey[];
  modes: Record<DeliveryModeKey, ModeDraft>;
  catalog?: readonly EventsCatalogEntryLike[];
}): EventsConformanceTargets {
  const targets: EventsConformanceTargets = {};
  for (const mode of activeModes) {
    const draft = modes[mode];
    const parsedArgs = parseJsonObject(draft.argumentsJson, "args");
    const args = parsedArgs.ok ? parsedArgs.value : undefined;
    const trimmedName = draft.eventName.trim();
    const resolvedName =
      trimmedName ||
      (catalog
        ? (resolveAutoEventForMode(catalog, mode, args)?.name ?? "")
        : "");

    const parsedDelay = parseOptionalDelayMs(draft.triggerDelayMs, "delay");
    const delayMs = parsedDelay.ok ? parsedDelay.value : undefined;

    let trigger: EventsConformanceTrigger;
    if (draft.triggerKind === "tool") {
      const parsedToolArgs = parseJsonObject(draft.triggerToolArgsJson, "tool");
      trigger = {
        kind: "tool",
        toolName: draft.triggerToolName.trim() || "(tool)",
        ...(parsedToolArgs.ok && parsedToolArgs.value
          ? { arguments: parsedToolArgs.value }
          : {}),
        ...(delayMs !== undefined ? { delayMs } : {}),
      };
    } else if (draft.triggerKind === "url") {
      const parsedBody = parseJsonObject(draft.triggerUrlBodyJson, "body");
      const headers: Record<string, string> = {};
      for (const h of draft.triggerHeaders) {
        if (h.key.trim()) headers[h.key.trim()] = h.value;
      }
      trigger = {
        kind: "url",
        url: draft.triggerUrl.trim() || "https://example.invalid",
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(parsedBody.ok && parsedBody.value
          ? { body: parsedBody.value }
          : {}),
        ...(delayMs !== undefined ? { delayMs } : {}),
      };
    } else {
      trigger = { kind: "wait" };
    }

    targets[mode] = {
      eventName: resolvedName,
      ...(args ? { arguments: args } : {}),
      trigger,
    };
  }
  return targets;
}

/** Build the non-secret EventsConformanceInput payload (custom headers are never saved). */
export function buildSavedEventsInput(draft: {
  profile: EventsConformanceProfileInput;
  selectedModes?: readonly DeliveryModeKey[];
  modes: Record<DeliveryModeKey, ModeDraft>;
}): EventsConformanceInput {
  const savedModes: NonNullable<EventsConformanceInput["modes"]> = {};
  for (const mode of ALL_MODES) {
    const modeDraft = draft.modes[mode];
    savedModes[mode] = savedCheckDraft(mode, {
      ...modeDraft,
      enabled: draft.selectedModes?.includes(mode) ?? modeDraft.enabled,
    });
  }
  return {
    profile: draft.profile,
    modes: savedModes,
  };
}

export function savedCheckDraft(
  mode: DeliveryModeKey,
  modeDraft: ModeDraft,
): EventsConformanceModeInput {
  const parsedArgs = parseJsonObject(
    modeDraft.argumentsJson,
    `${MODE_LABELS[mode]} arguments`,
  );
  const parsedToolArgs = parseJsonObject(
    modeDraft.triggerToolArgsJson,
    `${MODE_LABELS[mode]} tool arguments`,
  );
  const parsedDelay = parseOptionalDelayMs(
    modeDraft.triggerDelayMs,
    `${MODE_LABELS[mode]} trigger delay`,
  );
  const parsedWait = parseOptionalWaitMs(
    modeDraft.waitForEventMs,
    `${MODE_LABELS[mode]} event wait timeout`,
  );
  const parsedLimit = parseOptionalReplayLimit(modeDraft.replayLimit);
  return {
    enabled: modeDraft.enabled,
    ...(modeDraft.eventName.trim()
      ? { eventName: modeDraft.eventName.trim() }
      : {}),
    ...(parsedArgs.ok && parsedArgs.value
      ? { arguments: parsedArgs.value }
      : {}),
    trigger: {
      kind: modeDraft.triggerKind,
      ...(modeDraft.triggerKind === "tool" && modeDraft.triggerToolName.trim()
        ? { toolName: modeDraft.triggerToolName.trim() }
        : {}),
      ...(modeDraft.triggerKind === "tool" && parsedToolArgs.ok && parsedToolArgs.value
        ? { toolArguments: parsedToolArgs.value }
        : {}),
      ...(parsedDelay.ok && parsedDelay.value !== undefined
        ? { delayMs: parsedDelay.value }
        : {}),
    },
    ...(parsedWait.ok && parsedWait.value !== undefined
      ? { waitForEventMs: parsedWait.value }
      : {}),
    ...(parsedLimit.ok && parsedLimit.value !== undefined
      ? { replayLimit: parsedLimit.value }
      : {}),
  };
}
