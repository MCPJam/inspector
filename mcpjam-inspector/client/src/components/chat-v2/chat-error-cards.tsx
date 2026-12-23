import { ErrorCard } from "@/components/ui/error-card";
import { formatUserError } from "@/lib/user-error";
import { useModelPickerIntentStore } from "@/stores/model-picker-intent-store";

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
      title="Provider rate limit reached"
      error="The model provider is temporarily limiting requests. Wait a moment and try again, or switch to another model."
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
}

export function ChatGenericErrorCard({
  message,
  onRetry,
}: ChatGenericErrorCardProps) {
  const trimmed = message.trim();
  let displayError: string;
  if (/^internal server error$/i.test(trimmed)) {
    displayError =
      "The server ran into an unexpected error. Try sending your message again.";
  } else if (/^failed to fetch$/i.test(trimmed)) {
    displayError =
      "MCPJam couldn't be reached. Check your connection and try again.";
  } else {
    const friendly = formatUserError(
      message,
      "The request failed before a response came back. Try sending your message again.",
    );
    displayError = /^couldn't get a response/i.test(friendly)
      ? "The request failed before a response came back. Try sending your message again."
      : friendly;
  }
  return (
    <ErrorCard
      title="Couldn't get a response"
      error={displayError}
      density="card"
      onRetry={onRetry}
    />
  );
}
