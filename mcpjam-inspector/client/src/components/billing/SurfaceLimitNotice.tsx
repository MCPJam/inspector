import { useContext } from "react";
import { toast } from "@/lib/toast";
import {
  buildLimitCopyMessage,
  type LimitActivity,
  type LimitRefusal,
  type LimitViewerContext,
} from "@/shared/limit-refusal";
import { LimitNotice } from "@/components/billing/LimitNotice";
import {
  useLimitNoticeActionHandler,
  useSendOwnerLimitRequest,
} from "@/components/billing/use-limit-notice-actions";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useUpgradeCheckout } from "@/hooks/use-upgrade-checkout";
import { AppRouteReactContext } from "@/lib/app-route-context";

export interface SurfaceLimitNoticeProps {
  refusal: LimitRefusal;
  activity: LimitActivity;
  organizationId?: string | null;
  viewerOverride?: Partial<LimitViewerContext>;
  onRetry?: () => void;
  onSwitchHarness?: () => void;
  onSignIn?: () => void;
  onAskOwner?: () => void | boolean | Promise<boolean | void>;
  className?: string;
}

function SurfaceLimitNoticePlain({
  refusal,
  activity,
  organizationId,
  viewerOverride,
  onRetry,
  onSwitchHarness,
  onSignIn,
  onAskOwner,
  className,
}: SurfaceLimitNoticeProps) {
  const viewer: LimitViewerContext = {
    plan: "free",
    role: "owner",
    activity,
    organizationId: organizationId ?? undefined,
    ...viewerOverride,
  };
  const handleMove = useLimitNoticeActionHandler({
    organizationId,
    refusal,
    plan: viewer.plan,
    onRetry,
    onSwitchHarness,
    onSignIn,
    onAskOwner:
      onAskOwner ??
      (refusal.category !== "credits"
        ? () => {
            const text = buildLimitCopyMessage(refusal, { plan: viewer.plan });
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(text).then(
                () => toast.success("Copied request for your organization owner."),
                () => toast.info(text),
              );
            } else {
              toast.info(text);
            }
          }
        : undefined),
  });
  return (
    <LimitNotice
      surface="inline"
      refusal={refusal}
      viewer={viewer}
      onAction={handleMove}
      className={className}
    />
  );
}

function SurfaceLimitNoticeBillingAware(props: SurfaceLimitNoticeProps) {
  const { effectivePlan, canManageBilling, topUpEligible } = useUpgradeCheckout({
    organizationId: props.organizationId ?? null,
    origin: props.activity === "evaluate" ? "evals" : "credits",
    limitKind: "credits",
  });
  const resolvedPlan = props.viewerOverride?.plan ?? effectivePlan;
  const sendOwnerRequest = useSendOwnerLimitRequest({
    organizationId: props.organizationId,
    plan: resolvedPlan,
    refusal: props.refusal,
  });
  return (
    <SurfaceLimitNoticePlain
      {...props}
      onAskOwner={
        props.onAskOwner ??
        (props.organizationId ? sendOwnerRequest : undefined)
      }
      viewerOverride={{
        plan: effectivePlan,
        role: canManageBilling ? "owner" : "member",
        ...(topUpEligible !== undefined ? { topUpEligible } : {}),
        ...props.viewerOverride,
      }}
    />
  );
}

export function SurfaceLimitNotice(props: SurfaceLimitNoticeProps) {
  const routeContext = useContext(AppRouteReactContext);
  const routeOrgId =
    typeof routeContext?.activeOrganizationId === "string"
      ? routeContext.activeOrganizationId
      : null;
  const effectiveOrgId = props.organizationId ?? routeOrgId;
  const resolvedProps =
    effectiveOrgId !== props.organizationId
      ? { ...props, organizationId: effectiveOrgId }
      : props;
  const fallback = <SurfaceLimitNoticePlain {...resolvedProps} />;
  if (!effectiveOrgId) return fallback;
  return (
    <ErrorBoundary fallback={fallback}>
      <SurfaceLimitNoticeBillingAware {...resolvedProps} />
    </ErrorBoundary>
  );
}
