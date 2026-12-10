import { useSyncExternalStore } from "react";
import { Clock } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { useOrganizationBillingStatus } from "@/hooks/useOrganizationBilling";
import { buildOrganizationPath, useAppNavigate } from "@/lib/app-navigation";
import { HISTORY_ACCESS_UPGRADE_COPY } from "@/lib/billing-entitlements";

let activeBillingOrganizationId: string | null = null;
const orgListeners = new Set<() => void>();

export function setActiveBillingOrganizationId(orgId: string | null): void {
  if (activeBillingOrganizationId === orgId) return;
  activeBillingOrganizationId = orgId;
  queueMicrotask(() => {
    orgListeners.forEach((listener) => listener());
  });
}

function subscribeActiveBillingOrg(listener: () => void): () => void {
  orgListeners.add(listener);
  return () => {
    orgListeners.delete(listener);
  };
}

export function useActiveBillingOrganizationId(): string | null {
  return useSyncExternalStore(
    subscribeActiveBillingOrg,
    () => activeBillingOrganizationId,
    () => null,
  );
}

export function useFreeHistoryAccess(organizationId?: string | null) {
  const activeOrgId = useActiveBillingOrganizationId();
  const resolvedOrgId = organizationId ?? activeOrgId;
  const billing = useOrganizationBillingStatus(resolvedOrgId);
  const isLimited =
    !!resolvedOrgId &&
    !!billing &&
    billing.billingConfigured &&
    billing.effectivePlan === "free" &&
    billing.trialStatus !== "active";

  return {
    isLimited,
    organizationId: resolvedOrgId,
    canManageBilling: billing?.canManageBilling ?? false,
  };
}

interface HistoryAccessNoticeProps {
  organizationId?: string | null;
  variant?: "compact" | "banner";
  className?: string;
}

export function HistoryAccessNotice({
  organizationId,
  variant = "banner",
  className,
}: HistoryAccessNoticeProps) {
  const { isLimited, organizationId: resolvedOrgId } =
    useFreeHistoryAccess(organizationId);
  const navigate = useAppNavigate();

  if (!isLimited || !resolvedOrgId) return null;

  const handleUpgrade = () => {
    navigate(buildOrganizationPath(resolvedOrgId, "plans"));
  };

  if (variant === "compact") {
    return (
      <div
        role="status"
        data-testid="history-access-notice"
        className={cn(
          "flex items-start justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground",
          className,
        )}
      >
        <div className="flex items-start gap-1.5 min-w-0">
          <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="leading-snug">{HISTORY_ACCESS_UPGRADE_COPY}</span>
        </div>
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={handleUpgrade}
          className="h-auto shrink-0 p-0 text-xs font-medium text-foreground"
        >
          Upgrade
        </Button>
      </div>
    );
  }

  return (
    <div
      role="status"
      data-testid="history-access-notice"
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <div className="flex items-center gap-2 min-w-0">
        <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span>{HISTORY_ACCESS_UPGRADE_COPY}</span>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleUpgrade}
        className="h-7 shrink-0 px-2.5 text-xs"
      >
        Upgrade
      </Button>
    </div>
  );
}
