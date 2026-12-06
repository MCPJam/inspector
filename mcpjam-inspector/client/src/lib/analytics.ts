import posthog, { type PostHog } from "posthog-js";
import { currentTelemetryActor, currentTelemetryCaptureContext } from "./telemetry-context";
import type { ClientAnalyticsEventName } from "@/shared/analytics-events";
import { standardEventProps } from "./PosthogUtils";

const ORGANIZATION_GROUP_ONLY_EVENT_PREFIXES = [
  "billing_",
  "credit_topup_",
  "plan_limit_",
  "plans_upgrade_confirm_",
  "pricing_",
] as const;

function usesOrganizationGroupOnly(event: ClientAnalyticsEventName): boolean {
  return ORGANIZATION_GROUP_ONLY_EVENT_PREFIXES.some((prefix) =>
    event.startsWith(prefix),
  );
}

let signedInOrganizationId: string | null = null;

/**
 * The organization a signed-in member is working in, attached to every
 * event as PostHog's `organization` group. Guests get none: the hook feeding
 * this passes null until Convex confirms a member, so a guest bearer never
 * groups into an organization.
 */
export function setAnalyticsOrganizationGroup(
  organizationId: string | null,
): void {
  signedInOrganizationId = organizationId || null;
}

export function getAnalyticsOrganizationGroup(): string | null {
  return signedInOrganizationId;
}

function isForbiddenBillingProperty(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    normalized === "organization_id" ||
    normalized === "package_id" ||
    normalized === "price_cents" ||
    normalized === "price_paid_cents" ||
    normalized === "granted_credits" ||
    normalized === "amount_credits" ||
    normalized === "error" ||
    normalized === "error_name" ||
    normalized === "error_message" ||
    normalized.startsWith("stripe_") ||
    normalized.startsWith("invoice_") ||
    normalized === "checkout_session_id" ||
    normalized === "payment_intent_id"
  );
}

/**
 * The single client-side capture entrypoint. Only client-authoritative event
 * names registered in shared/analytics-events.ts are accepted (server twins
 * like `send_message_server` are rejected at the type level so the browser
 * can't emit them); standard props (location, platform, environment) are
 * injected automatically and are authoritative — a caller cannot override
 * them via props.
 *
 * Raw `posthog.capture(...)` calls outside this file are frozen by the
 * ratchet test (__tests__/analytics-ratchet.test.ts): legacy call sites stay
 * where they are until their area migrates, but new ones must go through
 * here.
 *
 * The posthog-js singleton is the same instance PostHogProvider initializes
 * (the provider is given an apiKey, which inits the global instance), and it
 * inherits the rich person created by usePostHogIdentify (WorkOS id, email,
 * name, occupation, and deployment). Keep PII on that person profile instead
 * of copying it onto every event payload.
 * The client also honors VITE_DISABLE_POSTHOG_LOCAL via
 * opt_out_capturing_by_default — no disabled-state branching needed here.
 *
 * `organizationId` defaults to the organization in view when the event is
 * sent. An event that reports on something begun earlier passes the
 * organization captured then, so a switch in between doesn't regroup it.
 * That organization also replaces the registered `organization_id`
 * super-property, so the event's group and property agree.
 */
export function track(
  event: ClientAnalyticsEventName,
  props: Record<string, unknown> & { location?: string } = {},
  organizationId?: string | null,
): void {
  // Drop platform/environment from the caller's props rather than relying
  // on spread order alone: standardEventProps() OMITS `environment` when
  // VITE_ENVIRONMENT is unset (so the registered super-property can win),
  // and an omitted key can't override anything on the spread below — a
  // caller-supplied `environment: undefined` would otherwise survive into
  // the captured event and reintroduce the exact clobber bug this guards
  // against.
  const {
    location = "unknown",
    platform: _platform,
    environment: _environment,
    ...rest
  } = props;
  try {
    const organizationGroupOnlyEvent = usesOrganizationGroupOnly(event);
    const suppliedOrganizationId = organizationGroupOnlyEvent
      ? rest.organization_id
      : undefined;
    const billingOrganizationId =
      typeof suppliedOrganizationId === "string" &&
      suppliedOrganizationId.length > 0
        ? suppliedOrganizationId
        : undefined;
    // Billing events name the organization they are about, which can differ
    // from the one in view; they never fall back to it.
    const groupOrganizationId = organizationGroupOnlyEvent
      ? billingOrganizationId
      : ((organizationId === undefined
          ? signedInOrganizationId
          : organizationId) ?? undefined);
    const eventProperties = organizationGroupOnlyEvent
      ? Object.fromEntries(
          Object.entries(rest).filter(
            ([name]) => !isForbiddenBillingProperty(name),
          ),
        )
      : rest;
    posthog.capture(event, {
      ...eventProperties,
      ...standardEventProps(location),
      // Keep the raw id in PostHog's native organization group only. An
      // explicit null prevents the registered super-property from duplicating
      // it into every billing event's ordinary property bag.
      ...(organizationGroupOnlyEvent ? { organization_id: null } : {}),
      ...(!organizationGroupOnlyEvent && organizationId !== undefined
        ? { organization_id: organizationId }
        : {}),
      ...(groupOrganizationId
        ? { $groups: { organization: groupOrganizationId } }
        : {}),
    });
  } catch (error) {
    // Product analytics is best-effort. Ad blockers, initialization races, or
    // an SDK failure must never stop the user action that emitted the event.
    // Keep the failure observable without including event props, which may
    // contain sensitive product data.
    console.warn(`[analytics] Failed to capture ${event}`, error);
  }
}

export interface PersonProfileProperties {
  deployment: "hosted" | "self_hosted";
  email?: string | null;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  occupation?: string | null;
}

/** Profile recovery shares the capture boundary without posing as a product event. */
export function retryPersonProfile(
  client: Pick<PostHog, "capture">,
  properties: PersonProfileProperties,
  actor: string | null = currentTelemetryActor(),
): void {
  const context = currentTelemetryCaptureContext();
  if (!actor || currentTelemetryActor() !== actor || context.policy.content !== "full") return;
  client.capture("$set", {}, {
    $set: context.policy.identity === "full"
      ? properties
      : { deployment: properties.deployment },
  });
}
