import { describe, expect, it } from "vitest";
import type { CreditRecovery } from "@mcpjam/sdk/contract";
import {
  creditRefusalOf,
  creditRefusalToast,
  describeCreditRefusal,
  type CreditRefusalViewer,
} from "../credit-refusal";

const recovery = (
  action: CreditRecovery["action"],
  extra: Partial<CreditRecovery> = {},
): CreditRecovery => ({
  version: 1,
  reason: "platform_fee_required",
  action,
  actor: "caller",
  ...extra,
});

const owner: CreditRefusalViewer = {
  canManageCredits: true,
  canManageBilling: true,
  autoReloadOn: false,
};
const admin: CreditRefusalViewer = { ...owner, canManageBilling: false };
const member: CreditRefusalViewer = {
  canManageCredits: false,
  canManageBilling: false,
  autoReloadOn: false,
};

describe("describeCreditRefusal", () => {
  it("offers Buy credits first and auto-reload beside it on a plan that can top up", () => {
    const copy = describeCreditRefusal(recovery("buy_credits"), owner);
    expect(copy.steps).toEqual(["buy_credits", "auto_reload"]);
    expect(copy).toMatchObject({
      headline: "Not enough credits to start this run",
      body: "Buy credits or turn on auto-reload, then start the run.",
    });
  });

  it("says on the run page that the run didn't start, and to run it again", () => {
    expect(
      describeCreditRefusal(recovery("buy_credits"), owner, "run"),
    ).toMatchObject({
      headline: "This run didn't start",
      body: "Your organization's credits couldn't pay its platform fee. Buy credits or turn on auto-reload, then run it again.",
    });
  });

  it("offers to manage auto-reload when it is already on", () => {
    const copy = describeCreditRefusal(recovery("buy_credits"), {
      ...owner,
      autoReloadOn: true,
    });
    expect(copy.steps).toEqual(["buy_credits", "auto_reload"]);
    expect(copy.autoReloadLabel).toBe("Manage auto-reload");
    expect(copy.body).toBe(
      "Auto-reload is on but didn't add enough. Buy credits, then start the run.",
    );
  });

  it("sends a member who can't buy credits to an owner or admin", () => {
    const copy = describeCreditRefusal(recovery("buy_credits"), member);
    expect(copy.steps).toEqual(["request_credits"]);
    expect(copy.body).toBe(
      "Ask an owner or admin to buy credits, then start the run.",
    );
  });

  it("offers Upgrade to Pro, never Buy credits, on Free", () => {
    const copy = describeCreditRefusal(
      recovery("upgrade_plan", { plan: "pro" }),
      owner,
    );
    expect(copy.steps).toEqual(["upgrade_plan"]);
    expect(copy.upgradePlanName).toBe("Pro");
    expect(copy.body).toBe(
      "Free plans can't buy credits. Upgrade to Pro, then start the run.",
    );
  });

  it("asks the owner to upgrade when the viewer can manage credits but not billing", () => {
    const copy = describeCreditRefusal(
      recovery("upgrade_plan", { plan: "pro" }),
      admin,
    );
    expect(copy.steps).toEqual(["request_upgrade"]);
    expect(copy.body).toBe(
      "Free plans can't buy credits. Ask an owner or admin to upgrade to Pro, then start the run.",
    );
  });

  it("points a spend budget at billing, not at buying credits", () => {
    expect(
      describeCreditRefusal(recovery("raise_budget"), owner),
    ).toMatchObject({
      headline: "Spend budget reached",
      body: "Raise the spend budget in Billing, then start the run.",
      steps: ["raise_budget"],
    });
    expect(
      describeCreditRefusal(recovery("raise_budget"), member, "run"),
    ).toMatchObject({
      headline: "This run didn't start",
      body: "It would go over your organization's spend budget. Ask an owner or admin to raise the spend budget, then run it again.",
    });
    expect(
      describeCreditRefusal(recovery("raise_budget"), member).steps,
    ).toEqual([]);
  });

  it.each([
    ["contact_support", ["contact_support"]],
    ["ask_admin", []],
    ["wait", []],
  ] as const)("maps %s without a purchase", (action, steps) => {
    const copy = describeCreditRefusal(recovery(action), owner);
    expect(copy.steps).toEqual(steps);
    expect(copy.steps).not.toContain("buy_credits");
  });

  it("says only what happened, with no step, when there is no recovery", () => {
    expect(describeCreditRefusal(undefined, owner)).toMatchObject({
      body: "Your organization's credits can't cover this run.",
      steps: [],
    });
    expect(describeCreditRefusal(undefined, owner, "run").body).toBe(
      "Your organization's credits couldn't pay its platform fee.",
    );
  });

  it.each([
    ["buy_credits", owner],
    ["buy_credits", member],
    ["upgrade_plan", owner],
    ["upgrade_plan", member],
    ["raise_budget", owner],
    ["contact_support", member],
    ["ask_admin", member],
    ["wait", owner],
  ] as const)(
    "never shows the code or offers a provider key (%s)",
    (action, viewer) => {
      const shown = JSON.stringify(
        describeCreditRefusal(recovery(action), viewer),
      );
      expect(shown).not.toContain("PLATFORM_FEE_REQUIRED");
      expect(shown).not.toMatch(/BYOK|add your (own )?key|use your own key/i);
    },
  );
});

