/**
 * The credit-refusal `recovery`: parsing, the one sentence every surface shows,
 * and the SDK surfaces that show it (the decision summary's next action, the
 * error describer, the run read). The corpus is shared with the Inspector and
 * CLI tests so all of them are held to the same sentence for the same refusal.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  assembleEvalRunDecisionSummary,
  deriveStageResults,
  creditRecoveryOfRefusal,
  formatCreditRecovery,
  NEXT_ACTION_BY_FAILURE_CATEGORY,
  NEXT_ACTION_BY_INFRA_CLASS,
  parseCreditRecovery,
} from "../src/contract/index.js";
import { describeError } from "../src/error-describer/index.js";
import { readEvalRunCreditRecovery } from "../src/eval-credit-recovery.js";
import { PlatformApiError } from "../src/platform/errors.js";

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
      new URL("./fixtures/credit-refusal-fixtures.json", import.meta.url)
    ),
    "utf8"
  )
) as { cases: CreditRefusalFixture[] };

const recoveryCases = corpus.cases.filter(
  (fixture) => fixture.expectedRecovery !== null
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
    }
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
      "Upgrade to Pro to keep going."
    );
    expect(
      formatCreditRecovery({ ...base, action: "wait", resetAt: 1795046400000 })
    ).toBe("Retry after the MCPJam allowance resets at 2026-11-19 00:00 UTC.");
    expect(formatCreditRecovery({ ...base, action: "wait" })).toBe(
      "Retry once the MCPJam allowance resets."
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
      })
    ).toBe(
      "In-flight MCPJam requests are holding the remaining credits. Retry after 2026-11-30 16:00:40 UTC."
    );
    expect(formatCreditRecovery(hold)).toBe(
      "In-flight MCPJam requests are holding the remaining credits. Retry in a few seconds."
    );
    const described = describeError(
      Object.assign(new Error("Daily MCPJam model limit reached."), {
        details: {
          code: "user_rate_limit",
          refusalReason: "holds_committed",
          recovery: { ...hold, resetAt: Date.UTC(2026, 10, 30, 16, 0, 40) },
        },
      })
    );
    expect(described.nextSteps).toEqual([
      "In-flight MCPJam requests are holding the remaining credits. Retry after 2026-11-30 16:00:40 UTC.",
    ]);
  });

  it("has a member send the link on, with no period after it", () => {
    expect(
      formatCreditRecovery({
        version: 1,
        reason: "platform_fee_required",
        action: "buy_credits",
        actor: "owner_or_admin",
        url: "https://app.mcpjam.com/organizations/org_1/billing?topup=open",
      })
    ).toBe(
      "Only an organization owner or admin can buy credits. Send them this link: https://app.mcpjam.com/organizations/org_1/billing?topup=open"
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
        })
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
      formatCreditRecovery({ ...valid, action: "wait", resetAt: 9e15 })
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
        new URL(url).href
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
      creditRecoveryOfRefusal({ message: "refused", details: body })
    ).toEqual(expected);
    expect(
      creditRecoveryOfRefusal(
        Object.assign(new Error(fixture!.body.error), {
          details: fixture!.body,
        })
      )
    ).toEqual(expected);
    // JSON inside free-form text, or deeper than the envelope, is not read.
    expect(
      creditRecoveryOfRefusal(
        `https://x.convex.site/stream failed (429): ${body}`
      )
    ).toBeUndefined();
    expect(
      creditRecoveryOfRefusal({
        message: "refused",
        details: `provider said: ${body}`,
      })
    ).toBeUndefined();
    expect(
      creditRecoveryOfRefusal({ error: { upstream: fixture!.body } })
    ).toBeUndefined();
    expect(creditRecoveryOfRefusal({ message: "{not json" })).toBeUndefined();
  });
});

describe("the decision summary's next action on an account_limit trial", () => {
  const derivation = deriveStageResults({
    authored: {
      mode: "model_driven",
      expectsToolCall: true,
      assertionCount: 1,
    },
    evidence: {
      setupSignals: {
        connection: { outcome: "ok" },
        discovery: { outcome: "ok" },
      },
      prompts: [{ promptIndex: 0, missing: [{ toolName: "search" }] }],
      stepError: { source: "model" },
    },
    iteration: { status: "failed" },
  });

  const nextActionFor = (infraError: { class: string; recovery?: unknown }) =>
    assembleEvalRunDecisionSummary({
      projectId: "project-1",
      run: { id: "run-1", status: "failed", result: "failed" },
      iterations: [
        {
          id: "iteration-1",
          iterationNumber: 1,
          status: "failed",
          result: "failed",
          error: "refused",
          stageResults: derivation.stageResults,
          failureCategory: derivation.failureCategory,
          stageAnalyzerVersion: derivation.stageAnalyzerVersion,
          infraError,
        },
      ],
      page: { complete: true },
    }).diagnostics.items[0]!.nextAction;

  it.each(corpus.cases.map((fixture) => [fixture.__name, fixture] as const))(
    "%s",
    (_name, fixture) => {
      const nextAction = nextActionFor({
        class: "account_limit",
        ...(fixture.body.recovery ? { recovery: fixture.body.recovery } : {}),
      });
      expect(nextAction).toBe(
        fixture.expectedRecovery ?? NEXT_ACTION_BY_INFRA_CLASS.account_limit
      );
      expect(nextAction).not.toContain("server connection");
      expect(nextAction).not.toBe(NEXT_ACTION_BY_FAILURE_CATEGORY.setup);
    }
  );

  const stagelessNextActionFor = (infraError: {
    class: string;
    recovery?: unknown;
  }) =>
    assembleEvalRunDecisionSummary({
      projectId: "project-1",
      run: { id: "run-1", status: "failed", result: "failed" },
      iterations: [
        {
          id: "iteration-1",
          iterationNumber: 1,
          status: "failed",
          result: "failed",
          error: "refused",
          infraError,
        },
      ],
      page: { complete: true },
    }).diagnostics.items[0]!.nextAction;

  it.each(recoveryCases.map((fixture) => [fixture.__name, fixture] as const))(
    "%s, on a trial with no recorded stages",
    (_name, fixture) => {
      expect(
        stagelessNextActionFor({
          class: "account_limit",
          recovery: fixture.body.recovery,
        })
      ).toBe(fixture.expectedRecovery);
    }
  );

  it("keeps a failed stage's action ahead of the recovery", () => {
    const failedConnection = deriveStageResults({
      authored: {
        mode: "model_driven",
        expectsToolCall: true,
        assertionCount: 1,
      },
      evidence: {
        setupSignals: {
          connection: {
            outcome: "failed",
            attribution: "theirs",
            egressVerified: true,
            spanIds: ["run-connect-s1"],
          },
        },
      },
      iteration: { status: "failed" },
    });
    expect(failedConnection.firstFailedStage).toBe("connection");
    const summary = assembleEvalRunDecisionSummary({
      projectId: "project-1",
      run: { id: "run-1", status: "failed", result: "failed" },
      iterations: [
        {
          id: "iteration-1",
          iterationNumber: 1,
          status: "failed",
          result: "failed",
          error: "refused",
          stageResults: failedConnection.stageResults,
          firstFailedStage: failedConnection.firstFailedStage,
          failureCategory: failedConnection.failureCategory,
          stageAnalyzerVersion: failedConnection.stageAnalyzerVersion,
          infraError: {
            class: "account_limit",
            recovery: recoveryCases[0]!.body.recovery,
          },
        },
      ],
      page: { complete: true },
    });
    expect(summary.diagnostics.items[0]!.nextAction).toBe(
      NEXT_ACTION_BY_FAILURE_CATEGORY[failedConnection.failureCategory!]
    );
  });

  it("gives a trial the credit stop skipped the refused trial's step", () => {
    const [fixture] = recoveryCases;
    const summary = assembleEvalRunDecisionSummary({
      projectId: "project-1",
      run: { id: "run-1", status: "failed", result: "failed" },
      iterations: [
        {
          id: "iteration-1",
          iterationNumber: 1,
          status: "failed",
          result: "failed",
          error: "refused",
          infraError: {
            class: "account_limit",
            recovery: fixture!.body.recovery,
          },
        },
        {
          id: "iteration-2",
          iterationNumber: 2,
          status: "skipped",
          result: "failed",
          error: "Remaining iterations were skipped.",
        },
      ],
      page: { complete: true },
    });
    expect(summary.diagnostics.items.map((item) => item.nextAction)).toEqual([
      fixture!.expectedRecovery,
      fixture!.expectedRecovery,
    ]);
  });

  it("gives a skipped trial the run's step on a page without the refused trial", () => {
    const [fixture] = recoveryCases;
    const run = { id: "run-1", status: "failed", result: "failed" };
    const firstPage = assembleEvalRunDecisionSummary({
      projectId: "project-1",
      run,
      iterations: [
        {
          id: "iteration-1",
          iterationNumber: 1,
          status: "failed",
          result: "failed",
          error: "refused",
          infraError: {
            class: "account_limit",
            recovery: fixture!.body.recovery,
          },
        },
      ],
      page: { complete: false, nextCursor: "cursor-2" },
    });
    const secondPage = assembleEvalRunDecisionSummary({
      projectId: "project-1",
      run,
      iterations: [
        {
          id: "iteration-2",
          iterationNumber: 2,
          status: "skipped",
          result: "failed",
          error: "Remaining iterations were skipped.",
        },
      ],
      page: { complete: false },
      creditRecovery: parseCreditRecovery(fixture!.body.recovery),
    });
    expect(
      [...firstPage.diagnostics.items, ...secondPage.diagnostics.items].map(
        (item) => item.nextAction
      )
    ).toEqual([fixture!.expectedRecovery, fixture!.expectedRecovery]);
  });

  it("ignores a recovery on a class that is not a credit refusal", () => {
    expect(
      nextActionFor({
        class: "capacity",
        recovery: recoveryCases[0]!.body.recovery,
      })
    ).toBe(NEXT_ACTION_BY_INFRA_CLASS.capacity);
  });
});

describe("the error describer", () => {
  it.each(
    corpus.cases
      .filter((fixture) => fixture.body.code === "user_rate_limit")
      .map((fixture) => [fixture.__name, fixture] as const)
  )("%s", (_name, fixture) => {
    const described = describeError(
      Object.assign(new Error(fixture.body.error), { details: fixture.body })
    );
    expect(described.slug).toMatch(/^provider\/mcpjam_limit/);
    if (fixture.expectedRecovery === null) {
      expect(described.nextSteps[0]).toMatch(/^On Free, upgrade/);
      return;
    }
    // The step is the only advice: no BYOK or waiting beside it.
    expect(described.nextSteps).toEqual([fixture.expectedRecovery]);
  });

  const [recoveryFixture] = recoveryCases.filter(
    (fixture) => fixture.body.code === "user_rate_limit"
  );

  it.each(["provider", "mcpServer"] as const)(
    "keeps the catalog's steps for a refusal from the %s surface",
    (surface) => {
      const described = describeError(
        Object.assign(new Error(recoveryFixture!.body.error), {
          details: recoveryFixture!.body,
        }),
        { surface }
      );
      expect(described.slug).toMatch(/^provider\/mcpjam_limit/);
      expect(described.nextSteps[0]).toMatch(/^On Free, upgrade/);
    }
  );

  // The Inspector's fee refusal and the backend's spend-budget refusal, as the
  // platform client raises them: a plain FORBIDDEN or RATE_LIMITED with the
  // refusal code in `details.reason`.
  it.each([
    [
      403,
      "FORBIDDEN",
      "PLATFORM_FEE_REQUIRED",
      "This work requires platform credits. Add credits or contact your organization administrator.",
      "v2-free-daily-owner",
    ],
    [
      429,
      "RATE_LIMITED",
      "ORGANIZATION_SPEND_BUDGET_REACHED",
      "This organization's spend budget is reached.",
      "spend-cap-member",
    ],
  ] as const)(
    "gives the recovery for an HTTP %i %s whose details carry MCPJam's refusal code",
    (status, code, reason, message, fixtureName) => {
      const fixture = recoveryCases.find(
        (candidate) => candidate.__name === fixtureName
      )!;
      const described = describeError(
        new PlatformApiError(message, code, {
          status,
          details: { reason, recovery: fixture.body.recovery },
        })
      );
      expect(described.slug).toBe("provider/mcpjam_limit");
      expect(described.nextSteps).toEqual([fixture.expectedRecovery]);
    }
  );

  it.each([
    ["spend_budget_reached", "Spend limit reached"],
    ["wallet_locked", "Credit spending paused"],
  ])("keeps the reason a %s refusal gives beside its step", (code, title) => {
    const recovery = {
      version: 1,
      reason: code === "wallet_locked" ? "wallet_locked" : "budget_reached",
      action: code === "wallet_locked" ? "contact_support" : "raise_budget",
      actor: code === "wallet_locked" ? "support" : "caller",
    };
    const described = describeError(
      Object.assign(new Error("refused"), {
        details: { ok: false, code, error: "refused", recovery },
      })
    );
    expect(described.title).toBe(title);
    expect(described.title).not.toMatch(/credits/i);
    expect(described.oneLine).not.toMatch(/out of|no credits/i);
    expect(described.nextSteps).toEqual([
      formatCreditRecovery(parseCreditRecovery(recovery)!),
    ]);
  });

  it("keeps the spend-budget reason on the platform client's 429", () => {
    const fixture = recoveryCases.find(
      (candidate) => candidate.__name === "spend-cap-member"
    )!;
    const described = describeError(
      new PlatformApiError(
        "This organization's spend budget is reached.",
        "RATE_LIMITED",
        {
          status: 429,
          details: {
            reason: "ORGANIZATION_SPEND_BUDGET_REACHED",
            recovery: fixture.body.recovery,
          },
        }
      )
    );
    expect(described.title).toBe("Spend limit reached");
    expect(described.oneLine).toBe(
      "An owner or admin can raise the spend limit."
    );
  });

  it("keeps the HTTP classification for a 403 without MCPJam's refusal code", () => {
    const described = describeError(
      new PlatformApiError("Forbidden", "FORBIDDEN", {
        status: 403,
        details: { recovery: recoveryFixture!.body.recovery },
      })
    );
    expect(described.slug).toBe("auth/http_403");
  });

  it("keeps the catalog's steps for MCPJam's wording without its refusal code", () => {
    const described = describeError(
      Object.assign(new Error(recoveryFixture!.body.error), {
        details: { ...recoveryFixture!.body, code: "rate_limit_exceeded" },
      })
    );
    expect(described.slug).toMatch(/^provider\/mcpjam_limit/);
    expect(described.nextSteps[0]).toMatch(/^On Free, upgrade/);
  });
});

describe("readEvalRunCreditRecovery", () => {
  const [fixture] = recoveryCases;
  const iterations = [
    { id: "i-1", infraError: null },
    {
      id: "i-2",
      infraError: {
        class: "account_limit",
        layer: "platform",
        retryable: false,
        recovery: fixture!.body.recovery,
      },
    },
  ];

  it("reads the first page of a failed run's trials for the recovery", async () => {
    const listEvalRunIterations = vi
      .fn()
      .mockResolvedValue({ items: iterations });
    const recovery = await readEvalRunCreditRecovery(
      { listEvalRunIterations },
      undefined,
      "project-1",
      { id: "run-1", status: "failed" }
    );
    expect(formatCreditRecovery(recovery!)).toBe(fixture!.expectedRecovery);
    expect(listEvalRunIterations).toHaveBeenCalledWith(
      { projectId: "project-1", runId: "run-1", limit: 200 },
      { signal: undefined }
    );
  });

  it("makes no read for a run that did not fail, and fails soft", async () => {
    const listEvalRunIterations = vi.fn().mockRejectedValue(new Error("down"));
    await expect(
      readEvalRunCreditRecovery({ listEvalRunIterations }, undefined, "p", {
        id: "r",
        status: "completed",
      })
    ).resolves.toBeUndefined();
    expect(listEvalRunIterations).not.toHaveBeenCalled();
    await expect(
      readEvalRunCreditRecovery({ listEvalRunIterations }, undefined, "p", {
        id: "r",
        status: "failed",
      })
    ).resolves.toBeUndefined();
  });
});
