/**
 * Runtime lifecycle metrics: did updates install, start and stay up?
 *
 * Most of what is measured here happens with nobody watching — a boot
 * prefetch, a background update — so these are SERVER events, and they carry
 * the actor of the last signed-in request this process served when there was
 * one. With none (a boot prefetch before anyone has used this Inspector), an
 * event is captured PERSONLESS under a per-process id: still counted in the
 * failure rate the #mcpjam-alerts block watches, never attached to a person.
 * Once there is an actor, its events are sent only while that person's latest
 * analytics answer allows them.
 *
 * Content-free by the analytics registry's rule: enums, versions, durations
 * and counts. Never a digest, a path, a machine id or an installer message.
 */
import { randomUUID } from "node:crypto";
import { captureServerEventForActor } from "../../analytics.js";
import { logger } from "../../logger.js";
import type { ServerAnalyticsEventName } from "@/shared/analytics-events";

export type LocalRuntimeEvent = Extract<ServerAnalyticsEventName, `local_runtime_${string}`>;

export interface LocalRuntimeEventProperties {
  harness_id: string;
  pack_version?: string;
  trigger?: string;
  stage?: string;
  reason?: string;
  role?: string;
  duration_ms?: number;
}

let actor: { distinctId: string; analyticsAllowed: boolean } | null = null;
const anonymousId = `local-runtime-${randomUUID()}`;

/**
 * The WorkOS subject of a signed-in request (the client's own actor key) and
 * that request's analytics answer (`requestAllowsAnalytics`). Background work
 * has no request to read an answer from, so it omits it: the same person's
 * last answer stands, and anyone else counts as not having allowed analytics.
 */
export function noteRuntimeMetricsActor(
  distinctId: string | null | undefined,
  analyticsAllowed?: boolean,
): void {
  if (!distinctId) return;
  if (analyticsAllowed === undefined && actor?.distinctId === distinctId) return;
  actor = { distinctId, analyticsAllowed: analyticsAllowed ?? false };
}

/** A request carried a refusal: stop the known actor's events at once. */
export function noteRuntimeMetricsRefusal(): void {
  if (actor) actor.analyticsAllowed = false;
}

type Sink = (event: LocalRuntimeEvent, properties: Record<string, unknown>, distinctId: string) => void;
let sink: Sink | null = null;

/** Test seam: capture what would be sent. */
export function setRuntimeMetricsSinkForTests(next: Sink | null): void {
  sink = next;
}

export function emitLocalRuntimeEvent(event: LocalRuntimeEvent, properties: LocalRuntimeEventProperties): void {
  const refused = actor?.analyticsAllowed === false;
  const props: Record<string, unknown> = {
    ...properties,
    ...(actor === null ? { $process_person_profile: false } : {}),
  };
  const distinctId = actor?.distinctId ?? anonymousId;
  try {
    if (sink !== null) {
      if (!refused) sink(event, props, distinctId);
      return;
    }
    logger.info(`[local-harness] ${event}`, { ...properties });
    if (refused) return;
    // A unit test exercising an install must not ship an event to PostHog.
    if (process.env.VITEST) return;
    captureServerEventForActor({ distinctId }, event, props);
  } catch {
    // Metrics never break an install or a launch.
  }
}
