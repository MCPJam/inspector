import { toast } from "sonner";
import { describeAsSlug, type NormalizedError } from "@mcpjam/sdk/browser";
import { parseCreditRecovery, type CreditRecovery } from "@mcpjam/sdk/contract";
import { navigateApp } from "@/lib/app-navigation";
import { launchReasonOf } from "@/lib/eval-launch-reason";

/** The refusals whose fix is billing, not setup: the platform fee and a spend budget. */
const CREDIT_REFUSAL_REASONS = new Set([
  "PLATFORM_FEE_REQUIRED",
  "ORGANIZATION_SPEND_BUDGET_REACHED",
]);

export type CreditRefusal = { recovery?: CreditRecovery };

/** A launch error the server refused over credits, with the step it named. */
export function creditRefusalOf(error: unknown): CreditRefusal | null {
  if (!(error instanceof Error)) return null;
  const { reason, recovery } = launchReasonOf(error);
  if (!reason || !CREDIT_REFUSAL_REASONS.has(reason)) return null;
  const parsed = parseCreditRecovery(recovery);
  return parsed ? { recovery: parsed } : {};
}

export type CreditRefusalStep =
  | "buy_credits"
  | "auto_reload"
  | "upgrade_plan"
  | "raise_budget"
  | "contact_support"
  | "request_credits"
  | "request_upgrade";

/** What the person looking can do, which is not always what the launcher could. */
export type CreditRefusalViewer = {
  /** Owner or admin: buys credits, sets auto-reload, raises the budget. */
  canManageCredits: boolean;
  /** Changes the plan: the owner today. */
  canManageBilling: boolean;
  autoReloadOn: boolean;
};

export type CreditRefusalCopy = {
  headline: string;
  body: string;
  steps: CreditRefusalStep[];
  autoReloadLabel: string;
  upgradePlanName: string;
  /** The fee is charged with the customer's own model key too. */
  explainsOwnKey: boolean;
};

const PLAN_NAMES: Record<string, string> = {
  pro: "Pro",
  team: "Team",
  enterprise: "Enterprise",
};

/** Setup Run: the person just pressed Start. Run page: the run exists and didn't start. */
export type CreditRefusalSurface = "setup" | "run";

/**
 * The headline, sentence and buttons for a credit refusal. The step comes from
 * the backend's `recovery`; whether to act or ask comes from the viewer, since
 * the step was worked out for whoever launched the run.
 */
export function describeCreditRefusal(
  recovery: CreditRecovery | undefined,
  viewer: CreditRefusalViewer,
  surface: CreditRefusalSurface = "setup",
): CreditRefusalCopy {
  const plan = PLAN_NAMES[recovery?.plan ?? ""] ?? "a paid plan";
  const then =
    surface === "setup" ? "then start the run." : "then run it again.";
  const budget = recovery?.action === "raise_budget";
  const onRun = (lead: string, body: string) =>
    surface === "run" ? [lead, body].filter(Boolean).join(" ") : body;
  const copy = (
    body: string,
    steps: CreditRefusalStep[],
    explainsOwnKey = true,
  ): CreditRefusalCopy => ({
    headline:
      surface === "run"
        ? "This run didn't start"
        : budget
          ? "Spend budget reached"
          : "Not enough credits to start this run",
    body: budget
      ? onRun("It would go over your organization's spend budget.", body)
      : onRun(
          "Your organization's credits couldn't pay its platform fee.",
          body,
        ),
    steps,
    autoReloadLabel: viewer.autoReloadOn
      ? "Manage auto-reload"
      : "Turn on auto-reload",
    upgradePlanName: plan,
    explainsOwnKey,
  });
  switch (recovery?.action) {
    case "buy_credits":
      if (!viewer.canManageCredits)
        return copy(`Ask an owner or admin to buy credits, ${then}`, [
          "request_credits",
        ]);
      return copy(
        viewer.autoReloadOn
          ? `Auto-reload is on but didn't add enough. Buy credits, ${then}`
          : `Buy credits or turn on auto-reload, ${then}`,
        ["buy_credits", "auto_reload"],
      );
    case "upgrade_plan":
      return viewer.canManageBilling
        ? copy(`Free plans can't buy credits. Upgrade to ${plan}, ${then}`, [
            "upgrade_plan",
          ])
        : copy(
            `Free plans can't buy credits. Ask an owner or admin to upgrade to ${plan}, ${then}`,
            ["request_upgrade"],
          );
    case "raise_budget":
      return viewer.canManageCredits
        ? copy(
            `Raise the spend budget in Billing, ${then}`,
            ["raise_budget"],
            false,
          )
        : copy(
            `Ask an owner or admin to raise the spend budget, ${then}`,
            [],
            false,
          );
    case "contact_support":
      return copy(
        "Contact MCPJam support to add credits to this organization.",
        ["contact_support"],
        false,
      );
    case "ask_admin":
      return copy(
        `Ask an owner or admin to arrange more credits, ${then}`,
        [],
        false,
      );
    case "wait":
      return copy(
        "Runs in progress are holding credits. Try again in a few seconds.",
        [],
        false,
      );
    default:
      // The run page's lead already says it.
      return copy(
        surface === "setup"
          ? "Your organization's credits can't cover this run."
          : "",
        [],
      );
  }
}

