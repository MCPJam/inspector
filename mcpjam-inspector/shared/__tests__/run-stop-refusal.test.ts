import { describe, expect, it } from "vitest";
import {
  isCreditExhaustion,
  recoveryForStopCode,
  runStopRefusal,
} from "../credit-exhaustion.js";

const BUDGET_URL = "https://app.mcpjam.com/organizations/org_paid/budget";

const budgetBody = (recovery?: Record<string, unknown>) => ({
  ok: false,
  code: "spend_budget_reached",
  refusalReason: "budget_reached",
  error: "This organization's spend budget is reached.",
  retryAfter: 0,
  ...(recovery ? { recovery } : {}),
});

const lockBody = (recovery?: Record<string, unknown>) => ({
  ok: false,
  code: "user_rate_limit",
  refusalReason: "wallet_locked",
  error: "Out of MCPJam credits.",
  ...(recovery ? { recovery } : {}),
});

/** How the runner holds a refusal: the sentence and the raw body. */
const held = (body: { error: string }) => ({
  message: body.error,
  details: JSON.stringify(body),
});

describe("runStopRefusal — spend budget", () => {
  it("stops the run with the backend's raise-budget step and link", () => {
    const recovery = {
      version: 1,
      reason: "budget_reached",
      action: "raise_budget",
      actor: "owner_or_admin",
      url: BUDGET_URL,
      resetAt: 1_800_000_000_000,
    };
    expect(isCreditExhaustion(held(budgetBody(recovery)))).toBe(false);
    expect(runStopRefusal(held(budgetBody(recovery)))).toEqual({ recovery });
  });

  it("names the raise-budget step without a link when the envelope has none", () => {
    expect(runStopRefusal(held(budgetBody()))).toEqual({
      recovery: {
        version: 1,
        reason: "budget_reached",
        action: "raise_budget",
        actor: "owner_or_admin",
      },
    });
  });

  it("never carries a purchase step on a spend budget", () => {
    const buy = {
      version: 1,
      reason: "budget_reached",
      action: "buy_credits",
      actor: "caller",
      url: "https://app.mcpjam.com/organizations/org_paid/billing?topup=open",
    };
    const stop = runStopRefusal(held(budgetBody(buy)));
    expect(stop?.recovery?.action).toBe("raise_budget");
    expect(stop?.recovery).not.toHaveProperty("url");
  });

  it("reads a legacy code-only refusal", () => {
    expect(
      runStopRefusal("ORGANIZATION_SPEND_BUDGET_REACHED")?.recovery?.action,
    ).toBe("raise_budget");
  });
});

describe("runStopRefusal — locked wallet", () => {
  it("stops the run with contact support and no link", () => {
    expect(runStopRefusal(held(lockBody()))).toEqual({
      recovery: {
        version: 1,
        reason: "wallet_locked",
        action: "contact_support",
        actor: "support",
      },
    });
  });

  it("replaces an upgrade step the backend attached to a lock", () => {
    const upgrade = {
      version: 1,
      reason: "wallet_locked",
      action: "upgrade_plan",
      actor: "caller",
      plan: "pro",
      url: "https://app.mcpjam.com/organizations/org_free/plans",
    };
    const stop = runStopRefusal(held(lockBody(upgrade)));
    expect(stop?.recovery).toEqual({
      version: 1,
      reason: "wallet_locked",
      action: "contact_support",
      actor: "support",
    });
  });
});

