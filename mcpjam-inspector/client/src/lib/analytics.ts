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

// By name, so the older `upgrade_button_clicked` keeps `organization_id`.
const ORGANIZATION_GROUP_ONLY_EVENTS: ReadonlySet<ClientAnalyticsEventName> =
  new Set<ClientAnalyticsEventName>([
    "upgrade_page_viewed",
    "upgrade_interval_changed",
    "upgrade_payment_submitted",
    "upgrade_payment_failed",
    "upgrade_completed",
    "upgrade_page_left",
  ]);

function usesOrganizationGroupOnly(event: ClientAnalyticsEventName): boolean {
  return (
    ORGANIZATION_GROUP_ONLY_EVENTS.has(event) ||
    ORGANIZATION_GROUP_ONLY_EVENT_PREFIXES.some((prefix) =>
      event.startsWith(prefix),
    )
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

const APPROVED_BILLING_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  billing_cancellation_already_scheduled:
    "Subscription cancellation is already scheduled. Refresh the page to see the latest status.",
  billing_popup_blocked:
    "Couldn't open the billing portal because the browser blocked the pop-up. Allow pop-ups for this site, then try again.",
  billing_unavailable: "Couldn't reach billing. Try again in a few minutes.",
  billing_checkout_unavailable:
    "Couldn't open checkout. Try again in a few minutes.",
  billing_checkout_already_completed:
    "This checkout is already complete. Check your current plan in billing settings.",
  billing_checkout_rate_limited:
    "Too many checkout attempts. Wait a few minutes, then try again.",
  billing_catalog_plan_not_for_sale:
    "This plan isn't available for purchase. Choose another plan.",
  billing_upgrade_not_permitted:
    "Your organization role can't upgrade the plan. Ask an organization owner to upgrade.",
  billing_admin_upgrade_refused:
    "Only an organization owner can change billing. Ask an owner to make this change.",
  billing_plan_change_requires_subscription:
    "Changing plans requires an active subscription. Start a subscription first.",
  billing_plan_change_requires_support:
    "Moving between billing models requires support. Contact support to switch plans.",
  billing_plan_change_use_scheduled:
    "This plan change can only take effect at the end of the billing period. Schedule it for then.",
  billing_plan_change_scheduled:
    "A plan change is already scheduled. Review or cancel it in billing settings.",
  billing_plan_change_cancel_scheduled:
    "This subscription is scheduled to cancel. Refresh the page or manage billing to update it.",
  billing_plan_change_stale_plan:
    "Plan details are out of date. Refresh the page and try again.",
  billing_plan_change_pending:
    "Another plan change is in progress. Wait for it to finish, then try again.",
  billing_plan_change_payment_checking:
    "Your previous payment is still being verified. Check back soon to change your plan.",
  billing_plan_change_noop:
    "Your organization is already on this plan. Choose a different plan to make a change.",
  billing_limit_reached:
    "Your organization reached its billing limit. Contact support to raise it.",
  billing_feature_not_included:
    "Your current plan doesn't include this feature. Upgrade your plan to use it.",
  billing_topup_cap_reached:
    "You reached the credit top-up limit. Try again after the limit resets or contact support.",
};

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
    const approvedBillingErrorMessage =
      organizationGroupOnlyEvent &&
      typeof eventProperties.error_code === "string"
        ? APPROVED_BILLING_ERROR_MESSAGES[eventProperties.error_code]
        : undefined;
    posthog.capture(event, {
      ...eventProperties,
      ...(approvedBillingErrorMessage
        ? { error_message: approvedBillingErrorMessage }
        : {}),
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
