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
  isMCPJamPlatformError?: boolean;
  statusCode?: number;
}

export function ChatGenericErrorCard({
  message,
  onRetry,
  isMCPJamPlatformError,
  statusCode,
}: ChatGenericErrorCardProps) {
  const trimmed = message.trim();
  const isProviderError =
    isMCPJamPlatformError !== true &&
    /\b(provider|anthropic|openai|google|gemini|openrouter|upstream|bedrock|azure|model)\b/i.test(
      trimmed,
    );
  const isUserServerError =
    /\b(mcp server|your server|tool server|econnrefused|server disconnected)\b/i.test(
      trimmed,
    );
  let displayError: string;
  if (/^failed to fetch$/i.test(trimmed)) {
    displayError =
      "Your browser couldn't reach MCPJam. Check your connection and try again.";
  } else if (isUserServerError) {
    displayError =
      "Your MCP server ran into an error before a response came back. Check that your server is running and try sending your message again.";
  } else if (isProviderError) {
    displayError =
      "The model provider's server ran into an error. Try sending your message again, or switch to another model.";
  } else if (/^internal server error$/i.test(trimmed) || statusCode === 500) {
    displayError =
      "MCPJam's server ran into an error. Try sending your message again.";
  } else {
    const friendly = formatUserError(
      message,
      "MCPJam's server ran into an error before a response came back. Try sending your message again.",
    );
    displayError = /^couldn't get a response/i.test(friendly)
      ? "MCPJam's server ran into an error before a response came back. Try sending your message again."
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
