/**
 * Rollout observability for canonical project URLs.
 *
 * Deliberately tiny and deliberately low-cardinality: no project ids, no
 * organization ids, no pathnames. What these answer is whether the migration
 * is safe to finish — how much legacy traffic is still arriving, how long a
 * scoped URL takes to resolve, how often one is refused, and whether a
 * redirect guard is tripping — not who did it.
 */
import { getAnalyticsAnonymousId, track } from "./analytics";
import { detectTelemetryHost } from "@/components/access-requests/pending-access-request";

const LOCATION = "project-route";

export type LegacyNormalizationSource = "unscoped" | "query";

export function trackLegacyProjectNormalization(args: {
  source: LegacyNormalizationSource;
  resolved: boolean;
}): void {
  track("project_route_legacy_normalized", {
    location: LOCATION,
    source: args.source,
    resolved: args.resolved,
  });
}

/** Buckets, not milliseconds: this is a rollout signal, not a timing series. */
function durationBucket(ms: number): "instant" | "fast" | "slow" {
  if (ms < 250) return "instant";
  if (ms < 2000) return "fast";
  return "slow";
}

export function trackProjectRouteResolved(
  durationMs: number,
  options?: { afterAccessGrant?: boolean; projectIdHash?: string | null },
): void {
  track("project_route_resolved", {
    location: LOCATION,
    outcome: "ready",
    duration_bucket: durationBucket(durationMs),
    host: detectTelemetryHost(),
    ...(options?.afterAccessGrant ? { after_access_grant: true } : {}),
    ...(options?.projectIdHash
      ? { project_id_hash: options.projectIdHash }
      : {}),
  });
}

export function trackProjectRouteInaccessible(
  reason: "malformed" | "not-a-member" | "timed-out",
  options?: { signedIn?: boolean },
): void {
  const signedIn = options?.signedIn;
  const anonId = signedIn === false ? getAnalyticsAnonymousId() : null;
  track("project_route_inaccessible", {
    location: LOCATION,
    reason,
    host: detectTelemetryHost(),
    ...(typeof signedIn === "boolean" ? { signed_in: signedIn } : {}),
    ...(anonId ? { pre_signin_anon_id: anonId } : {}),
  });
}

export type ProjectAccessRequestResumedOutcome =
  | "sent"
  | "already_member"
  | "failed"
  | "not_ready";

export function trackProjectAccessRequestResumed(args: {
  outcome: ProjectAccessRequestResumedOutcome;
  projectIdHash?: string | null;
  preSigninAnonId?: string | null;
}): void {
  track("project_access_request_resumed", {
    location: "project_route_inaccessible",
    outcome: args.outcome,
    host: detectTelemetryHost(),
    ...(args.projectIdHash ? { project_id_hash: args.projectIdHash } : {}),
    ...(args.preSigninAnonId
      ? { pre_signin_anon_id: args.preSigninAnonId }
      : {}),
  });
}

export type ProjectAccessRequestViewedVia = "email" | "bell" | "direct";

export function trackProjectAccessRequestViewed(args: {
  via: ProjectAccessRequestViewedVia;
  requestIdHash?: string | null;
  projectIdHash?: string | null;
}): void {
  track("project_access_request_viewed", {
    location: "access_request_page",
    via: args.via,
    host: detectTelemetryHost(),
    ...(args.requestIdHash ? { request_id_hash: args.requestIdHash } : {}),
    ...(args.projectIdHash ? { project_id_hash: args.projectIdHash } : {}),
  });
}

export function trackProjectRouteRecovered(): void {
  track("project_route_recovered", {
    location: LOCATION,
    cause: "late-ready",
  });
}

export function trackStaleProjectReturnRecovered(
  outcome: "switched" | "no-fallback",
): void {
  track("project_route_stale_return_recovered", {
    location: "signin-return",
    outcome,
  });
}

export function trackProjectRouteScopeMismatch(
  guard: "redirect-loop" | "repeated-switch",
): void {
  track("project_route_scope_mismatch", { location: LOCATION, guard });
}

/**
 * `restored` — the generic stored path decided where the user landed.
 * `absent`   — nothing usable was stored (including a stored value that
 *              failed validation on the way out; it is cleared either way,
 *              and the two are indistinguishable by design).
 * `superseded` — a path was stored, but a flow with its own documented
 *              precedence (scenario, billing, CLI, API keys) won.
 */
export function trackSignInReturnRestored(
  outcome: "restored" | "absent" | "superseded",
): void {
  track("app_signin_return_restored", { location: "signin-return", outcome });
}
