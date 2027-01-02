import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { ConvexError, type Value } from "convex/values";
import { describe, expect, it } from "vitest";
import type {
  PlanCatalog,
  PremiumnessState,
} from "@/hooks/useOrganizationBilling";
import {
  formatBillingLimitReachedMessage,
  getAnnualDiscountPercent,
  getBillingErrorMessage,
  getBillingFlowErrorTelemetry,
  canShowSubscriptionNotices,
  getEvalIterationLimitFromError,
  getUpgradePlanForDeniedGate,
  isComputerStartLimitError,
  isGateAccessDenied,
  isHistoryAccessLimitedError,
  isPremiumnessGateDeniedForShell,
} from "../billing-entitlements";

/** The ways one refusal reaches a screen. */
const SHAPES: Record<string, (body: Record<string, Value>) => unknown> = {
  "refusal object": (body) => new ConvexError(body),
  "refusal text": (body) => new ConvexError(JSON.stringify(body)),
  "error text": (body) => new Error(JSON.stringify(body)),
  "text behind a prefix": (body) =>
    new Error(`[Request ID: abc] Server Error\n${JSON.stringify(body)}`),
  "plain text": (body) => JSON.stringify(body),
};
const inShape = (draw: Draw, body: Record<string, Value>) => {
  const shape = draw.pick(Object.keys(SHAPES));
  draw.note(`${shape} of ${JSON.stringify(body)}`);
  return SHAPES[shape]!(body);
};

const LATER = Date.UTC(2026, 7, 16);
const NO_RESET = [undefined, null, NaN, Infinity, Number.MAX_VALUE, "soon"];
/** Caps that lift by themselves, so the reader has to wait and not to pay. */
const LIFTS_ITSELF = [
  "maxEvalIterationsPerMonth",
  "insightsPerDay",
  "journeyRunsPerDay",
  "computerStartsPerDay",
];
const LIMITS = [
  ...LIFTS_ITSELF,
  "maxEvalRunsPerMonth",
  "maxScenariosPerProject",
  "maxMembers",
  "maxProjects",
];

describe("a limit that was reached", () => {
  it("names the number and one next step the reader can take", async () => {
    const report = await checkProperty(
      (draw) => {
        const limit = draw.pick(LIMITS);
        const canManage = draw.pick([true, false]);
        const resetsAt = draw.pick([LATER, ...NO_RESET]) as number;
        const text = formatBillingLimitReachedMessage(limit, 25, canManage, {
          resetsAt,
        });
        draw.note(
          `${limit}, manages: ${canManage}, resets ${resetsAt}: ${text}`,
        );
        if (!text?.includes("(25)")) return "names the number";
        if (text.includes(limit)) return "never shows the limit's code name";
        const waits = resetsAt === LATER && LIFTS_ITSELF.includes(limit);
        if (text.includes("Resets ") !== waits) return "says when it lifts";
        const asks = text.includes("Ask an organization owner to upgrade");
        const sells = text.includes("Upgrade to");
        if (waits || limit === "computerStartsPerDay") {
          draw.saw("waits");
          return (asks || sells) && "sells nothing against a wait";
        }
        if (sells !== canManage || asks === canManage) {
          return "an owner upgrades, a member asks one";
        }
      },
      { everyCase: true, maxCases: 200 },
    );
    expect(report.saw.waits).toBeGreaterThan(10);
  });

  it("says nothing without a number, or for a limit it does not know", () => {
    for (const allowed of [undefined, null]) {
      expect(
        formatBillingLimitReachedMessage("maxMembers", allowed),
      ).toBeNull();
    }
    expect(formatBillingLimitReachedMessage("maxMoonsPerYear", 3)).toBeNull();
    expect(formatBillingLimitReachedMessage(undefined, 3)).toBeNull();
  });
});

