import type { AutoTopupView } from "@/hooks/useAutoTopup";
import type { CreditBalanceState } from "@/hooks/useCreditBalance";
import type { OrganizationPlan } from "@/hooks/useOrganizationBilling";

export type CreditSpotlightState = "low" | "empty";

export type CreditSpotlightPersona =
  | "guest"
  | "declined_card"
  | "free_owner"
  | "free_member"
  | "pro_owner_first"
  | "pro_owner_repeat"
  | "team_owner"
  | "paid_member"
  | "enterprise";

export type CreditSpotlightCtaAction =
  | "create_account"
  | "see_plans"
  | "upgrade_pro"
  | "upgrade_team"
  | "buy_credits"
  | "auto_reload"
  | "update_card"
  | "request_upgrade"
  | "request_credits"
  | "copy_message"
  | "contact_support"
  | "view_usage";

export interface CreditSpotlightCta {
  label: string;
  action: CreditSpotlightCtaAction;
}

export interface CreditSpotlightModel {
  persona: CreditSpotlightPersona;
  creditState: CreditSpotlightState;
  headline: string;
  body: string;
  primaryCta: CreditSpotlightCta;
  secondaryCta: CreditSpotlightCta | null;
  tertiaryLink: CreditSpotlightCta | null;
  ownerRequestKind: "credits" | "upgrade" | null;
  primaryOwnerName: string | null;
}

export interface ResolveCreditSpotlightInput {
  creditState: CreditSpotlightState;
  isGuest: boolean;
  plan?: OrganizationPlan;
  organizationName?: string | null;
  isOwner?: boolean;
  canManageBilling?: boolean;
  canBuyCredits: boolean;
  hasPurchaseHistory: boolean;
  autoTopupAvailable?: boolean;
  autoTopupStatus?: AutoTopupView["status"];
  autoTopupPaymentIssue?: AutoTopupView["paymentIssue"];
  resetText: string | null;
  primaryOwnerName: string | null;
}

function lowerFirst(value: string): string {
  return value.length > 0 ? value[0].toLowerCase() + value.slice(1) : value;
}

function pluralizeResetPhrase(value: string): string {
  const lowered = lowerFirst(value);
  if (/^resets\b/.test(lowered)) return lowered.replace(/^resets\b/, "reset");
  if (/^renews\b/.test(lowered)) return lowered.replace(/^renews\b/, "renew");
  return lowered;
}

function resetSentence(prefix: string, resetText: string | null): string {
  if (!resetText) return "";
  return ` Otherwise your ${prefix} ${pluralizeResetPhrase(resetText)}.`;
}