/**
 * The ErrorCard face of a credit refusal: the sentence alone, so the backend's
 * code never shows, and Learn more on the credits docs.
 */
export function creditRefusalError(
  title: string,
  oneLine: string,
  likelyCauses: string[] = [],
): NormalizedError {
  return {
    ...describeAsSlug("provider/mcpjam_limit_monthly", oneLine),
    slug: "eval/credits_refused",
    title,
    oneLine,
    likelyCauses,
    nextSteps: [],
    severity: "warning",
  };
}

/** "1 of 2 runs started." when credits refused only some runs of a launch. */
export function startedLineOf(error: unknown): string | undefined {
  const { runsStarted, runsTotal } = (error ?? {}) as {
    runsStarted?: unknown;
    runsTotal?: unknown;
  };
  return typeof runsStarted === "number" &&
    typeof runsTotal === "number" &&
    runsStarted > 0
    ? `${runsStarted} of ${runsTotal} runs started.`
    : undefined;
}

/** The in-app path of a recovery link, so local and hosted both stay in the app. */
function appPathOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return undefined;
  }
}

/**
 * A credit refusal for a surface that can only toast (a case run, a quick run).
 * The person who launched sees it, and the backend worked the step out for
 * them, so `recovery.actor` decides whether they can act.
 */
export function creditRefusalToast(
  error: unknown,
): { message: string; action?: { label: string; path: string } } | null {
  const refusal = creditRefusalOf(error);
  if (!refusal) return null;
  const launcher = refusal.recovery?.actor === "caller";
  const copy = describeCreditRefusal(refusal.recovery, {
    canManageCredits: launcher,
    canManageBilling: launcher,
    autoReloadOn: false,
  });
  const label =
    copy.steps[0] === "buy_credits"
      ? "Buy credits"
      : copy.steps[0] === "upgrade_plan"
        ? `Upgrade to ${copy.upgradePlanName}`
        : copy.steps[0] === "raise_budget"
          ? "Open Billing"
          : undefined;
  const path = appPathOf(refusal.recovery?.url);
  return {
    message: `${copy.headline}. ${copy.body}`,
    ...(label && path ? { action: { label, path } } : {}),
  };
}

/** Toasts a credit refusal with its step. False when the error isn't one. */
export function toastCreditRefusal(
  error: unknown,
  id?: string | number,
): boolean {
  const credit = creditRefusalToast(error);
  if (!credit) return false;
  const { action } = credit;
  toast.error(credit.message, {
    ...(id !== undefined ? { id } : {}),
    ...(action
      ? {
          action: {
            label: action.label,
            onClick: () => navigateApp(action.path),
          },
        }
      : {}),
  });
  return true;
}
