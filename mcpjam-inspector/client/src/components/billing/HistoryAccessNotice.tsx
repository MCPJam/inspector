import {
  Component,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Clock } from "lucide-react";
import { toast } from "sonner";
import { Alert } from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import type { PremiumnessState } from "@/hooks/useOrganizationBilling";
import { track } from "@/lib/analytics";
import {
  buildOrganizationPath,
  navigateApp,
  useAppNavigate,
} from "@/lib/app-navigation";
import {
  HISTORY_ACCESS_EMPTY_COPY,
  HISTORY_ACCESS_EXPIRED_LINK_COPY,
  HISTORY_ACCESS_UPGRADE_COPY,
  isBillingEnforcementActive,
  isHistoryAccessLimitedError,
} from "@/lib/billing-entitlements";

export interface FreeHistoryAccessState {
  organizationId: string | null;
  isLimited: boolean;
}

let freeHistoryAccessState: FreeHistoryAccessState = {
  organizationId: null,
  isLimited: false,
};
const stateListeners = new Set<() => void>();

export function isFreeHistoryAccessLimited(
  premiumness: PremiumnessState | undefined,
): boolean {
  return (
    isBillingEnforcementActive(premiumness) &&
    premiumness?.effectivePlan === "free" &&
    premiumness?.source !== "trial"
  );
}

export function getFreeHistoryAccessState(): FreeHistoryAccessState {
  return freeHistoryAccessState;
}

export function setFreeHistoryAccessState(next: FreeHistoryAccessState): void {
  if (
    freeHistoryAccessState.organizationId === next.organizationId &&
    freeHistoryAccessState.isLimited === next.isLimited
  ) {
    return;
  }
  freeHistoryAccessState = next;
  queueMicrotask(() => {
    stateListeners.forEach((listener) => listener());
  });
}

