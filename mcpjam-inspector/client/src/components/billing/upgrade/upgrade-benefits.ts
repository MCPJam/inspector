import type {
  PlanCatalog,
  PlanCatalogEntry,
} from "@/hooks/useOrganizationBilling";

export type UpgradeBenefit = { key: string; title: string; body: string };

const TIER_ORDER = ["free", "pro", "team"] as const;

const FEATURE_VALUE: Record<string, string> = {
  playground: "Call MCP tools and inspect every request and response.",
  oauth_debugger: "Step through OAuth to see exactly where sign-in breaks.",
  evals: "Score responses against expected outputs to catch regressions.",
  user_testing: "Run acceptance flows against your server before you ship.",
  swarm: "Test with simulated users across personas, goals and clients.",
  cicd: "Run evals on every pull request before a change ships.",
  sso: "Members sign in through your company's identity provider.",
  audit_log: "See who changed what across your organization.",
};

const SUPPORT_VALUE: Record<string, string> = {
  email: "Email the MCPJam team when you're stuck.",
  priority: "Your requests go to the front of the queue.",
  dedicated: "A named contact for your organization.",
};

const number = (n: number) => n.toLocaleString("en-US");
const capitalize = (s: string) => `${s[0]?.toUpperCase()}${s.slice(1)}`;

function monthlyCredits(entry: PlanCatalogEntry | undefined) {
  const credits = entry?.includedCredits;
  return credits?.model === "monthly_ledger" && "flat" in credits
    ? credits.flat
    : null;
}

/** The plan the checklist is measured against: the org's lower plan, else the tier below. */
export function upgradeBase(
  catalog: PlanCatalog,
  tier: "pro" | "team",
  currentPlan: string | undefined,
): PlanCatalogEntry | undefined {
  const rank = (plan: string | undefined) =>
    TIER_ORDER.indexOf(plan as (typeof TIER_ORDER)[number]);
  const below = TIER_ORDER[rank(tier) - 1];
  const plan =
    rank(currentPlan) >= 0 && rank(currentPlan) < rank(tier)
      ? currentPlan
      : below;
  return catalog.plans[plan as keyof PlanCatalog["plans"]];
}

/**
 * What the upgrade adds over `base`, each as a short title and the value it
 * brings. Without a base, every included feature is listed.
 */
export function buildUpgradeBenefits(
  entry: PlanCatalogEntry,
  base: PlanCatalogEntry | undefined,
): UpgradeBenefit[] {
  const items: UpgradeBenefit[] = [];
  const credits = monthlyCredits(entry);
  if (base && credits !== null) {
    const baseCredits = monthlyCredits(base);
    const multiple =
      baseCredits && credits > baseCredits ? credits / baseCredits : null;
    items.push({
      key: "credits",
      title: `${number(credits)} credits every month`,
      body: multiple
        ? `${number(multiple)}× ${base.displayName}, for hosted models and MCPJam usage across your organization.`
        : "Covers hosted models and MCPJam usage for everyone in your organization.",
    });
  }
  const cap = entry.rollover?.capCredits;
  if (base && cap && cap !== base.rollover?.capCredits) {
    items.push({
      key: "rollover",
      title: "Unused credits roll over",
      body: `Carry up to ${number(cap)} credits into the next month.`,
    });
  }
  const topUp = entry.topUp;
  if (base && topUp?.eligible) {
    const baseRate = base.topUp?.eligible ? base.topUp.centsPerCredit : null;
    if (baseRate === null) {
      items.push({
        key: "top_up",
        title: "Top up any time",
        body: "Buy extra credits when you need more. They never expire.",
      });
    } else if (topUp.centsPerCredit < baseRate) {
      const saving = Math.round((1 - topUp.centsPerCredit / baseRate) * 100);
      items.push({
        key: "top_up",
        title: "Cheaper top-ups",
        body: `Extra credits cost ${saving}% less than on ${base.displayName}.`,
      });
    }
  }
  for (const feature of entry.display?.features ?? []) {
    if (!feature.included || feature.key === "support") continue;
    const before = base?.display?.features.find((f) => f.key === feature.key);
    if (base && before?.included && before.detail === feature.detail) continue;
    if (feature.key === "trace_history") {
      items.push({
        key: feature.key,
        title:
          feature.detail === "Unlimited"
            ? "Unlimited trace history"
            : `${feature.label}: ${feature.detail ?? ""}`,
        body: "Go back to any request trace when you debug a failure.",
      });
      continue;
    }
    items.push({
      key: feature.key,
      title: feature.label,
      body: feature.detail ?? FEATURE_VALUE[feature.key] ?? "",
    });
  }
  const support = entry.display?.support;
  if (support && support !== base?.display?.support && SUPPORT_VALUE[support]) {
    items.push({
      key: "support",
      title: `${capitalize(support)} support`,
      body: SUPPORT_VALUE[support],
    });
  }
  return items;
}