export function resolveCreditSpotlightModel(
  input: ResolveCreditSpotlightInput,
): CreditSpotlightModel {
  const {
    creditState,
    isGuest,
    plan,
    organizationName,
    isOwner,
    canManageBilling,
    canBuyCredits,
    hasPurchaseHistory,
    autoTopupStatus,
    autoTopupPaymentIssue,
    resetText,
    primaryOwnerName,
  } = input;
  const isEmpty = creditState === "empty";
  const orgName = organizationName?.trim() || "your organization";
  const ownerLabel = primaryOwnerName?.trim() || "an organization owner";

  if (isGuest) {
    return {
      persona: "guest",
      creditState,
      headline: isEmpty
        ? "Out of guest credits"
        : "Guest credits are running low",
      body: "Create a free account for 200 daily credits and saved work.",
      primaryCta: { label: "Create free account", action: "create_account" },
      secondaryCta: { label: "See plans", action: "see_plans" },
      tertiaryLink: null,
      ownerRequestKind: null,
      primaryOwnerName: null,
    };
  }

  if ((canManageBilling || canBuyCredits) && autoTopupStatus === "needs_attention") {
    if (autoTopupPaymentIssue === "payment_failed" || !autoTopupPaymentIssue) {
      return {
        persona: "declined_card",
        creditState,
        headline: "Auto-reload is paused",
        body: isEmpty
          ? "Your saved card was declined, so auto-reload is paused and your balance reached 0. Update your card to resume."
          : "Your saved card was declined, so auto-reload could not refill credits. Update your card to turn auto-reload back on.",
        primaryCta: { label: "Update card", action: "update_card" },
        secondaryCta: null,
        tertiaryLink: null,
        ownerRequestKind: null,
        primaryOwnerName: null,
      };
    }

    if (autoTopupPaymentIssue === "balance_still_low") {
      return {
        persona: "declined_card",
        creditState,
        headline: "Auto-reload is paused",
        body: "Credits are still low after your last refill. Review usage in Billing before turning auto-reload back on.",
        primaryCta: { label: "View usage", action: "view_usage" },
        secondaryCta: null,
        tertiaryLink: null,
        ownerRequestKind: null,
        primaryOwnerName: null,
      };
    }

    return {
      persona: "declined_card",
      creditState,
      headline: "Auto-reload payment under review",
      body: "Your last auto-reload payment needs review before refills can resume. Contact support instead of retrying the payment.",
      primaryCta: { label: "Contact support", action: "contact_support" },
      secondaryCta: null,
      tertiaryLink: null,
      ownerRequestKind: null,
      primaryOwnerName: null,
    };
  }

  if (plan === "enterprise") {
    return {
      persona: "enterprise",
      creditState,
      headline: isEmpty ? "Out of credits" : "Running low on credits",
      body: `Contact your account team to add credits to ${orgName}.`,
      primaryCta: { label: "Contact support", action: "contact_support" },
      secondaryCta: { label: "View usage", action: "view_usage" },
      tertiaryLink: null,
      ownerRequestKind: null,
      primaryOwnerName: null,
    };
  }

  if (plan === "free" || !plan) {
    if (isOwner || canManageBilling) {
      return {
        persona: "free_owner",
        creditState,
        headline: isEmpty
          ? "Out of daily credits"
          : "Daily credits are running low",
        body: `Upgrade to Pro for 5,000 monthly credits.${resetSentence("daily credits", resetText)}`,
        primaryCta: { label: "Upgrade to Pro", action: "upgrade_pro" },
        secondaryCta: { label: "See plans", action: "see_plans" },
        tertiaryLink: null,
        ownerRequestKind: null,
        primaryOwnerName: null,
      };
    }

    return {
      persona: "free_member",
      creditState,
      headline: isEmpty
        ? "Out of daily credits"
        : "Daily credits are running low",
      body: `Ask ${ownerLabel} to upgrade ${orgName}.${resetSentence("daily credits", resetText)}`,
      primaryCta: { label: "Request upgrade", action: "request_upgrade" },
      secondaryCta: { label: "Copy message", action: "copy_message" },
      tertiaryLink: null,
      ownerRequestKind: "upgrade",
      primaryOwnerName,
    };
  }

  if (!canManageBilling && !canBuyCredits) {
    return {
      persona: "paid_member",
      creditState,
      headline: isEmpty
        ? "Out of monthly credits"
        : "Monthly credits are running low",
      body: `Ask ${ownerLabel} to add credits for ${orgName}.${resetSentence("shared credits", resetText)}`,
      primaryCta: { label: "Request credits", action: "request_credits" },
      secondaryCta: { label: "Copy message", action: "copy_message" },
      tertiaryLink: null,
      ownerRequestKind: "credits",
      primaryOwnerName,
    };
  }

  const canOfferAutoReload =
    canBuyCredits &&
    input.autoTopupAvailable === true &&
    (autoTopupStatus === "not_configured" ||
      autoTopupStatus === "not_active" ||
      autoTopupStatus === "awaiting_card" ||
      autoTopupStatus === "paused");

  if (plan === "pro") {
    if (!canManageBilling) {
      const showAutoReload = hasPurchaseHistory && canOfferAutoReload;
      return {
        persona: showAutoReload ? "pro_owner_repeat" : "pro_owner_first",
        creditState,
        headline: isEmpty
          ? "Out of monthly credits"
          : showAutoReload
            ? "Running low on credits again"
            : "Running low on monthly credits",
        body: isEmpty
          ? `Buy extra credits to resume.${resetSentence("5,000 monthly credits", resetText)}`
          : `Buy extra credits now to keep going.${resetSentence("5,000 monthly credits", resetText)}`,
        primaryCta: { label: "Buy credits", action: "buy_credits" },
        secondaryCta: showAutoReload
          ? { label: "Turn on auto-reload", action: "auto_reload" }
          : { label: "View usage", action: "view_usage" },
        tertiaryLink: null,
        ownerRequestKind: null,
        primaryOwnerName: null,
      };
    }

    const showRepeatThreeCtas = hasPurchaseHistory && canOfferAutoReload;
    if (showRepeatThreeCtas) {
      return {
        persona: "pro_owner_repeat",
        creditState,
        headline: isEmpty
          ? "Out of monthly credits"
          : "Running low on credits again",
        body: isEmpty
          ? `Upgrade to Team for 50,000 monthly credits, or buy extra credits to resume.${resetSentence("monthly credits", resetText)}`
          : `Upgrade to Team for 50,000 monthly credits, or buy extra credits now.${resetSentence("monthly credits", resetText)}`,
        primaryCta: { label: "Upgrade to Team", action: "upgrade_team" },
        secondaryCta: { label: "Buy credits", action: "buy_credits" },
        tertiaryLink: {
          label: "Or turn on auto-reload with a monthly limit",
          action: "auto_reload",
        },
        ownerRequestKind: null,
        primaryOwnerName: null,
      };
    }

    return {
      persona: "pro_owner_first",
      creditState,
      headline: isEmpty
        ? "Out of monthly credits"
        : "Running low on monthly credits",
      body: isEmpty
        ? `Upgrade to Team for 50,000 monthly credits, or buy extra credits to resume.${resetSentence("5,000 monthly credits", resetText)}`
        : `Upgrade to Team for 50,000 monthly credits, or buy extra credits now.${resetSentence("5,000 monthly credits", resetText)}`,
      primaryCta: { label: "Upgrade to Team", action: "upgrade_team" },
      secondaryCta: canBuyCredits
        ? { label: "Buy credits", action: "buy_credits" }
        : { label: "See plans", action: "see_plans" },
      tertiaryLink: null,
      ownerRequestKind: null,
      primaryOwnerName: null,
    };
  }

  // Team owner / admin
  if (canOfferAutoReload) {
    return {
      persona: "team_owner",
      creditState,
      headline: isEmpty ? "Out of team credits" : "Team credits are running low",
      body: isEmpty
        ? `Buy credits to resume, or turn on auto-reload with a monthly limit for next time.${resetSentence("50,000 monthly credits", resetText)}`
        : `Buy credits now, or turn on auto-reload with a monthly limit so your team does not pause.${resetSentence("50,000 monthly credits", resetText)}`,
      primaryCta: { label: "Buy credits", action: "buy_credits" },
      secondaryCta: { label: "Turn on auto-reload", action: "auto_reload" },
      tertiaryLink: null,
      ownerRequestKind: null,
      primaryOwnerName: null,
    };
  }

  return {
    persona: "team_owner",
    creditState,
    headline: isEmpty ? "Out of team credits" : "Team credits are running low",
    body: `Buy extra credits now to keep your team moving.${resetSentence("50,000 monthly credits", resetText)}`,
    primaryCta: canBuyCredits
      ? { label: "Buy credits", action: "buy_credits" }
      : { label: "View usage", action: "view_usage" },
    secondaryCta: canBuyCredits
      ? { label: "View usage", action: "view_usage" }
      : null,
    tertiaryLink: null,
    ownerRequestKind: null,
    primaryOwnerName: null,
  };
}

