import type {
  EventsConformanceInput,
  EventsConformanceProfileInput,
} from "@/shared/conformance-events-input";

export type DeliveryModeKey = "webhook" | "poll" | "push";
export type TriggerKind = "wait" | "tool" | "url";

export interface ModeDraft {
  enabled: boolean;
  eventName: string;
  argumentsJson: string;
}

export interface HeaderDraft {
  id: string;
  key: string;
  value: string;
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

export function initialModesFromInput(
  hosted: boolean,
  savedInput: EventsConformanceInput | undefined,
): Record<DeliveryModeKey, ModeDraft> {
  return {
    webhook: {
      enabled: savedInput?.modes?.webhook?.enabled ?? true,
      eventName: savedInput?.modes?.webhook?.eventName ?? "",
      argumentsJson: formatOptionalJson(savedInput?.modes?.webhook?.arguments),
    },
    poll: {
      enabled: savedInput?.modes?.poll?.enabled ?? true,
      eventName: savedInput?.modes?.poll?.eventName ?? "",
      argumentsJson: formatOptionalJson(savedInput?.modes?.poll?.arguments),
    },
    push: {
      enabled: savedInput?.modes?.push?.enabled ?? !hosted,
      eventName: savedInput?.modes?.push?.eventName ?? "",
      argumentsJson: formatOptionalJson(savedInput?.modes?.push?.arguments),
    },
  };
}

/** Build the non-secret EventsConformanceInput payload (custom headers are never saved). */
export function buildSavedEventsInput(draft: {
  profile: EventsConformanceProfileInput;
  modes: Record<DeliveryModeKey, ModeDraft>;
  triggerKind: TriggerKind;
  triggerToolName: string;
  triggerToolArgsJson: string;
  triggerUrl: string;
  triggerUrlBodyJson: string;
  publicOrigin: string;
  parsedPort: number | undefined;
  waitMs: number;
}): EventsConformanceInput {
  const savedModes: NonNullable<EventsConformanceInput["modes"]> = {};
  for (const mode of ["webhook", "poll", "push"] as const) {
    const modeDraft = draft.modes[mode];
    const parsedArgs = parseJsonObject(
      modeDraft.argumentsJson,
      `${MODE_LABELS[mode]} arguments`,
    );
    savedModes[mode] = {
      enabled: modeDraft.enabled,
      ...(modeDraft.eventName.trim()
        ? { eventName: modeDraft.eventName.trim() }
        : {}),
      ...(parsedArgs.ok && parsedArgs.value
        ? { arguments: parsedArgs.value }
        : {}),
    };
  }
  const parsedToolArgs = parseJsonObject(
    draft.triggerToolArgsJson,
    "Tool arguments",
  );
  const parsedUrlBody = parseJsonObject(
    draft.triggerUrlBodyJson,
    "Trigger body",
  );
  return {
    profile: draft.profile,
    modes: savedModes,
    trigger: {
      kind: draft.triggerKind,
      ...(draft.triggerToolName.trim()
        ? { toolName: draft.triggerToolName.trim() }
        : {}),
      ...(parsedToolArgs.ok && parsedToolArgs.value
        ? { toolArguments: parsedToolArgs.value }
        : {}),
      ...(draft.triggerUrl.trim() ? { url: draft.triggerUrl.trim() } : {}),
      ...(parsedUrlBody.ok && parsedUrlBody.value
        ? { urlBody: parsedUrlBody.value }
        : {}),
    },
    ...(draft.publicOrigin.trim()
      ? { publicOrigin: draft.publicOrigin.trim() }
      : {}),
    ...(draft.parsedPort !== undefined ? { listenPort: draft.parsedPort } : {}),
    ...(Number.isFinite(draft.waitMs) &&
    draft.waitMs >= 100 &&
    draft.waitMs <= 300_000
      ? { waitForEventMs: Math.round(draft.waitMs) }
      : {}),
  };
}
