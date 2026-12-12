import { describe, expect, it } from "vitest";
import type { PlanCatalogEntry } from "@/hooks/useOrganizationBilling";
import { buildUpgradeBenefits } from "../upgrade-benefits";

const plan = (overrides: Partial<PlanCatalogEntry>) =>
  ({
    plan: "pro",
    displayName: "Pro",
    display: { support: "community", features: [] },
    ...overrides,
  }) as PlanCatalogEntry;

const free = plan({
  plan: "free",
  displayName: "Free",
  includedCredits: { model: "daily_bucket", dailyCredits: 200 },
  topUp: { centsPerCredit: 1, monthlyCapCredits: 0, eligible: false },
  display: {
    support: "community",
    features: [
      { key: "evals", label: "Evals", included: true },
      {
        key: "trace_history",
        label: "Trace history",
        included: true,
        detail: "View the last 30 days",
      },
      { key: "sso", label: "SSO", included: false },
    ],
  },
});

const pro = plan({
  includedCredits: { model: "monthly_ledger", flat: 5_000 },
  rollover: { capMultiplier: 2, capCredits: 10_000 },
  topUp: { centsPerCredit: 1, monthlyCapCredits: null, eligible: true },
  display: {
    support: "email",
    features: [
      { key: "evals", label: "Evals", included: true },
      {
        key: "trace_history",
        label: "Trace history",
        included: true,
        detail: "Unlimited",
      },
      { key: "sso", label: "SSO", included: false },
    ],
  },
});

describe("buildUpgradeBenefits", () => {
  it("lists only what the upgrade adds, each with its value", () => {
    expect(buildUpgradeBenefits(pro, free)).toEqual([
      expect.objectContaining({ title: "5,000 credits every month" }),
      {
        key: "rollover",
        title: "Unused credits roll over",
        body: "Carry up to 10,000 credits into the next month.",
      },
      expect.objectContaining({ title: "Top up any time" }),
      expect.objectContaining({ title: "Unlimited trace history" }),
      {
        key: "support",
        title: "Email support",
        body: "Email the MCPJam team when you're stuck.",
      },
    ]);
  });

  it("compares credits and top-up price with the plan below", () => {
    const team = plan({
      plan: "team",
      displayName: "Team",
      includedCredits: { model: "monthly_ledger", flat: 50_000 },
      rollover: { capMultiplier: 2, capCredits: 100_000 },
      topUp: { centsPerCredit: 0.9, monthlyCapCredits: null, eligible: true },
      display: { ...pro.display!, support: "priority" },
    });
    const titles = buildUpgradeBenefits(team, pro);
    expect(titles[0]?.body).toMatch(/^10× Pro/);
    expect(titles.map((item) => item.title)).toEqual([
      "50,000 credits every month",
      "Unused credits roll over",
      "Cheaper top-ups",
      "Priority support",
    ]);
    expect(titles[2]?.body).toBe("Extra credits cost 10% less than on Pro.");
  });
});