describe("a billing refusal", () => {
  it("reads the same in every shape it arrives in", async () => {
    await checkProperty(
      (draw) => {
        const limit = draw.pick(LIMITS);
        const field = draw.pick(["limit", "limitName"]);
        const amount = draw.pick(["allowedValue", "current"]);
        const manages = draw.pick([undefined, true, false]);
        const asked = draw.pick([true, false]);
        const error = inShape(draw, {
          code: "billing_limit_reached",
          [field]: limit,
          [amount]: 7,
          canManageBilling: manages,
        });
        const text = getBillingErrorMessage(error, "fallback", asked);
        draw.note(`shown: ${text}`);
        // Who may pay is the server's to say. The screen's guess comes second.
        if (
          text !== formatBillingLimitReachedMessage(limit, 7, manages ?? asked)
        ) {
          return "is the limit's own sentence";
        }
        if (
          isComputerStartLimitError(error) !==
          (limit === "computerStartsPerDay")
        ) {
          return "finds the computer limit";
        }
        if (
          !!getEvalIterationLimitFromError(error) !==
          (limit === "maxEvalIterationsPerMonth")
        ) {
          return "finds the eval limit";
        }
        if (isHistoryAccessLimitedError(error)) return "is no history limit";
        if (
          getBillingFlowErrorTelemetry(error).error_code !==
          "billing_limit_reached"
        ) {
          return "reports its code";
        }
      },
      { everyCase: true, maxCases: 1_000 },
    );
  });

  it("is found only under its own code", async () => {
    await checkProperty(
      (draw) => {
        const limit = draw.pick([
          "computerStartsPerDay",
          "maxEvalIterationsPerMonth",
        ]);
        const code = draw.pick([
          undefined,
          "rate_limited",
          "HISTORY_ACCESS_LIMITED",
        ]);
        const error = inShape(draw, { code, limit, allowedValue: 7 });
        if (
          isComputerStartLimitError(error) ||
          getEvalIterationLimitFromError(error)
        ) {
          return "another code is another problem";
        }
        const isHistory = code === "HISTORY_ACCESS_LIMITED";
        if (isHistoryAccessLimitedError(error) !== isHistory) return "history";
        if (getBillingFlowErrorTelemetry(error).error_code !== code)
          return "code";
      },
      { everyCase: true, maxCases: 60 },
    );
  });

  // The wall prints the word: "today" or "this month". Free counts by day.
  it("takes the eval window from the server, then from the plan", async () => {
    await checkProperty(
      (draw) => {
        const windowKind = draw.pick([undefined, "day", "month", "week"]);
        const plan = draw.pick([
          undefined,
          "free",
          "pro",
          "team",
          "enterprise",
        ]);
        const resetsAt = draw.pick([undefined, null, LATER]);
        const allowedValue = draw.pick([undefined, null, 25]);
        const currentValue = draw.pick([undefined, 26]);
        const current = draw.pick([undefined, 24]);
        const read = getEvalIterationLimitFromError(
          inShape(draw, {
            code: "billing_limit_reached",
            limit: "maxEvalIterationsPerMonth",
            ...{
              windowKind,
              plan,
              resetsAt,
              allowedValue,
              currentValue,
              current,
            },
          }),
        );
        draw.note(JSON.stringify(read));
        const sent = windowKind === "day" || windowKind === "month";
        const paid = plan !== undefined && plan !== "free";
        if (read?.windowKind !== (sent ? windowKind : paid ? "month" : "day")) {
          return "names the right window";
        }
        if (read.allowed !== (allowedValue ?? null)) return "keeps the limit";
        if (read.resetsAt !== (resetsAt ?? null)) return "keeps the reset";
        if (read.used !== (currentValue ?? current ?? allowedValue ?? 0)) {
          return "keeps what was used";
        }
      },
      { everyCase: true, maxCases: 5_000 },
    );
  });

  it("is read in time that grows with its length, not faster", async () => {
    await checkProperty(
      (draw) => {
        const parts = draw.list(4, () =>
          draw
            .pick(['{"code":"x"}', "{", "}", "[", " ", "\n", "Server Error"])
            .repeat(draw.pick([1, 3, 20_000])),
        );
        draw.note(
          JSON.stringify(parts.map((part) => [part.slice(0, 12), part.length])),
        );
        getBillingErrorMessage(new Error(parts.join("")), "fallback");
      },
      { runs: 300, seed: 1, maxMs: 150 },
    );
  });
});

