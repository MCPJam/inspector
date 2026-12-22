import { useUpgradeCheckout } from "@/hooks/use-upgrade-checkout";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";
import type { ComponentProps } from "react";
import type { LimitViewerContext } from "@/shared/limit-refusal";

import { ErrorBox } from "@/components/chat-v2/error";
import { useSendOwnerLimitRequest } from "@/components/billing/use-limit-notice-actions";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useCreditTopupPresets } from "@/hooks/useCreditTopup";

type ErrorBoxProps = ComponentProps<typeof ErrorBox>;
type TopupGatedErrorBoxProps = ErrorBoxProps & {
  /** Whether the current user may purchase credits for the active org.
   * Members request credits; Free admins and members request an upgrade. */
  canManageCredits?: boolean;
  organizationId?: string | null;
};

function GatedInner({
  canTopUp,
  onTopUp,
  canManageCredits,
  organizationId,
  limitViewerContext,
  ...rest
}: TopupGatedErrorBoxProps) {
  const { effectivePlan, canManageBilling, isLoadingBilling } =
    useUpgradeCheckout({
      organizationId: organizationId ?? null,
      origin: "credits",
      limitKind: "credits",
    });
  const free = effectivePlan === "free";
  const topUpRequested = canTopUp === true;
  const { presets } = useCreditTopupPresets({
    skip: !topUpRequested || isLoadingBilling || free || !canManageCredits,
  });
  const showCta =
    topUpRequested &&
    !isLoadingBilling &&
    (free || !canManageCredits || (presets?.length ?? 0) > 0);
  const label = free
    ? canManageBilling
      ? "Compare plans"
      : "Request upgrade"
    : canManageCredits
    ? "Buy credits to keep chatting"
    : "Request credits";
  const resolvedContext: Partial<LimitViewerContext> = {
    plan: effectivePlan,
    role: canManageBilling ? "owner" : "member",
    activity: "playground",
    organizationId: organizationId ?? undefined,
    topUpEligible: !free && Boolean(canManageCredits) && (presets?.length ?? 0) > 0,
    ...limitViewerContext,
  };
  const sendOwnerRequest = useSendOwnerLimitRequest({
    organizationId,
    plan: effectivePlan,
  });
  return (
    <ErrorBox
      {...rest}
      organizationId={organizationId}
      limitViewerContext={resolvedContext}
      onAskOwner={organizationId ? sendOwnerRequest : undefined}
      canTopUp={showCta}
      creditActionLabel={label}
      creditAction={
        free
          ? canManageBilling ? "upgrade" : "request_owner"
          : canManageCredits ? "buy_credits" : "request_owner"
      }
      onTopUp={
        showCta
          ? free || !canManageCredits
            ? () =>
                useMCPJamLimitDialogStore
                  .getState()
                  .notifyLimitHit({
                    organizationId: organizationId ?? undefined,
                    userInitiated: true,
                  })
            : onTopUp
          : undefined
      }
    />
  );
}

export function TopupGatedErrorBox({
  canManageCredits = false,
  ...props
}: TopupGatedErrorBoxProps) {
  const plainErrorBox = (
    <ErrorBox {...props} canTopUp={false} onTopUp={undefined} />
  );
  if (props.canTopUp !== true && !props.organizationId) return plainErrorBox;
  return (
    <ErrorBoundary fallback={plainErrorBox}>
      <GatedInner {...props} canManageCredits={canManageCredits} />
    </ErrorBoundary>
  );
}
