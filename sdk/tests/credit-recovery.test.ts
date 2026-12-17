/**
 * The credit-refusal `recovery`: parsing and the one sentence every surface
 * shows.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  creditRecoveryOfRefusal,
  formatCreditRecovery,
  parseCreditRecovery,
} from "../src/contract/index.js";

type CreditRefusalFixture = {
  __name: string;
  stopsRun: boolean;
  body: Record<string, unknown> & { error: string; code: string };
  expectedRecovery: string | null;
  expectedUrl: string | null;
};

const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("./fixtures/credit-refusal-fixtures.json", import.meta.url),
    ),
    "utf8",
  ),
) as { cases: CreditRefusalFixture[] };

const recoveryCases = corpus.cases.filter(
  (fixture) => fixture.expectedRecovery !== null,
);

describe("formatCreditRecovery", () => {
  it.each(recoveryCases.map((fixture) => [fixture.__name, fixture] as const))(
    "%s: leads with the step and its link",
    (_name, fixture) => {
      const recovery = parseCreditRecovery(fixture.body.recovery);
      expect(recovery).toBeDefined();
      const sentence = formatCreditRecovery(recovery!);
      expect(sentence).toBe(fixture.expectedRecovery);
      expect(sentence).toContain(fixture.expectedUrl!);
    },
  );

  it("gives a step alone, and a reset time only for a wait", () => {
    const base = {
      version: 1,
      reason: "allowance_exhausted",
      action: "upgrade_plan",
      actor: "caller",
      plan: "pro",
    } as const;
    expect(formatCreditRecovery(base)).toBe("Upgrade to Pro to keep going.");
    // Agents offered "upgrade, BYOK, or wait" chose to wait.
    expect(formatCreditRecovery({ ...base, resetAt: 1795046400000 })).toBe(
      "Upgrade to Pro to keep going.",
    );
    expect(
      formatCreditRecovery({ ...base, action: "wait", resetAt: 1795046400000 }),
    ).toBe("Retry after the MCPJam allowance resets at 2026-11-19 00:00 UTC.");
    expect(formatCreditRecovery({ ...base, action: "wait" })).toBe(
      "Retry once the MCPJam allowance resets.",
    );
  });

  it("keeps a credit hold apart from an allowance reset, to the second", () => {
    const hold = {
      version: 1,
      reason: "holds_committed",
      action: "wait",
      actor: "caller",
    } as const;
    // 16:00:39.2 is printed as 16:00:40, never as a time already past.
    expect(
      formatCreditRecovery({
        ...hold,
        resetAt: Date.UTC(2026, 10, 30, 16, 0, 39, 200),
      }),
    ).toBe(
      "In-flight MCPJam requests are holding the remaining credits. Retry after 2026-11-30 16:00:40 UTC.",
    );
    expect(formatCreditRecovery(hold)).toBe(
      "In-flight MCPJam requests are holding the remaining credits. Retry in a few seconds.",
    );
  });

  it("has a member send the link on, with no period after it", () => {
    expect(
      formatCreditRecovery({
        version: 1,
        reason: "platform_fee_required",
        action: "buy_credits",
        actor: "owner_or_admin",
        url: "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
      }),
    ).toBe(
      "Only an organization owner or admin can buy credits. Send them this link: https://app.mcpjam.com/organizations/org_1/billing?topup=open",
    );
  });

  it("names a plan it does not know generically, never a prototype member", () => {
    for (const plan of ["galaxy", "constructor", "__proto__"]) {
      expect(
        formatCreditRecovery({
          version: 1,
          reason: "allowance_exhausted",
          action: "upgrade_plan",
          actor: "caller",
          plan,
        }),
      ).toMatch(/^Upgrade to a paid plan to keep going\./);
    }
  });
});

describe("parseCreditRecovery", () => {
  const valid = {
    version: 1,
    reason: "allowance_exhausted",
    action: "buy_credits",
    actor: "caller",
    url: "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
  };

  it("returns undefined for anything that is not a v1 recovery, without throwing", () => {
    for (const value of [
      undefined,
      null,
      "buy credits",
      [],
      { ...valid, version: 2 },
      { ...valid, action: "pay_us" },
      { ...valid, actor: "anyone" },
      { ...valid, reason: "" },
      { ...valid, resetAt: -1 },
    ]) {
      expect(parseCreditRecovery(value)).toBeUndefined();
    }
  });

  it("drops a resetAt no Date can hold and keeps the step", () => {
    expect(parseCreditRecovery({ ...valid, resetAt: 9e15 })).toEqual(valid);
    expect(
      formatCreditRecovery({ ...valid, action: "wait", resetAt: 9e15 }),
    ).toBe("Retry once the MCPJam allowance resets.");
  });

  it("keeps a field a newer backend adds from discarding the step", () => {
    expect(parseCreditRecovery({ ...valid, newField: true })).toEqual(valid);
  });

  it.each([
    ["not https", "http://app.mcpjam.com/organizations/org_1/billing"],
    ["a lookalike host", "https://app.mcpjam.com.evil.example/billing"],
    ["a lookalike host", "https://app-mcpjam.com/billing"],
    ["a subdomain off the allowlist", "https://evil.mcpjam.com/billing"],
    ["the app host only in the query", "https://evil.com/?x=app.mcpjam.com"],
    ["the app host as userinfo", "https://app.mcpjam.com@evil.com/billing"],
    ["credentials", "https://user:pass@app.mcpjam.com/billing"],
    ["an explicit port", "https://app.mcpjam.com:8443/billing"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["an embedded newline", "https://app.mcpjam.com/billing\nhttps://evil.com"],
    ["a tab", "https://app.mcpjam.com/\tbilling"],
    ["surrounding spaces", " https://app.mcpjam.com/billing "],
    ["a form the parser rewrites", "https://APP.mcpjam.com/a/../billing"],
    ["not a URL", "not a url"],
  ])("drops a URL with %s and keeps the step", (_why, url) => {
    const parsed = parseCreditRecovery({ ...valid, url });
    expect(parsed).toBeDefined();
    expect(parsed?.url).toBeUndefined();
    expect(formatCreditRecovery(parsed!)).toBe("Buy credits to keep going.");
  });

  it("keeps an app URL as its normalized href, on Cloud and staging", () => {
    for (const url of [
      "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
      "https://staging.mcpjam.com/organizations/org_1/plans",
    ]) {
      expect(parseCreditRecovery({ ...valid, url })?.url).toBe(
        new URL(url).href,
      );
    }
  });

  it("reads the recovery from the top of MCPJam's envelope only", () => {
    const [fixture] = recoveryCases;
    const expected = parseCreditRecovery(fixture!.body.recovery);
    const body = JSON.stringify(fixture!.body);
    expect(creditRecoveryOfRefusal(fixture!.body)).toEqual(expected);
    expect(creditRecoveryOfRefusal(body)).toEqual(expected);
    expect(
      creditRecoveryOfRefusal({ message: "refused", details: body }),
    ).toEqual(expected);
    expect(
      creditRecoveryOfRefusal(
        Object.assign(new Error(fixture!.body.error), {
          details: fixture!.body,
        }),
      ),
    ).toEqual(expected);
    // JSON inside free-form text, or deeper than the envelope, is not read.
    expect(
      creditRecoveryOfRefusal(
        `https://x.convex.site/stream failed (429): ${body}`,
      ),
    ).toBeUndefined();
    expect(
      creditRecoveryOfRefusal({
        message: "refused",
        details: `provider said: ${body}`,
      }),
    ).toBeUndefined();
    expect(
      creditRecoveryOfRefusal({ error: { upstream: fixture!.body } }),
    ).toBeUndefined();
    expect(creditRecoveryOfRefusal({ message: "{not json" })).toBeUndefined();
  });
});