export function resolveCreditSpotlightResetAt(
  balance: CreditBalanceState | undefined,
): number {
  if (!balance) return 0;
  const isMonthly =
    balance.billingModel === "monthly_per_seat" ||
    balance.billingModel === "monthly_flat";
  return isMonthly ? (balance.monthlyResetAt ?? 0) : balance.freeDailyResetAt;
}

export function creditSpotlightStorageKey(
  scopeKey: string,
  resetAt: number,
  creditState: CreditSpotlightState,
): string {
  // Bucket resetAt to the hour so minor server clock jitter does not re-fire
  // the same cycle's spotlight.
  const cycleBucket = resetAt > 0 ? Math.floor(resetAt / (60 * 60 * 1000)) : 0;
  return `mcpjam:credits-spotlight-seen:${scopeKey}:${cycleBucket}:${creditState}`;
}

export function buildOwnerRequestCopyMessage(args: {
  requestKind: "credits" | "upgrade";
  organizationName: string;
  creditState: CreditSpotlightState;
  actionUrl: string;
}): string {
  const stateLabel =
    args.creditState === "empty" ? "out of credits" : "running low on credits";
  if (args.requestKind === "upgrade") {
    return `${args.organizationName} is ${stateLabel} on MCPJam. Could you upgrade our plan here? ${args.actionUrl}`;
  }
  return `${args.organizationName} is ${stateLabel} on MCPJam. Could you add credits here? ${args.actionUrl}`;
}
