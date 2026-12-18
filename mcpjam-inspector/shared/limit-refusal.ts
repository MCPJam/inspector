/**
 * Unified billing, quota, budget, and rate-limit refusal contract (v2).
 *
 * Generalizes `SpendRecovery` (v1) from `mcpjam-backend/convex/lib/spendRecovery.ts`
 * so every backend gate emits structured facts + recovery metadata, and every
 * surface (Web dialog/banner/inline/toast, CLI, Public API, MCP) renders from
 * the same contract without regex-parsing prose.
 */

export type LimitRefusalCategory =
  | "credits"
  | "plan_limit"
  | "spend_budget"
  | "rate_limit"
  | "platform_capacity"
  | "account_access";

export type LimitRefusalAction =
  | "upgrade_plan"
  | "see_plans"
  | "buy_credits"
  | "update_card"
  | "turn_on_auto_reload"
  | "raise_budget"
  | "view_usage"
  | "ask_owner"
  | "copy_message"
  | "use_byok"
  | "switch_harness"
  | "sign_in"
  | "contact_support"
  | "retry_after_wait";

export type LimitRefusalActor =
  | "caller"
  | "owner_or_admin"
  | "time"
  | "support";

export type LimitNoticeSurface = "dialog" | "banner" | "inline" | "toast";

export type LimitActivity =
  | "playground"
  | "evaluate"
  | "swarms"
  | "insights"
  | "general";

export type LimitViewerPlan =
  | "guest"
  | "free"
  | "pro"
  | "team"
  | "enterprise";

export type LimitViewerRole = "owner" | "admin" | "member" | "guest";

export interface LimitSetterAttribution {
  /** Display name of the teammate who configured the limit (e.g. spend budget). */
  name: string;
  /** 1-2 character avatar initials. */
  initials: string;
  /** Formatted date label (e.g. "Dec 1"). */
  setAtLabel: string;
}

export interface LimitFacts {
  available?: number;
  needed?: number;
  fits?: number;
  used?: number;
  cap?: number;
  unit?: string;
  /** Epoch ms when the quota/credits reset. */
  resetAt?: number;
  /** Cooldown duration in ms; Retry stays disabled until elapsed. */
  retryAfterMs?: number;
  /** Real Convex schema metadata (`spendBudgetUpdatedByUserId`, `spendBudgetUpdatedAt`). */
  setBy?: LimitSetterAttribution;
}

export interface LimitRecovery {
  version: 2;
  primaryAction: LimitRefusalAction;
  secondaryAction?: LimitRefusalAction;
  actor: LimitRefusalActor;
  targetUrl?: string;
  plan?: string;
  supportEmail?: string;
}

export interface LimitRefusal {
  version: 2;
  /** Exact machine cause (e.g. `credits_exhausted`, `mcpjam_rate_limit`, `native_harness_trial_exhausted`). */
  code: string;
  category: LimitRefusalCategory;
  /** Plain-language title naming what stopped. */
  title: string;
  /** Plain-language 1-2 sentence summary with numbers and reset/wait timing. */
  summary: string;
  facts?: LimitFacts;
  recovery: LimitRecovery;
}

export interface LimitViewerContext {
  plan: LimitViewerPlan;
  role: LimitViewerRole;
  activity: LimitActivity;
  /** Optional organization ID used to build org-scoped billing/plans routes. */
  organizationId?: string;
  /** Runtime flag from billing status; gates `Buy credits`. */
  topUpEligible?: boolean;
  /** True when the proactive 0-credit SidebarCredits spotlight already fired this reset cycle. */
  proactiveZeroCreditShown?: boolean;
  /** True when a run stopped mid-flight (surprise stop -> modal allowed). */
  isMidRunStop?: boolean;
  /** True on repeat low/empty cycles when auto-reload is off. */
  autoReloadOffOnRepeatCycle?: boolean;
  /** True when auto-reload is currently disabled for the org. */
  autoReloadOff?: boolean;
  /** Org owner display name for member request copy. */
  ownerName?: string;
}

export interface ResolvedLimitMove {
  action: LimitRefusalAction;
  label: string;
  url?: string;
}

export interface ResolvedLimitPresentation {
  tone: "warning" | "error";
  title: string;
  whatHappened: string;
  primaryMove: ResolvedLimitMove | null;
  secondaryMove: ResolvedLimitMove | null;
  /** Optional quiet text link (e.g., Pro repeat auto-reload). */
  tertiaryLink?: ResolvedLimitMove | null;
  retryAfterMs?: number;
  /** True when modal dialog should be suppressed because proactive 0-credit notice already fired. */
  suppressDialog: boolean;
}

