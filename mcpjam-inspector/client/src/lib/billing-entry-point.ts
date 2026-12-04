import { buildOrganizationPath, useCurrentSearchParam } from "./app-navigation";

const PLANS_REFERRERS = [
  "sidebar_credits",
  "sidebar_pro_card",
  "credit_limit",
  "credit_topup",
  "usage_credits",
  "shared_settings_gate",
  "billing_page",
] as const;

type PlansReferrer = (typeof PLANS_REFERRERS)[number];

export type BillingEntryPoint =
  | PlansReferrer
  | "plans_page"
  | "pricing_deep_link"
  | "evals"
  | "native_harness";

export function buildPlansEntryPath(
  organizationId: string,
  entryPoint: PlansReferrer,
): string {
  return `${buildOrganizationPath(organizationId, "plans")}?billing_from=${entryPoint}`;
}

export function usePlansEntryPoint(): BillingEntryPoint {
  const referrer = useCurrentSearchParam("billing_from");
  return PLANS_REFERRERS.find((entry) => entry === referrer) ?? "plans_page";
}
