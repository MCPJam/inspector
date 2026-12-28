import { Button } from "@mcpjam/design-system/button";
import { Progress } from "@mcpjam/design-system/progress";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Check, X } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { AnnouncementSpotlight } from "@/components/announcement-popups";
import { buildUpgradeRequestMail } from "@/components/billing/RequestUpgradeButton";
import type { UpgradeRequestRecipient } from "@/components/billing/RequestUpgradeButton";
import type { AutoTopupView } from "@/hooks/useAutoTopup";
import type { OrganizationPlan } from "@/hooks/useOrganizationBilling";
import { track } from "@/lib/analytics";
import { buildOrganizationPath } from "@/lib/app-navigation";
import { MCPJAM_HOSTED_APP_ORIGIN } from "@/lib/oauth/constants";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import {
  buildOwnerRequestCopyMessage,
  type CreditSpotlightCtaAction,
  type CreditSpotlightModel,
} from "./sidebar-credits-spotlight-model";

const ENTERPRISE_CONTACT_URL = "https://www.mcpjam.com/contact";
const HOSTED_ORIGIN =
  (import.meta.env.VITE_MCPJAM_HOSTED_ORIGIN as string | undefined)?.replace(
    /\/+$/,
    "",
  ) || MCPJAM_HOSTED_APP_ORIGIN;

type SendOwnerCreditRequestResult = {
  status: "sent" | "already_sent" | "no_recipients";
  recipientCount: number;
  primaryOwnerName: string | null;
};

const sendOwnerCreditRequestRef = makeFunctionReference<
  "mutation",
  {
    organizationId: string;
    requestKind: "credits" | "upgrade";
    creditState?: "low" | "empty";
  },
  SendOwnerCreditRequestResult
>("billing:sendOwnerCreditRequest");

export interface SidebarCreditsSpotlightProps {
  eligible: boolean;
  storageKey: string;
  organizationId: string | null;
  organizationName: string;
  plan?: OrganizationPlan;
  hasPurchaseHistory: boolean;
  autoTopupStatus?: AutoTopupView["status"];
  meterLabel: string;
  remaining: number;
  total: number;
  topUpRemaining?: number;
  resetAt?: number;
  resetText: string | null;
  model: CreditSpotlightModel;
  ownerRecipients: UpgradeRequestRecipient[];
  anchor: ReactNode;
  onCreateAccount?: () => void;
  onExplorePlans: () => void;
  onUpgradePlan?: (plan: "pro" | "team") => void;
  onBuyCredits: () => void;
  onOpenBilling: () => void;
  onOpenAutoReload?: () => void;
}

function readSeen(storageKey: string): boolean {
  try {
    return localStorage.getItem(storageKey) === "seen";
  } catch {
    return false;
  }
}

function writeSeen(storageKey: string): boolean {
  try {
    localStorage.setItem(storageKey, "seen");
    return true;
  } catch {
    return false;
  }
}

