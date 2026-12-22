import { Alert, AlertDescription, AlertTitle } from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { ErrorCard } from "@/components/ui/error-card";
import { formatUserError } from "@/lib/user-error";
import { MANAGE_AI_PROVIDERS } from "@/lib/org-keys-refusal";
import { useModelPickerIntentStore } from "@/stores/model-picker-intent-store";

interface PlatformFreeBudgetExhaustedNoticeProps {
  resetAt?: unknown;
  canTopUp?: boolean;
  onTopUp?: () => void;
  creditActionLabel: string;
  onUseOwnKeyClick: () => void;
  onTopUpClick: () => void;
}

export function PlatformFreeBudgetExhaustedNotice({
  resetAt,
  canTopUp,
  onTopUp,
  creditActionLabel,
  onUseOwnKeyClick,
  onTopUpClick,
}: PlatformFreeBudgetExhaustedNoticeProps) {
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
      <AlertTitle>
        MCPJam&apos;s free model access has hit its limit.
      </AlertTitle>
      <AlertDescription className="space-y-2.5">
        <p>
          {formattedResetTime
            ? `It resets at ${formattedResetTime}. Use your own API key to keep going now.`
            : "Try again later, or use your own API key to keep going."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onUseOwnKeyClick}>
            Use your own API key
          </Button>
          {canTopUp && onTopUp && (
            <Button variant="outline" size="sm" onClick={onTopUpClick}>
              {creditActionLabel}
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}

interface FreeTierModelRestrictedNoticeProps {
  canTopUp?: boolean;
  onTopUp?: () => void;
  onManageOrgProviders?: () => void;
  canOpenProvidersTab: boolean;
  onUpgradeClick: () => void;
  onManageProvidersClick: () => void;
}

export function FreeTierModelRestrictedNotice({
  canTopUp,
  onTopUp,
  onManageOrgProviders,
  canOpenProvidersTab,
  onUpgradeClick,
  onManageProvidersClick,
}: FreeTierModelRestrictedNoticeProps) {
  return (
    <Alert
      data-testid="chat-error-free-tier-model-restricted"
      className="border-warning bg-warning/15 text-warning-foreground"
    >
      <AlertTitle>
        This model isn&apos;t included in your free daily allowance.
      </AlertTitle>
      <AlertDescription className="space-y-2.5">
        <p>
          {canTopUp && onTopUp
            ? "Upgrade your plan or use an organization API key to keep going."
            : onManageOrgProviders
              ? "Use an organization API key to keep going."
              : "Ask an organization admin to add an API key for this model."}
        </p>
        <div className="flex flex-wrap gap-2">
          {canTopUp && onTopUp && (
            <Button variant="outline" size="sm" onClick={onUpgradeClick}>
              Compare plans
            </Button>
          )}
          {onManageOrgProviders && (
            <Button
              variant="outline"
              size="sm"
              onClick={onManageProvidersClick}
            >
              {MANAGE_AI_PROVIDERS}
            </Button>
          )}
          {canOpenProvidersTab && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                useModelPickerIntentStore.getState().requestOpenModelPicker()
              }
            >
              Switch model
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}

interface ChatRateLimitErrorCardProps {
  onRetry?: () => void;
  canOpenProvidersTab: boolean;
}

export function ChatRateLimitErrorCard({
  onRetry,
  canOpenProvidersTab,
}: ChatRateLimitErrorCardProps) {
  return (
    <ErrorCard
      title="Too many requests"
      error="This model is rate-limiting requests right now. Wait a moment and try again, or switch to another model."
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

interface ChatGenericErrorCardProps {
  message: string;
  onRetry?: () => void;
  onResetChat?: () => void;
}

export function ChatGenericErrorCard({
  message,
  onRetry,
  onResetChat,
}: ChatGenericErrorCardProps) {
  const friendlyMessage = formatUserError(
    message,
    "Couldn't get a response from the model. Try again.",
  );
  const displayError = /^internal server error$/i.test(friendlyMessage)
    ? "Couldn't get a response from the server. Try again."
    : friendlyMessage;
  return (
    <ErrorCard
      title="Couldn't get a response"
      error={displayError}
      density="card"
      onRetry={onRetry}
      action={
        !onRetry && onResetChat
          ? { label: "Start new chat", onClick: onResetChat }
          : undefined
      }
    />
  );
}
