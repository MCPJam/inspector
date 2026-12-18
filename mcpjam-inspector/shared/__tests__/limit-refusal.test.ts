import { describe, expect, it } from "vitest";
import {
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
});
