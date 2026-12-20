import { useCallback } from "react";
import type { LimitRefusal, ResolvedLimitMove } from "@/shared/limit-refusal";
import { navigateApp } from "@/lib/app-navigation";
import { openUpgradePage } from "@/components/billing/upgrade/open-upgrade-page";
import { toast } from "@/lib/toast";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import { useModelPickerIntentStore } from "@/stores/model-picker-intent-store";

export interface LimitNoticeActionHandlers {
  organizationId?: string | null;
  refusal?: LimitRefusal | null;
  onRetry?: () => void;
  onUseByok?: () => void;
  onSwitchHarness?: () => void;
  onSignIn?: () => void;
  onUpgrade?: (url?: string) => void;
  onBuyCredits?: (url?: string) => void;
  onOpenBilling?: (url?: string) => void;
  onAskOwner?: () => void;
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
      window.location.assign(url);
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
  move: ResolvedLimitMove,
  refusal?: LimitRefusal | null,
): string {
  const title = refusal?.title || "MCPJam limit reached";
  const summary = refusal?.summary || "";
  const destination =
    refusal?.recovery.targetUrl || move.url || "/billing";
  return summary
    ? `I hit a limit in MCPJam (${title}): ${summary} Could you update our plan or billing settings? (${destination})`
    : `I hit a limit in MCPJam (${title}). Could you update our plan or billing settings? (${destination})`;
}

export function executeLimitMove(
  move: ResolvedLimitMove,
  handlers: LimitNoticeActionHandlers,
): void {
  switch (move.action) {
    case "retry_after_wait":
      handlers.onRetry?.();
      return;
    case "use_byok":
      if (handlers.onUseByok) {
        handlers.onUseByok();
      } else {
        useModelPickerIntentStore.getState().requestOpenProvidersTab();
      }
      return;
    case "switch_harness":
      handlers.onSwitchHarness?.();
      return;
    case "sign_in":
      handlers.onSignIn?.();
      return;
    case "copy_message": {
      const text = buildOwnerRequestClipboardText(move, handlers.refusal);
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(
          () => toast.success("Copied message for your org owner"),
          () => toast.info(text),
        );
      } else {
        toast.info(text);
      }
      return;
    }
    case "ask_owner":
      if (handlers.onAskOwner) {
        handlers.onAskOwner();
        return;
      }
      if (
        handlers.refusal &&
        (handlers.refusal.category === "spend_budget" ||
          handlers.refusal.code === "auto_topup_declined")
      ) {
        const text = buildOwnerRequestClipboardText(move, handlers.refusal);
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).then(
            () => toast.success("Copied request for your org owner"),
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
): (move: ResolvedLimitMove) => void {
  const {
    organizationId,
    refusal,
    onRetry,
    onUseByok,
    onSwitchHarness,
    onSignIn,
    onUpgrade,
    onBuyCredits,
    onOpenBilling,
    onAskOwner,
  } = handlers;

  return useCallback(
    (move: ResolvedLimitMove) => {
      executeLimitMove(move, {
        organizationId,
        refusal,
        onRetry,
        onUseByok,
        onSwitchHarness,
        onSignIn,
        onUpgrade,
        onBuyCredits,
        onOpenBilling,
        onAskOwner,
      });
    },
    [
      organizationId,
      refusal,
      onRetry,
      onUseByok,
      onSwitchHarness,
      onSignIn,
      onUpgrade,
      onBuyCredits,
      onOpenBilling,
      onAskOwner,
    ],
  );
}