const BILLING_MANAGER_ROLES = new Set<LimitViewerRole>(["owner", "admin"]);

export function isBillingManager(role: LimitViewerRole): boolean {
  return BILLING_MANAGER_ROLES.has(role);
}

/**
 * BYOK is shown ONLY in Playground chat, where a user's own API key genuinely
 * unblocks chatting at 0 credits. Never shown on Evaluate, Swarms, Insights,
 * universal surfaces, or for Guests.
 */
export function isByokEligible(ctx: LimitViewerContext): boolean {
  if (ctx.activity !== "playground") return false;
  if (ctx.plan === "guest" || ctx.role === "guest") return false;
  return true;
}

export function formatWaitDuration(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.ceil(minutes / 60);
  return `${hours}h`;
}

const clockListeners = new Set<() => void>();
let clockHandle: ReturnType<typeof setInterval> | null = null;
let clockSecond = Math.floor(Date.now() / 1000);

export function subscribeSecondClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (clockHandle === null) {
    clockSecond = Math.floor(Date.now() / 1000);
    clockHandle = setInterval(() => {
      clockSecond = Math.floor(Date.now() / 1000);
      for (const cb of clockListeners) cb();
    }, 1000);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockHandle !== null) {
      clearInterval(clockHandle);
      clockHandle = null;
    }
  };
}

export function getSecondClockSnapshot(): number {
  return clockSecond;
}

function upgradeLabelForPlan(
  plan: LimitViewerPlan,
  targetPlan?: string,
): string {
  if (targetPlan) return `Upgrade to ${targetPlan}`;
  if (plan === "pro") return "Upgrade to Team";
  return "Upgrade to Pro";
}

function shouldSuppressCreditDialog(
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
): boolean {
  if (refusal.category !== "credits") return false;
  if (!ctx.proactiveZeroCreditShown) return false;
  if (ctx.isMidRunStop) return false;
  const available = refusal.facts?.available ?? 0;
  const needed = refusal.facts?.needed ?? 0;
  if (available > 0 && needed > available) return false;
  return true;
}

function defaultLabelForAction(
  action: LimitRefusalAction,
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
): string {
  switch (action) {
    case "upgrade_plan":
      return upgradeLabelForPlan(ctx.plan, refusal.recovery.plan);
    case "see_plans":
      return "See plans";
    case "buy_credits":
      return "Buy credits";
    case "update_card":
      return "Update card";
    case "turn_on_auto_reload":
      return "Turn on auto-reload";
    case "raise_budget":
      return "Open billing";
    case "view_usage":
      return "View usage";
    case "ask_owner":
      if (refusal.category === "spend_budget") return "Request budget increase";
      if (ctx.plan === "free" || refusal.category === "plan_limit") {
        return "Request upgrade";
      }
      return "Request credits";
    case "copy_message":
      return "Copy message";
    case "use_byok":
      return "Use own API key";
    case "switch_harness":
      return "Switch to MCPJam Harness";
    case "sign_in":
      return "Sign in";
    case "contact_support":
      return "Contact support";
    case "retry_after_wait":
      return refusal.facts?.retryAfterMs
        ? `Try again in ${formatWaitDuration(refusal.facts.retryAfterMs)}`
        : "Try again";
  }
}

function billingUrl(ctx: LimitViewerContext): string {
  return ctx.organizationId
    ? `/organizations/${encodeURIComponent(ctx.organizationId)}/billing`
    : "/billing";
}

function topUpUrl(ctx: LimitViewerContext): string {
  return `${billingUrl(ctx)}?topup=open`;
}

function plansUrl(ctx: LimitViewerContext): string {
  return ctx.organizationId
    ? `/organizations/${encodeURIComponent(ctx.organizationId)}/plans`
    : "/upgrade";
}

function isBillingRouteAction(action: LimitRefusalAction): boolean {
  return (
    action === "update_card" ||
    action === "raise_budget" ||
    action === "turn_on_auto_reload" ||
    action === "view_usage"
  );
}