describe("a gate", () => {
  const plan = (
    canAccess: boolean | undefined,
    enforcementState: PremiumnessState["enforcementState"],
  ): PremiumnessState => ({
    plan: "free",
    effectivePlan: "free",
    billingInterval: null,
    source: "free",
    decisionRequired: false,
    enforcementState,
    gates:
      canAccess === undefined
        ? []
        : [
            {
              gateKey: "evals",
              kind: "feature",
              scope: "organization",
              canAccess,
              shouldShowUpsell: !canAccess,
              upgradePlan: "team",
              reason: "",
            },
          ],
  });

  it("closes only on a refusal that is enforced, the project's before the organization's", async () => {
    const report = await checkProperty(
      (draw) => {
        const state = () =>
          draw.pick([
            undefined,
            ...(["active", "disabled"] as const).flatMap((mode) =>
              [undefined, true, false].map((access) => plan(access, mode)),
            ),
          ]);
        const [project, organization] = [state(), state()];
        const hasProject = draw.pick([true, false]);
        const gateKey = draw.pick(["evals", "sso", null] as const);
        const closed = isPremiumnessGateDeniedForShell({
          projectPremiumness: project,
          organizationPremiumness: organization,
          hasProject,
          gateKey: gateKey as "evals",
        });
        draw.note(
          JSON.stringify({ project, organization, hasProject, gateKey }),
        );
        draw.note(`closed: ${closed}`);
        const governs = hasProject && project ? project : organization;
        const refused =
          gateKey === "evals" && governs?.gates[0]?.canAccess === false;
        const enforced = governs?.enforcementState === "active";
        if (closed !== (refused && enforced))
          return "closes on an enforced refusal";
        if (closed) draw.saw("closed");
        if (governs && gateKey) {
          if (isGateAccessDenied(governs, gateKey as "evals") !== closed) {
            return "both checks agree";
          }
          const upgrade = getUpgradePlanForDeniedGate(
            governs,
            gateKey as "evals",
          );
          if (upgrade !== (refused ? "team" : null))
            return "offers the plan that opens it";
        }
      },
      { everyCase: true, maxCases: 400 },
    );
    expect(report.saw.closed).toBeGreaterThan(5);
  });
});

it("shows renewal and payment notices only where a paid plan is billed", () => {
  for (const plan of ["free", "pro", "team", "enterprise"] as const) {
    for (const source of ["subscription", "trial", "simulation"] as const) {
      const billed = plan !== "free" && source === "subscription";
      expect(
        canShowSubscriptionNotices({ plan, source }),
        `${plan} ${source}`,
      ).toBe(billed);
    }
  }
});

it("advertises the discount the two prices really give", async () => {
  const catalog = (monthly: number | null, annual: number | null) =>
    ({
      plans: { team: { prices: { monthly, annual } } },
    }) as unknown as PlanCatalog;
  await checkProperty(
    (draw) => {
      const monthly = 1 + draw.choice(30_000);
      const annual = draw.choice(monthly * 12);
      const percent = getAnnualDiscountPercent(catalog(monthly, annual));
      draw.note(`${monthly} a month, ${annual} a year: ${percent}%`);
      const saved = monthly * 12 - annual;
      if (Math.abs(percent * monthly * 12 - saved * 100) > monthly * 6) {
        return "is within half a percent";
      }
    },
    { runs: 2_000, seed: 1 },
  );
  expect(getAnnualDiscountPercent(undefined)).toBe(0);
  expect(getAnnualDiscountPercent(catalog(null, 100))).toBe(0);
  expect(getAnnualDiscountPercent(catalog(100, null))).toBe(0);
  expect(getAnnualDiscountPercent(catalog(0, 0))).toBe(0);
  expect(getAnnualDiscountPercent(catalog(100, 600), "pro")).toBe(0);
});