export function SidebarCreditsSpotlight({
  eligible,
  storageKey,
  organizationId,
  organizationName,
  plan,
  hasPurchaseHistory,
  autoTopupStatus,
  meterLabel,
  remaining,
  total,
  topUpRemaining = 0,
  resetAt,
  resetText,
  model,
  ownerRecipients,
  anchor,
  onCreateAccount,
  onExplorePlans,
  onUpgradePlan,
  onBuyCredits,
  onOpenBilling,
  onOpenAutoReload,
}: SidebarCreditsSpotlightProps) {
  const [dismissedKey, setDismissedKey] = useState<string | null>(() =>
    readSeen(storageKey) ? storageKey : null,
  );
  const [requestStatus, setRequestStatus] = useState<
    "idle" | "sending" | "sent"
  >("idle");
  const [sentOwnerName, setSentOwnerName] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const sendOwnerCreditRequest = useMutation(sendOwnerCreditRequestRef);
  const reactiveWarning = useMCPJamLimitDialogStore((state) => {
    if (model.creditState !== "empty") return null;
    const notice = state.isOpen ? state : state.pendingInput;
    if (!notice || notice.shortfall) return null;
    if (
      organizationId &&
      notice.organizationId &&
      notice.organizationId !== organizationId
    ) {
      return null;
    }
    return state.isOpen ? "shown" : "pending";
  });

  // Remember a visible dialog for this cycle, even after it closes. A pending
  // dialog only blocks the spotlight while we wait to see if it opens.
  if (reactiveWarning === "shown" && dismissedKey !== storageKey) {
    setDismissedKey(storageKey);
  }

  const isEligible =
    eligible && dismissedKey !== storageKey && reactiveWarning === null;

  const handleShown = useCallback(() => {
    writeSeen(storageKey);
    if (model.creditState === "empty") {
      useMCPJamLimitDialogStore
        .getState()
        .dismissProactiveOutOfCredits(organizationId, resetAt);
    }
    track("plan_limit_credit_spotlight_shown", {
      location: "sidebar_credits_spotlight",
      organization_id: organizationId ?? undefined,
      persona: model.persona,
      credit_state: model.creditState,
      plan: plan ?? (model.persona === "guest" ? "guest" : "unknown"),
      has_purchase_history: hasPurchaseHistory,
      auto_reload_status: autoTopupStatus ?? "unknown",
    });
  }, [
    storageKey,
    model.creditState,
    model.persona,
    organizationId,
    resetAt,
    plan,
    hasPurchaseHistory,
    autoTopupStatus,
  ]);

  const handleDismiss = useCallback(() => {
    writeSeen(storageKey);
    setDismissedKey(storageKey);
    if (model.creditState === "empty") {
      useMCPJamLimitDialogStore
        .getState()
        .dismissProactiveOutOfCredits(organizationId, resetAt);
    }
    track("plan_limit_credit_spotlight_dismissed", {
      location: "sidebar_credits_spotlight",
      organization_id: organizationId ?? undefined,
      persona: model.persona,
      credit_state: model.creditState,
      plan: plan ?? (model.persona === "guest" ? "guest" : "unknown"),
    });
  }, [
    storageKey,
    model.creditState,
    model.persona,
    organizationId,
    resetAt,
    plan,
  ]);

  const handleOwnerEmailRequest = async (
    requestKind: "credits" | "upgrade",
  ) => {
    if (!organizationId || requestStatus === "sending") return;
    setRequestStatus("sending");
    try {
      const res = await sendOwnerCreditRequest({
        organizationId,
        requestKind,
        creditState: model.creditState,
      });
      if (res.status === "sent" || res.status === "already_sent") {
        setRequestStatus("sent");
        setSentOwnerName(res.primaryOwnerName ?? model.primaryOwnerName);
        track("plan_limit_owner_request_sent", {
          location: "sidebar_credits_spotlight",
          organization_id: organizationId,
          request_kind: requestKind,
          credit_state: model.creditState,
          result_status: res.status,
        });
        return;
      }
      track("plan_limit_owner_request_sent", {
        location: "sidebar_credits_spotlight",
        organization_id: organizationId,
        request_kind: requestKind,
        credit_state: model.creditState,
        result_status: "no_recipients",
      });
      setRequestStatus("idle");
    } catch {
      // Fallback to mailto draft if the backend mutation is unavailable.
      const mailto = buildUpgradeRequestMail({
        recipients: ownerRecipients,
        organizationName,
        teamName: "Pro",
        origin: "credits",
        requestAction: requestKind === "credits" ? "buyCredits" : "upgrade",
      });
      track("plan_limit_owner_request_sent", {
        location: "sidebar_credits_spotlight",
        organization_id: organizationId,
        request_kind: requestKind,
        credit_state: model.creditState,
        result_status: "fallback_mailto",
      });
      setRequestStatus("idle");
      if (mailto) {
        window.location.assign(mailto);
      }
    }
  };

  const handleCopyMessage = async (requestKind: "credits" | "upgrade") => {
    const targetPath = organizationId
      ? requestKind === "upgrade"
        ? buildOrganizationPath(organizationId, "plans")
        : `${buildOrganizationPath(organizationId, "billing")}?topup=open`
      : "/billing";
    const origin = window.isElectron ? HOSTED_ORIGIN : window.location.origin;
    const actionUrl = `${origin}${targetPath}`;
    const text = buildOwnerRequestCopyMessage({
      requestKind,
      organizationName,
      creditState: model.creditState,
      actionUrl,
    });
    let didCopy = false;
    try {
      await navigator.clipboard.writeText(text);
      didCopy = true;
    } catch {
      didCopy = false;
    }
    if (didCopy) {
      setCopied(true);
      track("plan_limit_owner_request_copied", {
        location: "sidebar_credits_spotlight",
        organization_id: organizationId ?? undefined,
        request_kind: requestKind,
        credit_state: model.creditState,
      });
    }
  };

  const runAction = (
    action: CreditSpotlightCtaAction,
    slot: "primary" | "secondary" | "tertiary",
  ) => {
    track("plan_limit_credit_spotlight_cta_clicked", {
      location: "sidebar_credits_spotlight",
      organization_id: organizationId ?? undefined,
      persona: model.persona,
      credit_state: model.creditState,
      plan: plan ?? (model.persona === "guest" ? "guest" : "unknown"),
      cta_action: action,
      cta_slot: slot,
    });

    switch (action) {
      case "create_account":
        setDismissedKey(storageKey);
        onCreateAccount?.();
        return;
      case "see_plans":
        setDismissedKey(storageKey);
        onExplorePlans();
        return;
      case "upgrade_pro":
        setDismissedKey(storageKey);
        if (onUpgradePlan) {
          onUpgradePlan("pro");
        } else {
          onExplorePlans();
        }
        return;
      case "upgrade_team":
        setDismissedKey(storageKey);
        if (onUpgradePlan) {
          onUpgradePlan("team");
        } else {
          onExplorePlans();
        }
        return;
      case "buy_credits":
        setDismissedKey(storageKey);
        onBuyCredits();
        return;
      case "auto_reload":
      case "update_card":
        setDismissedKey(storageKey);
        if (onOpenAutoReload) {
          onOpenAutoReload();
        } else {
          onOpenBilling();
        }
        return;
      case "view_usage":
        setDismissedKey(storageKey);
        onOpenBilling();
        return;
      case "contact_support":
        setDismissedKey(storageKey);
        window.open(ENTERPRISE_CONTACT_URL, "_blank", "noopener,noreferrer");
        return;
      case "request_upgrade":
        void handleOwnerEmailRequest("upgrade");
        return;
      case "request_credits":
        void handleOwnerEmailRequest("credits");
        return;
      case "copy_message":
        void handleCopyMessage(model.ownerRequestKind ?? "credits");
        return;
    }
  };

  const percent =
    total > 0 ? Math.min(100, Math.max(0, (remaining / total) * 100)) : 0;
  const isOwnerRequestPrimary =
    model.primaryCta.action === "request_upgrade" ||
    model.primaryCta.action === "request_credits";
  const primaryLabel =
    isOwnerRequestPrimary && requestStatus === "sent"
      ? sentOwnerName
        ? `Sent to ${sentOwnerName}`
        : "Request sent"
      : isOwnerRequestPrimary && requestStatus === "sending"
        ? "Sending..."
        : model.primaryCta.label;

  return (
    <AnnouncementSpotlight
      eligible={isEligible}
      anchor={anchor}
      onShown={handleShown}
      onDismiss={handleDismiss}
      side="right"
      align="end"
      sideOffset={10}
      className="w-80 p-4"
      data-testid="sidebar-credits-spotlight"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-semibold leading-snug text-popover-foreground">
            {model.headline}
          </h3>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss credits notice"
            className="-mr-1 -mt-1 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-xs font-medium text-popover-foreground">
              {meterLabel}
            </span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">
              <span className="text-sm font-semibold text-popover-foreground">
                {remaining.toLocaleString()}
              </span>
              <span className="text-xs text-muted-foreground">
                {" "}
                / {total.toLocaleString()} left
              </span>
            </span>
          </div>
          <Progress
            value={percent}
            aria-label={meterLabel}
            aria-valuenow={percent}
            aria-valuetext={`${remaining.toLocaleString()} / ${total.toLocaleString()} left`}
            className="h-1.5 bg-primary/15"
          />
          {resetText ? (
            <span className="text-xs text-muted-foreground">{resetText}</span>
          ) : null}
          {topUpRemaining > 0 ? (
            <div
              className="flex items-baseline justify-between gap-3 pt-1"
              data-testid="sidebar-credits-spotlight-topup"
            >
              <span className="text-xs font-medium text-popover-foreground">
                Top-up credits
              </span>
              <span className="shrink-0 whitespace-nowrap tabular-nums">
                <span className="text-sm font-semibold text-popover-foreground">
                  {topUpRemaining.toLocaleString()}
                </span>
                <span className="text-xs text-muted-foreground"> left</span>
              </span>
            </div>
          ) : null}
        </div>

        <p className="text-xs leading-relaxed text-popover-foreground">
          {model.body}
        </p>

        <div className="flex gap-2">
          {model.secondaryCta ? (
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              onClick={() => runAction(model.secondaryCta!.action, "secondary")}
            >
              {model.secondaryCta.action === "copy_message" && copied ? (
                <>
                  <Check className="mr-1 size-3.5" aria-hidden="true" />
                  Copied
                </>
              ) : (
                model.secondaryCta.label
              )}
            </Button>
          ) : null}
          <Button
            size="sm"
            className="flex-1"
            disabled={
              isOwnerRequestPrimary &&
              (requestStatus === "sending" || requestStatus === "sent")
            }
            onClick={() => runAction(model.primaryCta.action, "primary")}
          >
            {isOwnerRequestPrimary && requestStatus === "sent" ? (
              <Check className="mr-1 size-3.5" aria-hidden="true" />
            ) : null}
            {primaryLabel}
          </Button>
        </div>

        {model.tertiaryLink ? (
          <div className="text-center">
            <button
              type="button"
              onClick={() => runAction(model.tertiaryLink!.action, "tertiary")}
              className="text-xs font-medium text-primary hover:underline"
            >
              {model.tertiaryLink.label}
            </button>
          </div>
        ) : null}
      </div>
    </AnnouncementSpotlight>
  );
}
