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

export function formatBillingRequestNotice(buttonLabel: string): string {
  return `${buttonLabel} emails whoever manages billing for your organization.`;
}

function withAskOwnerNotice(
  summary: string,
  primaryMove: ResolvedLimitMove | null,
  secondaryMove: ResolvedLimitMove | null,
): string {
  const askMove =
    primaryMove?.action === "ask_owner"
      ? primaryMove
      : secondaryMove?.action === "ask_owner"
        ? secondaryMove
        : null;
  if (!askMove) return summary;
  const notice = formatBillingRequestNotice(askMove.label);
  if (summary.includes(notice)) return summary;
  const trimmed = summary.trim();
  if (!trimmed) return notice;
  const separator = /[.!?]$/.test(trimmed) ? " " : ". ";
  return `${trimmed}${separator}${notice}`;
}

function stripApiKeySentence(summary: string): string {
  return summary
    .replace(/\s*[^.!?]*\bAPI key\b[^.!?]*[.!?]?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatCreditsSummary(
  summary: string,
  ctx: LimitViewerContext,
  primaryMove: ResolvedLimitMove | null,
  secondaryMove: ResolvedLimitMove | null,
): string {
  const hasByok =
    primaryMove?.action === "use_byok" || secondaryMove?.action === "use_byok";
  let text = hasByok ? summary.trim() : stripApiKeySentence(summary);
  if (ctx.plan === "free") {
    text = text.replace(
      /for this billing period\.?/gi,
      "today. Free credits reset daily.",
    );
    if (!/reset/i.test(text) && /out of|used all/i.test(text)) {
      text = `${text.replace(/[.!?]*$/, "")}. Free credits reset daily.`;
    }
  }
  return text;
}

export function buildLimitCopyMessage(
  refusal: LimitRefusal | null | undefined,
  ctx?: Pick<LimitViewerContext, "plan">,
): string {
  if (!refusal) {
    return "We hit a limit in MCPJam. Could you review our organization plan or credits so we can continue?";
  }
  if (refusal.code === "auto_topup_declined") {
    return "Our MCPJam auto-reload card was declined and refills are paused. Could you update the billing card so we can keep running?";
  }
  if (refusal.category === "spend_budget") {
    return "Our organization hit its MCPJam spend limit. Could you review the spend cap or contact MCPJam support so we can continue?";
  }
  if (refusal.code === "native_harness_trial_exhausted") {
    return "Our organization used its free native harness runs in MCPJam. Could you upgrade our plan to Pro so we can keep using native harnesses?";
  }
  if (refusal.code === "ai_analysis_quota_exceeded") {
    return "Our organization used today's 25 free AI analyses in MCPJam. Could you upgrade our plan to Pro for unlimited daily AI analysis?";
  }
  if (refusal.code === "generation_rate_limited") {
    return "Our organization used today's 50 free test-case generations in MCPJam. Could you upgrade our plan to Pro for unlimited daily generations?";
  }
  if (refusal.category === "credits") {
    return ctx?.plan === "free"
      ? "Our organization ran out of free MCPJam credits. Could you upgrade our plan to Pro so we can continue?"
      : "Our organization ran out of MCPJam credits. Could you add credits or update our plan so we can continue?";
  }
  return `We hit a limit in MCPJam (${refusal.title}). Could you review our organization plan or credits so we can continue?`;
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
      return "Contact support";
    case "view_usage":
      return "View usage";
    case "ask_owner":
      if (refusal.category === "spend_budget") {
        return "Ask to update";
      }
      if (refusal.code === "auto_topup_declined") {
        return "Ask to update card";
      }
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
      return "Create free account";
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
function resolveMemberPresentation(
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
  options: {
    title?: string;
    summaryOverride?: string;
    tone?: "warning" | "error";
    byok: boolean;
    suppressDialog: boolean;
    retryAfterMs?: number;
    preferSwitchHarness?: boolean;
  },
): ResolvedLimitPresentation {
  const askLabel = defaultLabelForAction("ask_owner", refusal, ctx);
  const primaryMove = options.preferSwitchHarness
    ? buildMove("switch_harness", refusal, ctx)
    : buildMove("ask_owner", refusal, ctx, askLabel);
  const secondaryMove = options.preferSwitchHarness
    ? buildMove("ask_owner", refusal, ctx, askLabel)
    : options.byok
      ? buildMove("use_byok", refusal, ctx)
      : buildMove("copy_message", refusal, ctx);
  const rawSummary = options.summaryOverride ?? refusal.summary;
  const baseSummary =
    refusal.category === "credits" && refusal.code !== "auto_topup_declined"
      ? formatCreditsSummary(rawSummary, ctx, primaryMove, secondaryMove)
      : rawSummary;
  return {
    tone: options.tone ?? "warning",
    title: options.title ?? refusal.title,
    whatHappened: withAskOwnerNotice(
      baseSummary,
      primaryMove,
      secondaryMove,
    ),
    primaryMove,
    secondaryMove,
    tertiaryLink: null,
    ...(options.retryAfterMs !== undefined
      ? { retryAfterMs: options.retryAfterMs }
      : {}),
    suppressDialog: options.suppressDialog,
  };
}

export function resolveLimitPresentation(
  refusal: LimitRefusal,
  ctx: LimitViewerContext,
): ResolvedLimitPresentation {
  const suppressDialog = shouldSuppressCreditDialog(refusal, ctx);
  const retryAfterMs = refusal.facts?.retryAfterMs;
  const manager = isBillingManager(ctx.role);
  const byok = isByokEligible(ctx);

  // Declined card: headline "Auto-reload is paused" per the Decision Matrix.
  if (refusal.code === "auto_topup_declined") {
    if (!manager) {
      return resolveMemberPresentation(refusal, ctx, {
        title: "Auto-reload is paused",
        summaryOverride: byok
          ? "Your organization's card was declined, so automatic refills are paused. Use your own API key for Playground model calls."
          : "Your organization's card was declined, so automatic refills are paused.",
        tone: "error",
        byok,
        suppressDialog: false,
      });
    }
    return {
      tone: "error",
      title: "Auto-reload is paused",
      whatHappened:
        "Your organization's card was declined, so automatic refills are paused. Update the card to resume.",
      primaryMove: buildMove("update_card", refusal, ctx, "Update card", billingUrl(ctx)),
      secondaryMove: null,
      tertiaryLink: null,
      suppressDialog: false,
    };
  }

  // Platform capacity / transient rate limit: never offer paid CTAs.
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

  // Spend budget (API-configured cap): kept distinct from credits exhaustion
  // so an org with a cap set never reads "Out of MCPJam credits".
  if (refusal.category === "spend_budget") {
    const capTitle =
      refusal.title && !/out of mcpjam credits/i.test(refusal.title)
        ? refusal.title
        : "Organization spend limit reached";
    if (ctx.plan === "guest" || ctx.role === "guest") {
      return {
        tone: "warning",
        title: capTitle,
        whatHappened: refusal.summary,
        primaryMove: null,
        secondaryMove: null,
        tertiaryLink: null,
        suppressDialog: false,
      };
    }
    if (!manager) {
      return resolveMemberPresentation(refusal, ctx, {
        title: capTitle,
        byok,
        suppressDialog: false,
      });
    }
    return {
      tone: "warning",
      title: capTitle,
      whatHappened: refusal.summary,
      primaryMove: buildMove("contact_support", refusal, ctx),
      secondaryMove: byok
        ? buildMove("use_byok", refusal, ctx)
        : buildMove("view_usage", refusal, ctx, "View usage", billingUrl(ctx)),
      tertiaryLink: null,
      suppressDialog: false,
    };
  }

  // Credits exhaustion / shortfall.
  if (refusal.category === "credits") {
    if (ctx.plan === "guest" || ctx.role === "guest") {
      const primaryMove = buildMove("sign_in", refusal, ctx, "Create free account");
      const secondaryMove = buildMove("see_plans", refusal, ctx, "See plans", plansUrl(ctx));
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
        primaryMove,
        secondaryMove,
        tertiaryLink: null,
        suppressDialog,
      };
    }

    if (ctx.plan === "enterprise") {
      if (!manager) {
        return resolveMemberPresentation(refusal, ctx, { byok, suppressDialog });
      }
      const primaryMove = buildMove("contact_support", refusal, ctx);
      const secondaryMove = buildMove("view_usage", refusal, ctx, "View usage", billingUrl(ctx));
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
        primaryMove,
        secondaryMove,
        tertiaryLink: null,
        suppressDialog,
      };
    }

    if (ctx.plan === "free") {
      if (ctx.role !== "owner") {
        return resolveMemberPresentation(refusal, ctx, { byok, suppressDialog });
      }
      const primaryMove = buildMove("upgrade_plan", refusal, ctx, "Upgrade to Pro", "/upgrade?plan=pro");
      const secondaryMove = byok
        ? buildMove("use_byok", refusal, ctx)
        : buildMove("see_plans", refusal, ctx, "See plans", plansUrl(ctx));
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
        primaryMove,
        secondaryMove,
        tertiaryLink: null,
        suppressDialog,
      };
    }

    if (!manager) {
      return resolveMemberPresentation(refusal, ctx, { byok, suppressDialog });
    }

    const canTopUp = ctx.topUpEligible ?? true;
    if (ctx.plan === "pro") {
      const primaryMove = buildMove("upgrade_plan", refusal, ctx, "Upgrade to Team", "/upgrade?plan=team");
      const secondaryMove = canTopUp
        ? buildMove("buy_credits", refusal, ctx, "Buy credits", topUpUrl(ctx))
        : byok
          ? buildMove("use_byok", refusal, ctx)
          : buildMove("see_plans", refusal, ctx, "See plans", plansUrl(ctx));
      const tertiaryLink =
        canTopUp && ctx.autoReloadOffOnRepeatCycle
          ? buildMove("turn_on_auto_reload", refusal, ctx, "Or turn on auto-reload with a monthly limit", billingUrl(ctx))
          : null;
      return {
        tone: "warning",
        title: refusal.title,
        whatHappened: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
        primaryMove,
        secondaryMove,
        tertiaryLink,
        suppressDialog,
      };
    }

    // Team org manager
    const primaryMove = canTopUp
      ? buildMove("buy_credits", refusal, ctx, "Buy credits", topUpUrl(ctx))
      : buildMove("view_usage", refusal, ctx, "View usage", billingUrl(ctx));
    const secondaryMove =
      canTopUp && (ctx.autoReloadOff || ctx.autoReloadOffOnRepeatCycle)
        ? buildMove("turn_on_auto_reload", refusal, ctx, "Turn on auto-reload", billingUrl(ctx))
        : byok
          ? buildMove("use_byok", refusal, ctx)
          : buildMove("view_usage", refusal, ctx, "View usage", billingUrl(ctx));
    return {
      tone: "warning",
      title: refusal.title,
      whatHappened: formatCreditsSummary(refusal.summary, ctx, primaryMove, secondaryMove),
      primaryMove,
      secondaryMove,
      tertiaryLink: null,
      suppressDialog,
    };
  }

  // Plan limits (native harness trial, generation quota, daily AI analysis).
  if (ctx.plan === "guest" || ctx.role === "guest") {
    return {
      tone: "warning",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove: buildMove("sign_in", refusal, ctx, "Create free account"),
      secondaryMove: buildMove("see_plans", refusal, ctx, "See plans", plansUrl(ctx)),
      tertiaryLink: null,
      retryAfterMs,
      suppressDialog: false,
    };
  }

  const hasSwitchHarness = refusal.recovery.secondaryAction === "switch_harness";

  if (!manager) {
    return resolveMemberPresentation(refusal, ctx, {
      byok: false,
      suppressDialog: false,
      retryAfterMs,
      preferSwitchHarness: hasSwitchHarness,
    });
  }

  if (ctx.plan === "enterprise" || ctx.plan === "team") {
    return {
      tone: "warning",
      title: refusal.title,
      whatHappened: refusal.summary,
      primaryMove: hasSwitchHarness && ctx.plan === "team"
        ? buildMove("switch_harness", refusal, ctx)
        : buildMove("contact_support", refusal, ctx),
      secondaryMove:
        hasSwitchHarness && ctx.plan === "enterprise"
          ? buildMove("switch_harness", refusal, ctx)
          : buildMove("view_usage", refusal, ctx, "View usage", billingUrl(ctx)),
      tertiaryLink: null,
      retryAfterMs,
      suppressDialog: false,
    };
  }

  let primaryAction: LimitRefusalAction = refusal.recovery.primaryAction;
  if (primaryAction === "use_byok" && !byok) primaryAction = "upgrade_plan";

  let secondaryAction: LimitRefusalAction | undefined =
    refusal.recovery.secondaryAction ?? "see_plans";
  if (secondaryAction === "use_byok" && !byok) secondaryAction = "see_plans";

  const fallbackUrlForAction = (action: LimitRefusalAction): string | undefined => {
    switch (action) {
      case "upgrade_plan":
        return ctx.plan === "pro" ? "/upgrade?plan=team" : "/upgrade?plan=pro";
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

  const primaryMove = buildMove(primaryAction, refusal, ctx, undefined, fallbackUrlForAction(primaryAction));
  const secondaryMove =
    secondaryAction && secondaryAction !== primaryAction
      ? buildMove(secondaryAction, refusal, ctx, undefined, fallbackUrlForAction(secondaryAction))
      : null;

  return {
    tone: "warning",
    title: refusal.title,
    whatHappened: withAskOwnerNotice(refusal.summary, primaryMove, secondaryMove),
    primaryMove,
    secondaryMove,
    tertiaryLink: null,
    retryAfterMs,
    suppressDialog: false,
  };
}
