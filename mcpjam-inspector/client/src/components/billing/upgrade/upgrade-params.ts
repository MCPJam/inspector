import type { BillingInterval } from "@/hooks/useOrganizationBilling";

export type UpgradeTier = "pro" | "team";

export interface UpgradeParams {
  tier: UpgradeTier;
  interval: BillingInterval;
  /** Which "Upgrade to X" entry point sent the user here, for analytics. */
  source: string;
  /** Set on Stripe's return after a successful checkout. */
  returned: boolean;
}

const SOURCE_PATTERN = /^[a-z0-9_]{1,40}$/;

export function readUpgradeParams(search: URLSearchParams): UpgradeParams {
  const source = search.get("source") ?? "";
  return {
    tier: search.get("plan") === "team" ? "team" : "pro",
    interval: search.get("interval") === "monthly" ? "monthly" : "annual",
    source: SOURCE_PATTERN.test(source) ? source : "direct",
    returned: search.get("done") === "1",
  };
}

export function buildUpgradeSearch(
  params: Pick<UpgradeParams, "tier" | "interval" | "source"> & {
    returned?: boolean;
  },
): string {
  const search = new URLSearchParams({
    plan: params.tier,
    interval: params.interval,
    source: params.source,
  });
  if (params.returned) search.set("done", "1");
  return `?${search.toString()}`;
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
  interval: BillingInterval;
  source: string;
  organizationId?: string | null;
  returnTo?: string | null;
}): string {
  const search = new URLSearchParams(buildUpgradeSearch(args));
  if (args.organizationId) search.set("org", args.organizationId);
  if (args.returnTo) search.set("return", args.returnTo);
  return `/upgrade?${search.toString()}`;
}