describe("creditRefusalOf", () => {
  it("reads a fee refusal and its recovery off a launch error", () => {
    const error = Object.assign(new Error("Out of credits."), {
      reason: "PLATFORM_FEE_REQUIRED",
      recovery: recovery("upgrade_plan", { plan: "pro" }),
    });
    expect(creditRefusalOf(error)).toEqual({
      recovery: recovery("upgrade_plan", { plan: "pro" }),
    });
  });

  it("reads a spend budget refusal too", () => {
    const error = Object.assign(new Error("Budget."), {
      reason: "ORGANIZATION_SPEND_BUDGET_REACHED",
    });
    expect(creditRefusalOf(error)).toEqual({});
  });

  it("drops a malformed recovery and keeps the refusal", () => {
    const error = Object.assign(new Error("Out of credits."), {
      reason: "PLATFORM_FEE_REQUIRED",
      recovery: { action: "nonsense" },
    });
    expect(creditRefusalOf(error)).toEqual({});
  });

  it("ignores other refusals, including the iteration cap", () => {
    expect(
      creditRefusalOf(
        Object.assign(new Error("cap"), { reason: "billing_limit_reached" }),
      ),
    ).toBeNull();
    expect(creditRefusalOf(new Error("boom"))).toBeNull();
    expect(creditRefusalOf("PLATFORM_FEE_REQUIRED")).toBeNull();
  });
});

describe("creditRefusalToast", () => {
  const refused = (r?: CreditRecovery) =>
    Object.assign(new Error("Out of MCPJam credits."), {
      reason: "PLATFORM_FEE_REQUIRED",
      ...(r ? { recovery: r } : {}),
    });

  it("names the step and links its in-app page for the person who launched", () => {
    const toast = creditRefusalToast(
      refused(
        recovery("buy_credits", {
          url: "https://app.mcpjam.com/organizations/org-1/billing?topup=open",
        }),
      ),
    );
    expect(toast).toEqual({
      message:
        "Not enough credits to start this run. Buy credits or turn on auto-reload, then start the run.",
      action: {
        label: "Buy credits",
        path: "/organizations/org-1/billing?topup=open",
      },
    });
  });

  it("has no action when an owner or admin has to act", () => {
    const toast = creditRefusalToast(
      refused(
        recovery("upgrade_plan", { actor: "owner_or_admin", plan: "pro" }),
      ),
    );
    expect(toast?.action).toBeUndefined();
    expect(toast?.message).toMatch(/Ask an owner or admin to upgrade to Pro/);
  });

  it("is null for anything that isn't a credit refusal", () => {
    expect(creditRefusalToast(new Error("boom"))).toBeNull();
  });
});
