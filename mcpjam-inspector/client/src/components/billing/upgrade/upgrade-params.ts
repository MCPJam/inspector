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
    // Missing or unknown falls back to monthly, the smaller charge.
    interval: search.get("interval") === "annual" ? "annual" : "monthly",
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
