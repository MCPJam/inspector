import { useCallback } from "react";
import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  buildLimitCopyMessage,
  type LimitRefusal,
  type LimitViewerPlan,
  type ResolvedLimitMove,
} from "@/shared/limit-refusal";
import { navigateApp } from "@/lib/app-navigation";
import { openUpgradePage } from "@/components/billing/upgrade/open-upgrade-page";
import { toast } from "@/lib/toast";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { useModelPickerIntentStore } from "@/stores/model-picker-intent-store";

type OwnerCreditRequestKind =
  | "credits"
  | "upgrade"
  | "update_card"
  | "spend_limit";

type OwnerCreditRequestResult = {
  status: "sent" | "already_sent" | "no_recipients";
  recipientCount: number;
  primaryOwnerName: string | null;
};

const sendOwnerCreditRequestRef = makeFunctionReference<
  "mutation",
  {
    organizationId: string;
    requestKind: OwnerCreditRequestKind;
    creditState?: "low" | "empty";
  },
  OwnerCreditRequestResult
>("billing:sendOwnerCreditRequest");

export function resolveOwnerLimitRequestKind(
  refusal?: LimitRefusal | null,
  plan?: LimitViewerPlan,
): OwnerCreditRequestKind {
  if (refusal?.category === "spend_budget") return "spend_limit";
  if (
    refusal?.code === "auto_topup_declined" ||
    refusal?.recovery.primaryAction === "update_card"
  ) {
    return "update_card";
  }
  if (plan === "free" || refusal?.category === "plan_limit") {
    return "upgrade";
  }
  return "credits";
}

export function useSendOwnerLimitRequest(options: {
  organizationId?: string | null;
  plan?: LimitViewerPlan;
  refusal?: LimitRefusal | null;
}): ((overrideRefusal?: LimitRefusal | null) => Promise<boolean>) | undefined {
  const sendRequest = useMutation(sendOwnerCreditRequestRef);
  const { organizationId, plan, refusal } = options;
  return useCallback(
    async (overrideRefusal?: LimitRefusal | null) => {
      if (!organizationId) return false;
      const requestKind = resolveOwnerLimitRequestKind(
        overrideRefusal ?? refusal,
        plan,
      );
      return sendRequest({
        organizationId,
        requestKind,
        creditState: "empty",
      }).then(
        (result) => {
          if (result.status === "sent") {
            toast.success(
              result.primaryOwnerName
                ? `Sent email to ${result.primaryOwnerName}`
                : "Sent email to your organization owner",
            );
            return true;
          }
          if (result.status === "already_sent") {
            toast.info(
              "Already sent a request to your organization owner today",
            );
            return false;
          }
          toast.info(
            "No billing contact email found for this organization. Reach out to whoever manages billing.",
          );
          return false;
        },
        () => {
          toast.error(
            "Couldn't send request email. Reach out to whoever manages billing.",
          );
          return false;
        },
      );
    },
    [organizationId, plan, refusal, sendRequest],
  );
}

export interface LimitNoticeActionHandlers {
  organizationId?: string | null;
  refusal?: LimitRefusal | null;
  plan?: LimitViewerPlan;
  onRetry?: () => void;
  onUseByok?: () => void;
  onSwitchHarness?: () => void;
  onSignIn?: () => void;
  onUpgrade?: (url?: string) => void;
  onBuyCredits?: (url?: string) => void;
  onOpenBilling?: (url?: string) => void;
  onAskOwner?: (
    refusal?: LimitRefusal | null,
  ) => void | boolean | Promise<boolean | void>;
}

function navigateToLimitUrl(url: string): void {
  if (/^mailto:/i.test(url)) {
    window.location.assign(url);
    return;
  }
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.origin === window.location.origin) {
        navigateApp(`${parsed.pathname}${parsed.search}${parsed.hash}`);
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    } catch {
      window.location.assign(url);
      return;
    }
  }
  if (url.startsWith("/upgrade")) {
    openUpgradePage(url);
    return;
  }
  navigateApp(url);
}