function subscribeFreeHistoryAccess(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export function useFreeHistoryAccess(organizationId?: string | null) {
  const snapshot = useSyncExternalStore(
    subscribeFreeHistoryAccess,
    () => freeHistoryAccessState,
    () => freeHistoryAccessState,
  );
  const resolvedOrgId = organizationId ?? snapshot.organizationId;
  return {
    isLimited: snapshot.isLimited && !!resolvedOrgId,
    organizationId: resolvedOrgId,
  };
}

export type HistoryAccessSurface =
  | "playground"
  | "evals"
  | "swarms"
  | "user_testing"
  | "conformance"
  | "sessions"
  | "unknown";

interface HistoryAccessNoticeProps {
  organizationId?: string | null;
  surface?: HistoryAccessSurface;
  variant?: "compact" | "banner";
  context?: "list" | "empty";
  className?: string;
}

export function HistoryAccessNotice({
  organizationId,
  surface = "unknown",
  variant = "banner",
  context = "list",
  className,
}: HistoryAccessNoticeProps) {
  const { isLimited, organizationId: resolvedOrgId } =
    useFreeHistoryAccess(organizationId);
  const navigate = useAppNavigate();
  const lastTrackedKeyRef = useRef<string | null>(null);

  if (!isLimited || !resolvedOrgId) {
    lastTrackedKeyRef.current = null;
    return null;
  }

  const impressionKey = `${resolvedOrgId}:${surface}:${variant}:${context}`;
  const handleNoticeMount = (node: HTMLDivElement | null) => {
    if (!node || lastTrackedKeyRef.current === impressionKey) return;
    lastTrackedKeyRef.current = impressionKey;
    track("plan_limit_history_notice_shown", {
      location: surface,
      organization_id: resolvedOrgId,
      surface,
      variant,
      context,
    });
  };

  const copy =
    context === "empty"
      ? HISTORY_ACCESS_EMPTY_COPY
      : HISTORY_ACCESS_UPGRADE_COPY;

  const handleUpgrade = () => {
    track("plan_limit_history_upgrade_clicked", {
      location: surface,
      organization_id: resolvedOrgId,
      surface,
      variant,
      context,
    });
    navigate(buildOrganizationPath(resolvedOrgId, "plans"));
  };

  if (variant === "compact") {
    return (
      <Alert
        role="status"
        layout="compact"
        data-testid="history-access-notice"
        className={cn(
          "flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground",
          className,
        )}
      >
        <div ref={handleNoticeMount} className="flex items-start gap-2 min-w-0">
          <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="leading-relaxed text-pretty">{copy}</span>
        </div>
        <div className="pl-5.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleUpgrade}
            className="h-7 px-2.5 text-xs"
          >
            Upgrade
          </Button>
        </div>
      </Alert>
    );
  }

  return (
    <Alert
      role="status"
      layout="compact"
      data-testid="history-access-notice"
      className={cn(
        "flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground",
        className,
      )}
    >
      <div ref={handleNoticeMount} className="flex items-center gap-2 min-w-0">
        <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-pretty">{copy}</span>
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
    </Alert>
  );
}

/**
 * Replaces a page whose record is outside the plan's history window.
 * `HistoryAccessErrorBoundary` shows it for a refusal thrown during render;
 * render it directly when the refusal arrives as a value.
 */
export function HistoryAccessBlocked({
  surface = "unknown",
}: {
  surface?: HistoryAccessSurface;
}) {
  const { organizationId } = useFreeHistoryAccess();
  const tracked = useRef(false);

  const handleMount = (node: HTMLDivElement | null) => {
    if (!node || tracked.current) return;
    tracked.current = true;
    trackHistoryExpiredLinkShown(surface);
  };

  return (
    <div
      ref={handleMount}
      role="status"
      data-testid="history-access-blocked"
      className="flex flex-1 items-center justify-center p-6"
    >
      <div className="mx-auto max-w-md space-y-3 rounded-lg border border-border bg-muted/40 p-5 text-center">
        <Clock className="mx-auto h-6 w-6 text-muted-foreground" />
        <p className="text-sm text-foreground">
          {HISTORY_ACCESS_EXPIRED_LINK_COPY}
        </p>
        {organizationId ? (
          <Button
            type="button"
            size="sm"
            onClick={() => openPlansFromExpiredLink(organizationId, surface)}
          >
            Upgrade
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The same notice as a toast, for a surface that stays usable without the record. */
export function showHistoryAccessBlockedToast(
  surface: HistoryAccessSurface,
): void {
  const { organizationId } = getFreeHistoryAccessState();
  trackHistoryExpiredLinkShown(surface);
  toast.error(HISTORY_ACCESS_EXPIRED_LINK_COPY, {
    action: organizationId
      ? {
          label: "Upgrade",
          onClick: () => openPlansFromExpiredLink(organizationId, surface),
        }
      : undefined,
  });
}

function trackHistoryExpiredLinkShown(surface: HistoryAccessSurface): void {
  track("plan_limit_history_expired_link_shown", {
    location: surface,
    organization_id: getFreeHistoryAccessState().organizationId,
    surface,
  });
}

function openPlansFromExpiredLink(
  organizationId: string,
  surface: HistoryAccessSurface,
): void {
  track("plan_limit_history_upgrade_clicked", {
    location: surface,
    organization_id: organizationId,
    surface,
    variant: "expired_link",
    context: "expired_link",
  });
  navigateApp(buildOrganizationPath(organizationId, "plans"));
}

interface HistoryAccessErrorBoundaryProps {
  children: ReactNode;
  surface?: HistoryAccessSurface;
}

interface HistoryAccessErrorBoundaryState {
  limitedError: boolean;
}

export class HistoryAccessErrorBoundary extends Component<
  HistoryAccessErrorBoundaryProps,
  HistoryAccessErrorBoundaryState
> {
  state: HistoryAccessErrorBoundaryState = { limitedError: false };

  static getDerivedStateFromError(
    error: unknown,
  ): HistoryAccessErrorBoundaryState {
    if (isHistoryAccessLimitedError(error)) {
      return { limitedError: true };
    }
    throw error;
  }

  render() {
    return this.state.limitedError ? (
      <HistoryAccessBlocked surface={this.props.surface} />
    ) : (
      this.props.children
    );
  }
}
