import { getEventsProfile, type EventsProfileId } from "../events/profiles.js";
import { EVENTS_CHECK_TITLES } from "./catalog.js";
import { EVENTS_RULE_CHECKS } from "./rule-checks.js";
import { EVENTS_CHECK_IDS, type EventsCheckId, type EventsCheckResult, type EventsConformanceResult } from "./types.js";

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
  checkIds: readonly string[];
  target: string;
  profile: EventsProfileId;
  durationMs: number;
  timedOut: boolean;
  startedIds?: ReadonlySet<string>;
}): EventsConformanceResult {
  const { partial, profile, timedOut, startedIds, durationMs, target } = input;
  const saved = new Map(partial?.checks.map(check => [check.id, check]));
  const selected = new Set(input.checkIds);
  const catalog = [
    ...EVENTS_RULE_CHECKS,
    ...EVENTS_CHECK_IDS.map(id => ({
      id, title: EVENTS_CHECK_TITLES[id], strength: strengthFor(id, profile),
    })),
  ];
  const reason = timedOut ? "Run timed out" : "Run cancelled";
  const checks: EventsCheckResult[] = [];
  for (const { id, title, strength } of catalog) {
    if (!selected.has(id) && !saved.has(id)) continue;
    const state = !startedIds ? "unfinished" : startedIds.has(id) ? "interrupted" : "not started";
    checks.push(saved.get(id) ?? {
      id, title, strength: strength ?? "MUST", status: "skipped",
      skipReason: "could-not-run", message: `${reason} (${state})`,
      details: { interruption: state }, durationMs: 0,
    });
  }
  const summary = { passed: 0, failed: 0, warned: 0, skipped: 0 };
  for (const check of checks) summary[check.status]++;
  const triggers = partial?.triggers?.map(entry => {
    if (entry.status !== "started" && entry.status !== "pending") return { ...entry };
    return { ...entry, status: "cancelled" as const,
      note: entry.status === "started" ? `${reason} during trigger, outcome unknown` : reason };
  });
  return {
    profile, target, overrides: [], ...partial, checks, summary, durationMs,
    ...(triggers && { triggers }), outcome: "incomplete", passed: false,
    cancelled: true, ...(timedOut && { timedOut: true }),
  };
}
