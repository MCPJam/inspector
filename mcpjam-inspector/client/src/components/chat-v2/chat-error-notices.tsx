import {
  formatCreditRecovery,
  type CreditRecovery,
} from "@mcpjam/sdk/contract";
import { Alert, AlertDescription, AlertTitle } from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { ErrorCard } from "@/components/ui/error-card";
import { useModelPickerIntentStore } from "@/stores/model-picker-intent-store";
import type { BillingErrorAction, BillingErrorCode } from "@/shared/billing-error-event";
import { UPSTREAM_ERROR_PAGE_CODE } from "./shared/chat-helpers";
import {
  buildAutoTopupDeclinedRefusal,
  buildFreeTierModelRestrictedRefusal,
  buildPlatformCapacityRefusal,
  buildSpendBudgetRefusal,
  extractLimitRefusal,
} from "@/lib/limit-refusal-adapter";
import {
  AUTO_TOPUP_DECLINED_CODE,
  AUTO_TOPUP_DECLINED_MESSAGE,
  isSpendBudgetReachedCode,
  SPEND_BUDGET_REACHED_MESSAGE,
} from "@/lib/mcpjam-limit";
import type { LimitRefusal } from "@/shared/limit-refusal";
import { trackBillingErrorAction } from "@/lib/billing-error-telemetry";

export function resolveActiveLimitRefusal({
  errorDetailsJson,
  refusalCode,
  message,
  retryAfterMs,
  isMCPJamPlatformError,
  statusCode,
}: {
  errorDetailsJson: Record<string, any> | null;
  refusalCode?: string;
  message: string;
  retryAfterMs?: number;
  isMCPJamPlatformError?: boolean;
  statusCode?: number;
}): {
  structuredLimitRefusal: LimitRefusal | null;
  activeLimitRefusal: LimitRefusal | null;
} {
  const structuredLimitRefusal = extractLimitRefusal(errorDetailsJson);
  const parsedRetryAfterMs =
    typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : typeof errorDetailsJson?.retryAfterMs === "number" &&
          Number.isFinite(errorDetailsJson.retryAfterMs)
        ? errorDetailsJson.retryAfterMs
        : undefined;
  const recoveryTargetUrl =
    typeof errorDetailsJson?.recovery?.targetUrl === "string"
      ? errorDetailsJson.recovery.targetUrl
      : undefined;
  let activeLimitRefusal: LimitRefusal | null = structuredLimitRefusal;
  if (!activeLimitRefusal) {
    if (refusalCode === AUTO_TOPUP_DECLINED_CODE) {
      activeLimitRefusal = buildAutoTopupDeclinedRefusal({
        summary: message || AUTO_TOPUP_DECLINED_MESSAGE,
        targetUrl: recoveryTargetUrl,
      });
    } else if (isSpendBudgetReachedCode(refusalCode)) {
      activeLimitRefusal = buildSpendBudgetRefusal({
        summary: message || SPEND_BUDGET_REACHED_MESSAGE,
        targetUrl: recoveryTargetUrl,
      });
    } else if (
      refusalCode === "free_tier_model_restricted" ||
      refusalCode === "model_not_in_free_allowance"
    ) {
      activeLimitRefusal = buildFreeTierModelRestrictedRefusal();
    } else if (
      refusalCode === "mcpjam_rate_limit" ||
      (isMCPJamPlatformError === true && statusCode === 429)
    ) {
      activeLimitRefusal = buildPlatformCapacityRefusal({
        retryAfterMs: parsedRetryAfterMs,
        summary: message || undefined,
      });
    }
  } else if (
    parsedRetryAfterMs !== undefined &&
    activeLimitRefusal.facts?.retryAfterMs === undefined
  ) {
    activeLimitRefusal = {
      ...activeLimitRefusal,
      facts: {
        ...activeLimitRefusal.facts,
        retryAfterMs: parsedRetryAfterMs,
      },
    };
  }
  return { structuredLimitRefusal, activeLimitRefusal };
}

