import type { BillingInterval } from "@/hooks/useOrganizationBilling";

export type UpgradeTier = "pro" | "team";

export interface UpgradeParams {
  tier: UpgradeTier;
  /** Null when the link names no interval: /upgrade picks the org's own. */
  interval: BillingInterval | null;
  /** Which "Upgrade to X" entry point sent the user here, for analytics. */
  source: string;
  /**
   * Set on Stripe's return after a successful payment: `done=1` from
   * checkout, `plan_checkout=success` from the billing portal's confirm.
   */
  returned: boolean;
}

const SOURCE_PATTERN = /^[a-z0-9_]{1,40}$/;

export function readUpgradeParams(search: URLSearchParams): UpgradeParams {
  const source = search.get("source") ?? "";
  return {
    tier: search.get("plan") === "team" ? "team" : "pro",
    interval: readInterval(search.get("interval")),
    source: SOURCE_PATTERN.test(source) ? source : "direct",
    returned:
      search.get("done") === "1" || search.get("plan_checkout") === "success",
  };
}

function readInterval(value: string | null): BillingInterval | null {
  return value === "annual" || value === "monthly" ? value : null;
}

/**
 * The interval /upgrade opens on when the link names none: the one a paying
 * org already pays, then the saved choice, then monthly.
 */
export function defaultUpgradeInterval(
  requested: BillingInterval | null,
  paidInterval: BillingInterval | null | undefined,
  preferredInterval: BillingInterval = "monthly",
): BillingInterval {
  return requested ?? paidInterval ?? preferredInterval;
}

export function buildUpgradeSearch(
  params: Pick<UpgradeParams, "tier" | "source"> & {
    interval?: BillingInterval | null;
    returned?: boolean;
  },
): string {
  const search = new URLSearchParams({ plan: params.tier });
  if (params.interval) search.set("interval", params.interval);
  search.set("source", params.source);
  if (params.returned) search.set("done", "1");
  return `?${search.toString()}`;
}

/** The tier `/upgrade` sells for a plan, or null when Billing must handle it. */
export function upgradeTierFor(
  plan: string | null | undefined,
): UpgradeTier | null {
  return plan === "pro" || plan === "team" ? plan : null;
}

const TIER_RANK: Record<string, number> = { free: 0, pro: 1, team: 2 };

/**
 * A change a paying org can buy now on /upgrade: a higher tier, or monthly
 * to annual. Anything else is scheduled for renewal from Billing.
 */
export function isInstantUpgrade(
  from: { plan: string; interval: BillingInterval | null },
  tier: UpgradeTier,
  interval: BillingInterval,
): boolean {
  if (from.interval === "annual" && interval === "monthly") return false;
  const rank = TIER_RANK[from.plan] ?? Number.POSITIVE_INFINITY;
  if (TIER_RANK[tier] > rank) return true;
  return (
    from.plan === tier && from.interval === "monthly" && interval === "annual"
  );
}

/** Where "Go back" lands after paying: an in-app path, never another origin. */
export function readReturnTo(search: URLSearchParams): string | null {
  const value = search.get("return");
  return value &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\")
    ? value
    : null;
}

/** Keeps the org and return path when /upgrade rewrites its own query. */
export function carryUpgradeContext(
  from: URLSearchParams,
  to: URLSearchParams,
): URLSearchParams {
  const org = from.get("org");
  const returnTo = readReturnTo(from);
  if (org) to.set("org", org);
  if (returnTo) to.set("return", returnTo);
  return to;
}

/** The one link every "Upgrade to X" entry point opens. */
export function buildUpgradeHref(args: {
  tier: UpgradeTier;
  /** Omit when the button has no interval picker. */
  interval?: BillingInterval;
  source: string;
  organizationId?: string | null;
  returnTo?: string | null;
}): string {
  const search = new URLSearchParams(buildUpgradeSearch(args));
  if (args.organizationId) search.set("org", args.organizationId);
  if (args.returnTo) search.set("return", args.returnTo);
  return `/upgrade?${search.toString()}`;
}
