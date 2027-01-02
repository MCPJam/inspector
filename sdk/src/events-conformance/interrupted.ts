import { CHECK_TIMED_OUT_DETAIL } from "../conformance-timeout.js";
import {
  BETA_PROFILE_ID,
  getEventsProfile,
  type EventsProfileId,
} from "../events/profiles.js";
import { EVENTS_CHECK_TITLES } from "./catalog.js";
import {
  EVENTS_RULE_CHECKS,
  eventsConformanceCheckIds,
} from "./rule-checks.js";
import {
  EVENTS_CHECK_IDS,
  type EventsCheckId,
  type EventsCheckResult,
  type EventsConformanceResult,
} from "./types.js";

export function strengthFor(id: EventsCheckId, profile: EventsProfileId) {
  switch (id) {
    case "events-granted-lifetime":
    case "events-private-callback-rejected":
      return "SHOULD";
    case "events-delivery-body-size":
      return getEventsProfile(profile).maxBodyBytes.value.strength;
    default:
      return "MUST";
  }
}

/** Keep completed evidence in catalog order even if setup or an active check stalled. */
export function interruptedEventsResult(input: {
  partial?: EventsConformanceResult;
  triggers?: EventsConformanceResult["triggers"];
  checkIds?: readonly string[];
  ruleChecks?: boolean;
  pushAndShoulds?: boolean;
  target: string;
  profile: EventsProfileId;
  durationMs: number;
  timedOut: boolean;
  streamFailed?: boolean;
  startedIds?: ReadonlySet<string>;
}): EventsConformanceResult {
  const { partial, profile, timedOut, startedIds, durationMs, target } = input;
  const saved = new Map(partial?.checks.map((check) => [check.id, check]));
  const selected = new Set(
    input.checkIds ??
      eventsConformanceCheckIds(input.ruleChecks, input.pushAndShoulds)
  );
  if (input.checkIds === undefined) selected.delete("events-push-heartbeat");
  selected.delete(
    profile === BETA_PROFILE_ID
      ? "events-webhook-id-equals-event-id"
      : "events-webhook-message-id"
  );
  const catalog = [
    ...EVENTS_RULE_CHECKS,
    ...EVENTS_CHECK_IDS.map((id) => ({
      id,
      title: EVENTS_CHECK_TITLES[id],
      strength: strengthFor(id, profile),
    })),
  ];
  const streamFailed = !timedOut && input.streamFailed;
  const reason = streamFailed
    ? "Events result stream interrupted"
    : timedOut
      ? "Run timed out"
      : "Run cancelled";
  const triggers = (input.triggers ?? partial?.triggers)?.map((entry) => {
    if (entry.status !== "started" && entry.status !== "pending")
      return { ...entry };
    return {
      ...entry,
      status: streamFailed ? ("uncertain" as const) : ("cancelled" as const),
      note:
        entry.status === "started"
          ? `${reason} during trigger, outcome unknown`
          : reason,
    };
  });
  const checks: EventsCheckResult[] = [];
  for (const { id, title, strength } of catalog) {
    if (!selected.has(id) && !saved.has(id)) continue;
    const state = !startedIds
      ? "unfinished"
      : startedIds.has(id)
        ? "interrupted"
        : "not started";
    const attempts = triggers?.filter(
      (entry) =>
        entry.groupId === id ||
        entry.groupId.startsWith(`${id}_`) ||
        selected.size === 1
    );
    checks.push(
      saved.get(id) ?? {
        id,
        title,
        strength: strength ?? "MUST",
        status: "skipped",
        skipReason: "could-not-run",
        message: `${reason} (${state})`,
        details: {
          interruption: state,
          ...(attempts?.length && { triggers: attempts }),
          ...(timedOut && { [CHECK_TIMED_OUT_DETAIL]: true }),
        },
        durationMs: 0,
      }
    );
  }
  const summary = { passed: 0, failed: 0, warned: 0, skipped: 0 };
  for (const check of checks) summary[check.status]++;
  return {
    profile,
    target,
    overrides: [],
    ...partial,
    checks,
    summary,
    durationMs,
    ...(triggers && { triggers }),
    outcome: "incomplete",
    passed: false,
    ...(streamFailed ? { streamFailed: true } : { cancelled: true }),
    ...(timedOut && { timedOut: true }),
  };
}
