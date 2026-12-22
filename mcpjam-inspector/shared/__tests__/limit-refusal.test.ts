import { describe, expect, it } from "vitest";
import {
  formatBillingRequestNotice,
  buildLimitCopyMessage,
  formatWaitDuration,
  isByokEligible,
  resolveLimitPresentation,
  type LimitRefusal,
} from "../limit-refusal";

const CREDITS_REFUSAL: LimitRefusal = {
  version: 2,
  code: "credits_exhausted",
  category: "credits",
  title: "Not enough credits",
  summary: "Your organization has 40 credits left and needs 90 for this run.",
  facts: { available: 40, needed: 90, unit: "credits" },
  recovery: {
    version: 2,
    primaryAction: "buy_credits",
    actor: "owner_or_admin",
    targetUrl: "/organization/billing",
  },
};

describe("resolveLimitPresentation", () => {
  it("routes Free Owner to Upgrade to Pro + See plans outside Playground, and BYOK in Playground", () => {
    const evalRes = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "free",
      role: "owner",
      activity: "evaluate",
      topUpEligible: false,
    });
    expect(evalRes.primaryMove?.action).toBe("upgrade_plan");
    expect(evalRes.primaryMove?.label).toBe("Upgrade to Pro");
    expect(evalRes.secondaryMove?.action).toBe("see_plans");

    const pgRes = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "free",
      role: "owner",
      activity: "playground",
      topUpEligible: false,
    });
    expect(pgRes.primaryMove?.action).toBe("upgrade_plan");
    expect(pgRes.secondaryMove?.action).toBe("use_byok");
  });

  it("shows BYOK ONLY in Playground (hidden on Evaluate, Swarms, Insights, Guests)", () => {
    expect(
      isByokEligible({ plan: "free", role: "owner", activity: "playground" }),
    ).toBe(true);
    expect(
      isByokEligible({ plan: "team", role: "member", activity: "playground" }),
    ).toBe(true);
    expect(
      isByokEligible({ plan: "team", role: "member", activity: "evaluate" }),
    ).toBe(false);
    expect(
      isByokEligible({ plan: "team", role: "member", activity: "swarms" }),
    ).toBe(false);
    expect(
      isByokEligible({ plan: "guest", role: "guest", activity: "playground" }),
    ).toBe(false);
  });

  it("keeps Upgrade to Team primary when paired with Buy credits for Pro Owner, with quiet auto-reload link on repeat", () => {
    const res = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "pro",
      role: "owner",
      activity: "evaluate",
      topUpEligible: true,
      autoReloadOffOnRepeatCycle: true,
    });
    expect(res.primaryMove?.action).toBe("upgrade_plan");
    expect(res.primaryMove?.label).toBe("Upgrade to Team");
    expect(res.secondaryMove?.action).toBe("buy_credits");
    expect(res.tertiaryLink?.action).toBe("turn_on_auto_reload");
  });

  it("gives Team Owner Buy credits + Turn on auto-reload when auto-reload is off", () => {
    const res = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "team",
      role: "owner",
      activity: "swarms",
      topUpEligible: true,
      autoReloadOff: true,
    });
    expect(res.primaryMove?.action).toBe("buy_credits");
    expect(res.secondaryMove?.action).toBe("turn_on_auto_reload");
  });

  it("gives Paid Member Request credits + Copy message outside Playground, and BYOK in Playground", () => {
    const swarmRes = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "team",
      role: "member",
      activity: "swarms",
    });
    expect(swarmRes.primaryMove?.action).toBe("ask_owner");
    expect(swarmRes.secondaryMove?.action).toBe("copy_message");

    const pgRes = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "team",
      role: "member",
      activity: "playground",
    });
    expect(pgRes.primaryMove?.action).toBe("ask_owner");
    expect(pgRes.secondaryMove?.action).toBe("use_byok");
  });

  it("keeps auto_topup_declined simple with single Update card CTA for managers", () => {
    const declined: LimitRefusal = {
      ...CREDITS_REFUSAL,
      code: "auto_topup_declined",
      title: "Auto-reload is paused",
      summary: "Your card was declined. Update your payment method to resume.",
    };
    const res = resolveLimitPresentation(declined, {
      plan: "pro",
      role: "owner",
      activity: "playground",
      topUpEligible: true,
    });
    expect(res.tone).toBe("error");
    expect(res.primaryMove?.action).toBe("update_card");
    expect(res.secondaryMove).toBeNull();
  });

  it("suppresses modal dialog when proactive 0-credit popover already fired, except for mid-run stops or shortfalls", () => {
    const zeroBalance: LimitRefusal = {
      ...CREDITS_REFUSAL,
      facts: { available: 0, needed: 10 },
    };
    expect(
      resolveLimitPresentation(zeroBalance, {
        plan: "free",
        role: "owner",
        activity: "playground",
        proactiveZeroCreditShown: true,
      }).suppressDialog,
    ).toBe(true);

    expect(
      resolveLimitPresentation(zeroBalance, {
        plan: "free",
        role: "owner",
        activity: "playground",
        proactiveZeroCreditShown: true,
        isMidRunStop: true,
      }).suppressDialog,
    ).toBe(false);

    expect(
      resolveLimitPresentation(CREDITS_REFUSAL, {
        plan: "pro",
        role: "owner",
        activity: "evaluate",
        proactiveZeroCreditShown: true,
      }).suppressDialog,
    ).toBe(false);
  });

  it("never offers paid CTAs for platform_capacity (BA-104) and passes retryAfterMs", () => {
    const platform429: LimitRefusal = {
      version: 2,
      code: "mcpjam_rate_limit",
      category: "platform_capacity",
      title: "Couldn't reach the model right now",
      summary: "Too many requests. Try again in 45s.",
      facts: { retryAfterMs: 45_000 },
      recovery: {
        version: 2,
        primaryAction: "retry_after_wait",
        actor: "time",
      },
    };
    const res = resolveLimitPresentation(platform429, {
      plan: "pro",
      role: "owner",
      activity: "playground",
      topUpEligible: true,
    });
    expect(res.primaryMove?.action).toBe("retry_after_wait");
    expect(res.secondaryMove).toBeNull();
    expect(res.retryAfterMs).toBe(45_000);
  });

  it("formats wait durations cleanly", () => {
    expect(formatWaitDuration(45_000)).toBe("45s");
    expect(formatWaitDuration(120_000)).toBe("2m");
    expect(formatWaitDuration(7_200_000)).toBe("2h");
  });

  it("preserves org-specific recovery URLs and falls back to registered billing/plans routes", () => {
    const declinedWithUrl: LimitRefusal = {
      version: 2,
      code: "auto_topup_declined",
      category: "credits",
      title: "Card declined",
      summary: "Update your card to continue.",
      recovery: {
        version: 2,
        primaryAction: "update_card",
        actor: "owner_or_admin",
        targetUrl: "https://app.mcpjam.com/organizations/org_123/billing",
      },
    };
    const withUrl = resolveLimitPresentation(declinedWithUrl, {
      plan: "pro",
      role: "owner",
      activity: "evaluate",
    });
    expect(withUrl.primaryMove?.url).toBe(
      "https://app.mcpjam.com/organizations/org_123/billing",
    );

    const declinedNoUrl: LimitRefusal = {
      ...declinedWithUrl,
      recovery: {
        version: 2,
        primaryAction: "update_card",
        actor: "owner_or_admin",
      },
    };
    const fallbackNoOrg = resolveLimitPresentation(declinedNoUrl, {
      plan: "pro",
      role: "owner",
      activity: "evaluate",
    });
    expect(fallbackNoOrg.primaryMove?.url).toBe("/billing");

    const fallbackWithOrg = resolveLimitPresentation(declinedNoUrl, {
      plan: "pro",
      role: "owner",
      activity: "evaluate",
      organizationId: "org_456",
    });
    expect(fallbackWithOrg.primaryMove?.url).toBe(
      "/organizations/org_456/billing",
    );

    const freeEval = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "free",
      role: "owner",
      activity: "evaluate",
    });
    expect(freeEval.secondaryMove?.url).toBe("/upgrade");

    const freeEvalWithOrg = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "free",
      role: "owner",
      activity: "evaluate",
      organizationId: "org_456",
    });
    expect(freeEvalWithOrg.secondaryMove?.url).toBe(
      "/organizations/org_456/plans",
    );
  });

  it("strips backend-supplied use_byok actions on plan_limit refusals outside Playground", () => {
    const planLimitWithByok: LimitRefusal = {
      version: 2,
      code: "generation_rate_limited",
      category: "plan_limit",
      title: "Daily generation limit reached",
      summary: "Upgrade your plan for higher daily limits.",
      recovery: {
        version: 2,
        primaryAction: "use_byok",
        secondaryAction: "use_byok",
        actor: "owner_or_admin",
      },
    };
    const evalOwner = resolveLimitPresentation(planLimitWithByok, {
      plan: "free",
      role: "owner",
      activity: "evaluate",
    });
    expect(evalOwner.primaryMove?.action).toBe("upgrade_plan");
    expect(evalOwner.secondaryMove?.action).toBe("see_plans");

    const evalMember = resolveLimitPresentation(planLimitWithByok, {
      plan: "free",
      role: "member",
      activity: "evaluate",
    });
    expect(evalMember.primaryMove?.action).toBe("ask_owner");
    expect(evalMember.secondaryMove?.action).toBe("copy_message");

    const playgroundOwner = resolveLimitPresentation(planLimitWithByok, {
      plan: "free",
      role: "owner",
      activity: "playground",
    });
    expect(playgroundOwner.primaryMove?.action).toBe("use_byok");
  });

  it("maps Free members to Request upgrade (never Request credits) and appends the email notice", () => {
    const res = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "free",
      role: "member",
      activity: "evaluate",
    });
    expect(res.primaryMove?.action).toBe("ask_owner");
    expect(res.primaryMove?.label).toBe("Request upgrade");
    expect(res.secondaryMove?.action).toBe("copy_message");
    expect(res.whatHappened).toContain(
      formatBillingRequestNotice("Request upgrade"),
    );
  });

  it("handles Enterprise owners and members across credits, plan_limit, and spend_budget", () => {
    const entOwner = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "enterprise",
      role: "owner",
      activity: "swarms",
    });
    expect(entOwner.primaryMove?.action).toBe("contact_support");
    expect(entOwner.secondaryMove?.action).toBe("view_usage");

    const entMember = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "enterprise",
      role: "member",
      activity: "swarms",
    });
    expect(entMember.primaryMove?.action).toBe("ask_owner");
    expect(entMember.primaryMove?.label).toBe("Request credits");
    expect(entMember.secondaryMove?.action).toBe("copy_message");
    expect(entMember.whatHappened).toContain(
      formatBillingRequestNotice("Request credits"),
    );
  });

  it("keeps P2 headline as Auto-reload is paused and keeps spend_budget distinct from Out of MCPJam credits", () => {
    const declined = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "auto_topup_declined",
        title: "Out of MCPJam credits",
      },
      { plan: "pro", role: "owner", activity: "playground" },
    );
    expect(declined.title).toBe("Auto-reload is paused");
    expect(declined.primaryMove?.label).toBe("Update card");
    expect(declined.secondaryMove).toBeNull();

    const spendCap = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "ORGANIZATION_SPEND_BUDGET_REACHED",
        category: "spend_budget",
        title: "Out of MCPJam credits",
      },
      { plan: "enterprise", role: "owner", activity: "evaluate" },
    );
    expect(spendCap.title).toBe("Organization spend limit reached");
    expect(spendCap.primaryMove?.action).toBe("contact_support");
    expect(spendCap.secondaryMove?.action).toBe("view_usage");

    const spendCapMember = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "ORGANIZATION_SPEND_BUDGET_REACHED",
        category: "spend_budget",
        title: "Organization spend limit reached",
      },
      { plan: "pro", role: "member", activity: "evaluate" },
    );
    expect(spendCapMember.primaryMove?.label).toBe("Ask to update");
    expect(spendCapMember.secondaryMove?.label).toBe("Copy message");
    expect(spendCapMember.whatHappened).toContain(
      formatBillingRequestNotice("Ask to update"),
    );

    const spendCapGuest = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "ORGANIZATION_SPEND_BUDGET_REACHED",
        category: "spend_budget",
        title: "Organization spend limit reached",
      },
      { plan: "guest", role: "guest", activity: "evaluate" },
    );
    expect(spendCapGuest.primaryMove).toBeNull();
    expect(spendCapGuest.secondaryMove).toBeNull();

    const declinedMember = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "auto_topup_declined",
        title: "Auto-reload is paused",
      },
      { plan: "pro", role: "member", activity: "evaluate" },
    );
    expect(declinedMember.primaryMove?.label).toBe("Ask to update card");
    expect(declinedMember.secondaryMove?.label).toBe("Copy message");
    expect(declinedMember.whatHappened).toContain(
      "Your organization's card was declined",
    );
    expect(declinedMember.whatHappened).toContain(
      formatBillingRequestNotice("Ask to update card"),
    );
  });

  it("strips API key mentions when no Use own API key button is shown and uses daily reset wording on Free", () => {
    const pgRefusal: LimitRefusal = {
      ...CREDITS_REFUSAL,
      summary:
        "You've used all your MCPJam credits for this billing period. Adding your own API key covers model calls in Playground, not hosted runs.",
    };
    const guest = resolveLimitPresentation(pgRefusal, {
      plan: "guest",
      role: "guest",
      activity: "playground",
    });
    expect(guest.whatHappened).not.toContain("API key");

    const proOwner = resolveLimitPresentation(pgRefusal, {
      plan: "pro",
      role: "owner",
      activity: "playground",
      topUpEligible: true,
    });
    expect(proOwner.whatHappened).not.toContain("API key");

    const freeOwner = resolveLimitPresentation(pgRefusal, {
      plan: "free",
      role: "owner",
      activity: "evaluate",
    });
    expect(freeOwner.whatHappened).not.toContain("billing period");
    expect(freeOwner.whatHappened).toContain("Free credits reset daily");
    expect(freeOwner.whatHappened).not.toContain("API key");

    const evalMidRunFreeOwner = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        summary:
          "8 of 12 runs finished and were saved. The other 4 stopped because your organization ran out of MCPJam credits.",
        facts: { used: 8, cap: 12, unit: "runs" },
      },
      {
        plan: "free",
        role: "owner",
        activity: "evaluate",
      },
    );
    expect(evalMidRunFreeOwner.whatHappened).toBe(
      "8 of 12 runs finished and were saved. The other 4 stopped because your organization ran out of today's free MCPJam credits, which reset daily.",
    );
  });

  it("builds scenario-specific Copy message strings", () => {
    expect(buildLimitCopyMessage(CREDITS_REFUSAL, { plan: "free" })).toContain(
      "upgrade our plan to Pro",
    );
    expect(buildLimitCopyMessage(CREDITS_REFUSAL, { plan: "pro" })).toContain(
      "add credits or update our plan",
    );
    const analysisRefusal: LimitRefusal = {
      version: 2,
      code: "ai_analysis_quota_exceeded",
      category: "plan_limit",
      title: "Daily AI analysis limit reached",
      summary:
        "Automatic AI analysis reached today's limit (12/day on Free, 50/day on Pro); resets daily. Manual analysis is still available.",
      recovery: {
        version: 2,
        primaryAction: "upgrade_plan",
        secondaryAction: "see_plans",
        actor: "owner_or_admin",
      },
    };
    expect(buildLimitCopyMessage(analysisRefusal, { plan: "free" })).toContain(
      "12 automatic AI analyses on the Free plan",
    );
    const proAnalysisCopy = buildLimitCopyMessage(analysisRefusal, {
      plan: "pro",
    });
    expect(proAnalysisCopy).not.toMatch(/Free|upgrade/i);
    expect(proAnalysisCopy).toContain("50 automatic AI analyses");
    expect(proAnalysisCopy).toContain("Manual analysis is still available");

    for (const plan of ["pro", "team", "enterprise"] as const) {
      for (const role of ["owner", "member"] as const) {
        const res = resolveLimitPresentation(analysisRefusal, {
          plan,
          role,
          activity: "evaluate",
        });
        expect(res.primaryMove).toBeNull();
        expect(res.secondaryMove).toBeNull();
        expect(res.whatHappened).toContain("50/day");
        expect(res.whatHappened).toContain("resets daily");
        expect(res.whatHappened).toContain("Manual analysis is still available");
        expect(res.whatHappened).not.toMatch(/Free|upgrade/i);
      }
    }

    const voiceBudgetRefusal: LimitRefusal = {
      version: 2,
      code: "voice_budget_exhausted",
      category: "credits",
      title: "Out of MCPJam credits",
      summary: "You've used today's voice budget. Try again in 1h.",
      facts: { retryAfterMs: 3_600_000 },
      recovery: {
        version: 2,
        primaryAction: "buy_credits",
        secondaryAction: "upgrade_plan",
        actor: "owner_or_admin",
      },
    };
    const voiceMember = resolveLimitPresentation(voiceBudgetRefusal, {
      plan: "free",
      role: "member",
      activity: "playground",
    });
    expect(voiceMember.whatHappened).toContain("today's voice budget");
    expect(voiceMember.whatHappened).toContain("Try again in 1h");
    expect(voiceMember.whatHappened).not.toContain("today's free MCPJam credits");
    expect(

      buildLimitCopyMessage({
        ...CREDITS_REFUSAL,
        code: "auto_topup_declined",
      }),
    ).toContain("auto-reload card was declined");
    expect(
      buildLimitCopyMessage({
        ...CREDITS_REFUSAL,
        category: "spend_budget",
      }),
    ).not.toContain("spend cap");
  });

  it("renders exact approved member copy, Team Enterprise sales link, and Enterprise Playground BYOK", () => {
    const exhaustedCredits: LimitRefusal = {
      ...CREDITS_REFUSAL,
      summary: "You are out of MCPJam credits.",
      facts: { available: 0 },
    };
    const p1FreeMember = resolveLimitPresentation(exhaustedCredits, {
      plan: "free",
      role: "member",
      activity: "playground",
    });
    expect(p1FreeMember.whatHappened).toBe(
      "You've used today's free MCPJam credits, and they reset daily. Adding your own API key covers model calls in Playground. Or, requesting an upgrade emails whoever manages billing.",
    );

    const p1PaidMember = resolveLimitPresentation(exhaustedCredits, {
      plan: "pro",
      role: "member",
      activity: "playground",
    });
    expect(p1PaidMember.whatHappened).toBe(
      "You've used this month's MCPJam credits. Adding your own API key covers model calls in Playground. Or, requesting credits emails whoever manages billing.",
    );

    const shortfallMember = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "team",
      role: "member",
      activity: "playground",
    });
    expect(shortfallMember.whatHappened).toContain("40 credits left");
    expect(shortfallMember.whatHappened).not.toContain(
      "used this month's MCPJam credits",
    );

    const p2PgMember = resolveLimitPresentation(
      { ...CREDITS_REFUSAL, code: "auto_topup_declined" },
      { plan: "pro", role: "member", activity: "playground" },
    );
    expect(p2PgMember.whatHappened).toBe(
      "Your organization's card was declined, so automatic refills are paused. Adding your own API key covers model calls in Playground. Or, asking to update the card emails whoever manages billing.",
    );

    const p2EvalMember = resolveLimitPresentation(
      { ...CREDITS_REFUSAL, code: "auto_topup_declined" },
      { plan: "pro", role: "member", activity: "evaluate" },
    );
    expect(p2EvalMember.whatHappened).toBe(
      "Your organization's card was declined, so automatic refills are paused. Asking to update the card emails whoever manages billing.",
    );

    const e1aFreeMember = resolveLimitPresentation(exhaustedCredits, {
      plan: "free",
      role: "member",
      activity: "evaluate",
    });
    expect(e1aFreeMember.whatHappened).toBe(
      "You've used today's free MCPJam credits, and they reset daily. Requesting an upgrade emails whoever manages billing.",
    );

    const e2bFreeMember = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "generation_rate_limited",
        category: "plan_limit",
        title: "Daily generation limit reached",
      },
      { plan: "free", role: "member", activity: "evaluate" },
    );
    expect(e2bFreeMember.whatHappened).toBe(
      "You've used today's 50 free test-case generations, and they reset daily. Pro has unlimited generations. Requesting an upgrade emails whoever manages billing.",
    );

    const e3FreeMember = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "ai_analysis_quota_exceeded",
        category: "plan_limit",
        title: "Daily AI analysis limit reached",
      },
      { plan: "free", role: "member", activity: "insights" },
    );
    expect(e3FreeMember.whatHappened).toBe(
      "Automatic AI analysis was skipped because your organization reached today's 12 free automatic analyses, which reset daily. Manual analysis is still available, and Pro raises the automatic limit to 50 per day. Requesting an upgrade emails whoever manages billing.",
    );

    const s1aRefusal: LimitRefusal = {
      ...CREDITS_REFUSAL,
      facts: { used: 6, cap: 10, unit: "sessions" },
    };
    const s1aFreeMember = resolveLimitPresentation(s1aRefusal, {
      plan: "free",
      role: "member",
      activity: "swarms",
    });
    expect(s1aFreeMember.whatHappened).toBe(
      "6 of 10 sessions finished and were saved. The other 4 stopped because your organization ran out of today's free MCPJam credits, which reset daily. Requesting an upgrade emails whoever manages billing.",
    );

    const s1aPaidMember = resolveLimitPresentation(s1aRefusal, {
      plan: "pro",
      role: "member",
      activity: "swarms",
    });
    expect(s1aPaidMember.whatHappened).toBe(
      "6 of 10 sessions finished and were saved. The other 4 stopped because your organization ran out of MCPJam credits. Requesting credits emails whoever manages billing.",
    );

    const s2FreeMember = resolveLimitPresentation(
      {
        ...CREDITS_REFUSAL,
        code: "native_harness_trial_exhausted",
        category: "plan_limit",
        title: "Native harness trial finished",
        recovery: {
          version: 2,
          primaryAction: "upgrade_plan",
          secondaryAction: "switch_harness",
          actor: "owner_or_admin",
        },
      },
      { plan: "free", role: "member", activity: "swarms" },
    );
    expect(s2FreeMember.whatHappened).toBe(
      "This organization has used its free native harness runs. You can keep going on the MCPJam harness. Or, requesting an upgrade emails whoever manages billing.",
    );

    const teamAutoReloadOn = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "team",
      role: "owner",
      activity: "evaluate",
      autoReloadOff: false,
      topUpEligible: true,
    });
    expect(teamAutoReloadOn.tertiaryLink?.label).toBe(
      "Contact sales for Enterprise",
    );
    expect(teamAutoReloadOn.tertiaryLink?.url).toBe(
      "https://www.mcpjam.com/contact",
    );

    const entPlayground = resolveLimitPresentation(CREDITS_REFUSAL, {
      plan: "enterprise",
      role: "owner",
      activity: "playground",
    });
    expect(entPlayground.primaryMove?.action).toBe("contact_support");
    expect(entPlayground.secondaryMove?.action).toBe("use_byok");
  });
});