export function trackFreeTierLimitMove({
  isScenarioSession,
  refusalCode,
  moveAction,
  creditAction,
}: {
  isScenarioSession?: boolean;
  refusalCode?: string;
  moveAction: string;
  creditAction?: BillingErrorAction;
}): void {
  if (isScenarioSession || refusalCode !== "free_tier_model_restricted") return;
  const actionMap: Partial<Record<string, BillingErrorAction>> = {
    upgrade_plan: creditAction ?? "upgrade",
    ask_owner: "request_owner",
    use_byok: "use_own_key",
  };
  const tracked = actionMap[moveAction];
  if (tracked) {
    trackBillingErrorAction({
      errorCode: "free_tier_model_restricted",
      action: tracked,
      activity: "chat",
    });
  }
}

export function isUpstream503Error({
  refusalCode,
  message,
  statusCode,
  errorDetails,
}: {
  refusalCode?: string;
  message: string;
  statusCode?: number;
  errorDetails?: string;
}): boolean {
  return (
    refusalCode !== UPSTREAM_ERROR_PAGE_CODE &&
    !/request\s+id/i.test(message) &&
    (statusCode === 503 ||
      /\b503\b|service unavailable|provider.*unavailable|temporarily overloaded/i.test(
        `${message} ${errorDetails ?? ""}`,
      ))
  );
}

/** The recovery sentence, with its link (when it has one) clickable. */
export function RecoveryStep({ recovery }: { recovery: CreditRecovery }) {
  const sentence = formatCreditRecovery(recovery);
  const at = recovery.url ? sentence.lastIndexOf(recovery.url) : -1;
  if (!recovery.url || at < 0) return <>{sentence}</>;
  return (
    <>
      {sentence.slice(0, at)}
      <a
        className="underline hover:no-underline"
        href={recovery.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {recovery.url}
      </a>
      {sentence.slice(at + recovery.url.length)}
    </>
  );
}

export function AccountSuspendedAlert() {
  return (
    <Alert variant="destructive" data-testid="chat-error-account-suspended">
      <AlertDescription>
        Your account is suspended, so running models is turned off.{" "}
        <a className="underline" href="mailto:founders@mcpjam.com">
          Contact support
        </a>{" "}
        to request a review.
      </AlertDescription>
    </Alert>
  );
}

export function PlatformFreeBudgetAlert({
  resetAt,
  canTopUp,
  onTopUp,
  creditAction,
  creditActionLabel,
  reported,
}: {
  resetAt: unknown;
  canTopUp?: boolean;
  onTopUp?: () => void;
  creditAction?: BillingErrorAction;
  creditActionLabel: string;
  reported: (
    code: BillingErrorCode,
    action: BillingErrorAction,
    run?: () => void,
  ) => () => void;
}) {
  const formattedResetTime =
    typeof resetAt === "number" && Number.isFinite(resetAt)
      ? new Date(resetAt).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        })
      : null;

  return (
    <Alert
      data-testid="chat-error-free-budget-exhausted"
      className="border-warning bg-warning/15 text-warning-foreground"
    >
      <AlertTitle>MCPJam&apos;s free model access has hit its limit.</AlertTitle>
      <AlertDescription className="space-y-2.5">
        <p>
          {formattedResetTime
            ? `It resets at ${formattedResetTime}. Use your own API key to keep going now.`
            : "Try again later, or use your own API key to keep going."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={reported("platform_free_budget_exhausted", "use_own_key", () =>
              useModelPickerIntentStore.getState().requestOpenProvidersTab(),
            )}
          >
            Use your own API key
          </Button>
          {canTopUp && onTopUp && (
            <Button
              variant="outline"
              size="sm"
              onClick={reported(
                "platform_free_budget_exhausted",
                creditAction ?? "buy_credits",
                onTopUp,
              )}
            >
              {creditActionLabel}
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}

export function Upstream503Card({
  onRetry,
  canOpenProvidersTab,
}: {
  onRetry?: () => void;
  canOpenProvidersTab: boolean;
}) {
  return (
    <ErrorCard
      error="This model isn't responding right now. The issue is on the provider's side. You weren't charged for this message. Try again, or switch to another model."
      density="card"
      onRetry={onRetry}
      action={
        canOpenProvidersTab
          ? {
              label: "Switch model",
              onClick: () =>
                useModelPickerIntentStore.getState().requestOpenModelPicker(),
            }
          : undefined
      }
    />
  );
}