describe("runStopRefusal — the harness model proxy", () => {
  // The harness turn's raw text: the proxy's reason, read back off the lease
  // with its recovery, under the runtime's bare status sentence.
  const proxyTurn = (code: string, recovery: Record<string, unknown>) => ({
    message: "API Error: 409",
    details: JSON.stringify({ message: "API Error: 409", code, recovery }),
  });

  it("stops on spent credits with the proxy's plan step", () => {
    const recovery = {
      version: 1,
      reason: "allowance_exhausted",
      action: "upgrade_plan",
      actor: "caller",
      plan: "pro",
      url: "https://app.mcpjam.com/organizations/org_1/plans",
    };
    const turn = proxyTurn("spending_limit_reached", recovery);
    expect(isCreditExhaustion(turn)).toBe(true);
    expect(runStopRefusal(turn)).toEqual({ recovery });
  });

  it("names a locked wallet as one, never as spent credits", () => {
    const turn = proxyTurn("wallet_locked", {
      version: 1,
      reason: "wallet_locked",
      action: "contact_support",
      actor: "support",
    });
    expect(isCreditExhaustion(turn)).toBe(false);
    expect(runStopRefusal(turn)?.recovery).toMatchObject({
      action: "contact_support",
    });
  });

  // The final admission names every refusal `spend_admission`; only a terminal
  // one has a step recorded with it.
  it.each([
    ["allowance_exhausted", "upgrade_plan", "caller"],
    ["insufficient_for_request", "buy_credits", "owner_or_admin"],
    ["budget_reached", "raise_budget", "owner_or_admin"],
  ])(
    "stops on a final admission refusal for %s with its step",
    (reason, action, actor) => {
      const recovery = { version: 1, reason, action, actor };
      expect(runStopRefusal(proxyTurn("spend_admission", recovery))).toEqual({
        recovery,
      });
    },
  );

  it("never carries a purchase step on a budget refused at final admission", () => {
    const turn = proxyTurn("spend_admission", {
      version: 1,
      reason: "budget_reached",
      action: "buy_credits",
      actor: "caller",
    });
    expect(runStopRefusal(turn)?.recovery?.action).toBe("raise_budget");
  });

  it("does not stop on a final admission refusal whose step is to wait", () => {
    const turn = proxyTurn("spend_admission", {
      version: 1,
      reason: "holds_committed",
      action: "wait",
      actor: "caller",
    });
    expect(runStopRefusal(turn)).toBeUndefined();
  });

  it("does not stop on a hold: in-flight credits settle in seconds", () => {
    const turn = {
      message: "API Error: 409",
      details: JSON.stringify({
        message: "API Error: 409",
        code: "spend_admission",
      }),
    };
    expect(isCreditExhaustion(turn)).toBe(false);
    expect(runStopRefusal(turn)).toBeUndefined();
  });
});

describe("runStopRefusal — not a stop", () => {
  it("leaves a hold to its retry", () => {
    const hold = {
      ok: false,
      code: "user_rate_limit",
      refusalReason: "holds_committed",
      error:
        "MCPJam model limit reached for the moment: 2 in-flight request(s) hold the remaining credits and release them as they finish.",
    };
    expect(runStopRefusal(held(hold))).toBeUndefined();
  });

  it("ignores the customer's own provider error", () => {
    expect(
      runStopRefusal({ code: "provider_quota", message: "wallet_locked" }),
    ).toBeUndefined();
  });

  it("ignores an unrelated error", () => {
    expect(runStopRefusal(new Error("socket hang up"))).toBeUndefined();
  });

  it("ignores a tool error that only names a spend-limit code", () => {
    const message = 'Tool "wallet_locked" is not available on this server.';
    expect(runStopRefusal({ message, details: message })).toBeUndefined();
    expect(
      runStopRefusal(new Error("spend_budget_reached is not a known tool")),
    ).toBeUndefined();
  });

  it("still reads a spend-limit code beside a sentence that names none", () => {
    expect(
      runStopRefusal({
        message: "An owner or admin needs to raise this organization's budget.",
        code: "spend_budget_reached",
      })?.recovery?.action,
    ).toBe("raise_budget");
  });
});

describe("recoveryForStopCode", () => {
  const raise = {
    version: 1 as const,
    reason: "budget_reached",
    action: "raise_budget" as const,
    actor: "caller" as const,
    url: BUDGET_URL,
  };

  it("keeps a spend limit's own step beside its code", () => {
    expect(recoveryForStopCode("spend_budget_reached", raise)).toEqual(raise);
  });

  it("drops a purchase step beside a spend-limit code", () => {
    expect(
      recoveryForStopCode("wallet_locked", { ...raise, action: "buy_credits" }),
    ).toBeUndefined();
  });

  it("carries nothing beside an unrelated code", () => {
    expect(recoveryForStopCode("session_failed", raise)).toBeUndefined();
  });
});