function isBillingTargetUrl(url: string): boolean {
  return /(?:^|\/)billing(?:[/?#]|$)/.test(url);
}

function buildMove(
  action: LimitRefusalAction,
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
  labelOverride?: string,
  fallbackUrl?: string,
): ResolvedLimitMove {
  const recoveryUrl = refusal.recovery.targetUrl;
  const shouldPreserveRecoveryUrl =
    Boolean(recoveryUrl) &&
    (action === refusal.recovery.primaryAction ||
      (isBillingRouteAction(action) &&
        recoveryUrl !== undefined &&
        isBillingTargetUrl(recoveryUrl)));

  return {
    action,
    label: labelOverride ?? defaultLabelForAction(action, refusal, ctx),
    url: shouldPreserveRecoveryUrl
      ? recoveryUrl
      : (fallbackUrl ?? recoveryUrl),
  };
}

/**
 * Pure presentation resolver shared by Web `LimitNotice`, CLI, and tests.
 * Enforces:
 * - Never show a button the viewer cannot use.
 * - Prefer 2 actionable CTAs whenever possible (except declined card -> single Update card,
 *   platform/rate cooldowns -> single cooldown retry, Guest -> Sign in).
 * - Upgrade is always primary when paired with Buy credits.
 * - BYOK only in Playground.
 */
export function resolveLimitPresentation(
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
): ResolvedLimitPresentation {
  const suppressDialog = shouldSuppressCreditDialog(refusal, ctx);
  const retryAfterMs = refusal.facts?.retryAfterMs;
  const manager = isBillingManager(ctx.role);
  const byok = isByokEligible(ctx);

  // Declined card: keep simple with single Update card CTA for managers.
  if (refusal.code === "auto_topup_declined") {
    const primaryMove = manager
      ? buildMove(
          "update_card",
          refusal,
          ctx,
          "Update card",
          billingUrl(ctx),
        )
      : buildMove("ask_owner", refusal, ctx, "Notify owner");
    const secondaryMove = !manager
      ? byok
        ? buildMove("use_byok", refusal, ctx)
        : buildMove("copy_message", refusal, ctx)
      : null;
    return {
      tone: "error",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove,
      secondaryMove,
      tertiaryLink: null,
      suppressDialog: false,
    };
  }

  // Platform capacity / MCPJam OpenRouter 429 (BA-104) or transient rate limit (BA-102):
  // Never offer paid CTAs.
  if (
    refusal.category === "platform_capacity" ||
    refusal.category === "rate_limit"
  ) {
    return {
      tone: "warning",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove: buildMove("retry_after_wait", refusal, ctx),
      secondaryMove: null,
      tertiaryLink: null,
      retryAfterMs,
      suppressDialog: false,
    };
  }

  // Account access (suspended / locked wallet): never offer top-up.
  if (refusal.category === "account_access") {
    return {
      tone: "error",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove: buildMove("contact_support", refusal, ctx),
      secondaryMove: null,
      tertiaryLink: null,
      suppressDialog: false,
    };
  }

  // Spend budget (BB-289): 2 CTAs aligned with billing patterns.
  if (refusal.category === "spend_budget") {
    if (manager) {
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: refusal.summary,
        primaryMove: buildMove(
          "raise_budget",
          refusal,
          ctx,
          "Open billing",
          billingUrl(ctx),
        ),
        secondaryMove: byok
          ? buildMove("use_byok", refusal, ctx)
          : buildMove(
              "view_usage",
              refusal,
              ctx,
              "View usage",
              billingUrl(ctx),
            ),
        tertiaryLink: null,
        suppressDialog: false,
      };
    }
    return {
      tone: "warning",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove: buildMove("ask_owner", refusal, ctx),
      secondaryMove: byok
        ? buildMove("use_byok", refusal, ctx)
        : buildMove("copy_message", refusal, ctx),
      tertiaryLink: null,
      suppressDialog: false,
    };
  }

  // Credits exhaustion / shortfall.
  if (refusal.category === "credits") {
    if (ctx.plan === "guest" || ctx.role === "guest") {
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: refusal.summary,
        primaryMove: buildMove("sign_in", refusal, ctx),
        secondaryMove: null,
        tertiaryLink: null,
        suppressDialog,
      };
    }

    if (ctx.plan === "enterprise") {
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: refusal.summary,
        primaryMove: buildMove("contact_support", refusal, ctx),
        secondaryMove: buildMove(
          "view_usage",
          refusal,
          ctx,
          "View usage",
          billingUrl(ctx),
        ),
        tertiaryLink: null,
        suppressDialog,
      };
    }

    // Free org
    if (ctx.plan === "free") {
      if (ctx.role === "owner") {
        return {
          tone: "warning",
          title: refusal.title,
          whatHappened: refusal.summary,
          primaryMove: buildMove(
            "upgrade_plan",
            refusal,
            ctx,
            "Upgrade to Pro",
            "/upgrade?plan=pro",
          ),
          secondaryMove: byok
            ? buildMove("use_byok", refusal, ctx)
            : buildMove("see_plans", refusal, ctx, "See plans", plansUrl(ctx)),
          tertiaryLink: null,
          suppressDialog,
        };
      }
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: refusal.summary,
        primaryMove: buildMove("ask_owner", refusal, ctx, "Request upgrade"),
        secondaryMove: byok
          ? buildMove("use_byok", refusal, ctx)
          : buildMove("copy_message", refusal, ctx),
        tertiaryLink: null,
        suppressDialog,
      };
    }

    // Pro org
    if (ctx.plan === "pro") {
      if (manager) {
        const canTopUp = ctx.topUpEligible ?? true;
        // Upgrade is always primary when paired with Buy credits.
        const primaryMove = buildMove(
          "upgrade_plan",
          refusal,
          ctx,
          "Upgrade to Team",
          "/upgrade?plan=team",
        );
        const secondaryMove = canTopUp
          ? buildMove(
              "buy_credits",
              refusal,
              ctx,
              "Buy credits",
              topUpUrl(ctx),
            )
          : byok
            ? buildMove("use_byok", refusal, ctx)
            : buildMove("see_plans", refusal, ctx, "See plans", plansUrl(ctx));
        const tertiaryLink =
          canTopUp && ctx.autoReloadOffOnRepeatCycle
            ? buildMove(
                "turn_on_auto_reload",
                refusal,
                ctx,
                "Or turn on auto-reload with a monthly limit",
                billingUrl(ctx),
              )
            : null;
        return {
          tone: "warning",
          title: refusal.title,
          whatHappened: refusal.summary,
          primaryMove,
          secondaryMove,
          tertiaryLink,
          suppressDialog,
        };
      }
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: refusal.summary,
        primaryMove: buildMove("ask_owner", refusal, ctx, "Request credits"),
        secondaryMove: byok
          ? buildMove("use_byok", refusal, ctx)
          : buildMove("copy_message", refusal, ctx),
        tertiaryLink: null,
        suppressDialog,
      };
    }

    // Team org
    if (manager) {
      const canTopUp = ctx.topUpEligible ?? true;
      const primaryMove = canTopUp
        ? buildMove(
            "buy_credits",
            refusal,
            ctx,
            "Buy credits",
            topUpUrl(ctx),
          )
        : buildMove(
            "view_usage",
            refusal,
            ctx,
            "View usage",
            billingUrl(ctx),
          );
      const secondaryMove =
        canTopUp && (ctx.autoReloadOff || ctx.autoReloadOffOnRepeatCycle)
          ? buildMove(
              "turn_on_auto_reload",
              refusal,
              ctx,
              "Turn on auto-reload",
              billingUrl(ctx),
            )
          : byok
            ? buildMove("use_byok", refusal, ctx)
            : buildMove(
                "view_usage",
                refusal,
                ctx,
                "View usage",
                billingUrl(ctx),
              );
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: refusal.summary,
        primaryMove,
        secondaryMove,
        tertiaryLink: null,
        suppressDialog,
      };
    }

    return {
      tone: "warning",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove: buildMove("ask_owner", refusal, ctx, "Request credits"),
      secondaryMove: byok
        ? buildMove("use_byok", refusal, ctx)
        : buildMove("copy_message", refusal, ctx),
      tertiaryLink: null,
      suppressDialog,
    };
  }

  // Plan limits (BA-100: native harness trial, generation quota, etc.)
  let primaryAction: LimitRefusalAction =
    refusal.recovery.primaryAction === "upgrade_plan" && !manager
      ? "ask_owner"
      : refusal.recovery.primaryAction;
  if (primaryAction === "use_byok" && !byok) {
    primaryAction = manager ? "upgrade_plan" : "ask_owner";
  }

  let secondaryAction: LimitRefusalAction | undefined =
    refusal.recovery.secondaryAction ??
    (manager ? "see_plans" : "copy_message");
  if (secondaryAction === "use_byok" && !byok) {
    secondaryAction = manager ? "see_plans" : "copy_message";
  }

  const fallbackUrlForAction = (
    action: LimitRefusalAction,
  ): string | undefined => {
    switch (action) {
      case "upgrade_plan":
        return "/upgrade";
      case "see_plans":
        return plansUrl(ctx);
      case "buy_credits":
        return topUpUrl(ctx);
      case "update_card":
      case "raise_budget":
      case "turn_on_auto_reload":
      case "view_usage":
        return billingUrl(ctx);
      default:
        return undefined;
    }
  };

  return {
    tone: "warning",
    title: refusal.title,
    whatHappened: refusal.summary,
    primaryMove: buildMove(
      primaryAction,
      refusal,
      ctx,
      undefined,
      fallbackUrlForAction(primaryAction),
    ),
    secondaryMove:
      secondaryAction && secondaryAction !== primaryAction
        ? buildMove(
            secondaryAction,
            refusal,
            ctx,
            undefined,
            fallbackUrlForAction(secondaryAction),
          )
        : null,
    tertiaryLink: null,
    retryAfterMs,
    suppressDialog: false,
  };
}