function buildOwnerRequestClipboardText(
  refusal?: LimitRefusal | null,
  plan?: LimitViewerPlan,
): string {
  return buildLimitCopyMessage(refusal, plan ? { plan } : undefined);
}

export function executeLimitMove(
  move: ResolvedLimitMove,
  handlers: LimitNoticeActionHandlers,
): void | boolean | Promise<boolean | void> {
  switch (move.action) {
    case "retry_after_wait":
      handlers.onRetry?.();
      return;
    case "use_byok":
      handlers.onUseByok?.();
      return;
    case "switch_harness":
      handlers.onSwitchHarness?.();
      return;
    case "sign_in":
      handlers.onSignIn?.();
      return;
    case "copy_message": {
      const text = buildOwnerRequestClipboardText(
        handlers.refusal,
        handlers.plan,
      );
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(
          () => toast.success("Copied message for your organization owner."),
          () => toast.info(text),
        );
      } else {
        toast.info(text);
      }
      return;
    }
    case "ask_owner":
      if (handlers.onAskOwner) {
        return handlers.onAskOwner(handlers.refusal);
      }
      if (
        handlers.refusal &&
        (handlers.refusal.category === "spend_budget" ||
          handlers.refusal.code === "auto_topup_declined")
      ) {
        const text = buildOwnerRequestClipboardText(
          handlers.refusal,
          handlers.plan,
        );
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).then(
            () => toast.success("Copied request for your organization owner."),
            () => toast.info(text),
          );
        } else {
          toast.info(text);
        }
        return;
      }
      useMCPJamLimitDialogStore.getState().notifyLimitHit({
        organizationId: handlers.organizationId ?? undefined,
        userInitiated: true,
      });
      return;
    case "upgrade_plan":
    case "see_plans":
      if (handlers.onUpgrade) {
        handlers.onUpgrade(move.url);
        return;
      }
      if (move.url) {
        navigateToLimitUrl(move.url);
      }
      return;
    case "buy_credits":
      if (handlers.onBuyCredits) {
        handlers.onBuyCredits(move.url);
        return;
      }
      if (move.url) {
        navigateToLimitUrl(move.url);
      }
      return;
    case "update_card":
    case "raise_budget":
    case "turn_on_auto_reload":
    case "view_usage":
      if (handlers.onOpenBilling) {
        handlers.onOpenBilling(move.url);
        return;
      }
      if (move.url) {
        navigateToLimitUrl(move.url);
      }
      return;
    case "contact_support":
      navigateToLimitUrl(move.url ?? "mailto:founders@mcpjam.com");
      return;
  }
}

export function useLimitNoticeActionHandler(
  handlers: LimitNoticeActionHandlers,
): (move: ResolvedLimitMove) => void | boolean | Promise<boolean | void> {
  const {
    organizationId,
    refusal,
    plan,
    onRetry,
    onUseByok,
    onSwitchHarness,
    onSignIn,
    onUpgrade,
    onBuyCredits,
    onOpenBilling,
    onAskOwner,
  } = handlers;
  const openProviders = useModelPickerIntentStore(
    (state) => state.requestOpenProvidersTab,
  );

  return useCallback(
    (move: ResolvedLimitMove) =>
      executeLimitMove(move, {
        organizationId,
        refusal,
        plan,
        onRetry,
        onUseByok: onUseByok ?? openProviders,
        onSwitchHarness,
        onSignIn,
        onUpgrade,
        onBuyCredits,
        onOpenBilling,
        onAskOwner,
      }),
    [
      organizationId,
      refusal,
      plan,
      onRetry,
      onUseByok,
      openProviders,
      onSwitchHarness,
      onSignIn,
      onUpgrade,
      onBuyCredits,
      onOpenBilling,
      onAskOwner,
    ],
  );
}
