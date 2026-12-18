import {
  Context,
  ContextContent,
  ContextContentBody,
  ContextContentHeader,
  ContextInputUsage,
  ContextMCPServerUsage,
  ContextOutputUsage,
  ContextSystemPromptUsage,
  ContextTrigger,
} from "@/components/chat-v2/chat-input/context";

export interface TokenPopoverProps {
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  modelId: string;
  selectedServers?: string[];
  mcpToolsTokenCount?: Record<string, number> | null;
  mcpToolsTokenCountErrors?: Record<string, string> | null;
  mcpToolsTokenCountLoading: boolean;
  connectedOrConnectingServerConfigs?: Record<string, { name: string }>;
  systemPromptTokenCount?: number | null;
  systemPromptTokenCountLoading: boolean;
  hasMessages: boolean;
}

/**
 * The composer's token ring: the turn's token use and estimated cost, and
 * what the system prompt and each server's tools add. A developer's gauge,
 * so it reaches the composer only through the devtools handle.
 */
export function TokenPopover({
  tokenUsage,
  modelId,
  selectedServers,
  mcpToolsTokenCount,
  mcpToolsTokenCountErrors,
  mcpToolsTokenCountLoading,
  connectedOrConnectingServerConfigs,
  systemPromptTokenCount,
  systemPromptTokenCountLoading,
  hasMessages,
}: TokenPopoverProps) {
  return (
    <Context
      usedTokens={tokenUsage?.totalTokens ?? 0}
      usage={
        tokenUsage && tokenUsage.totalTokens > 0
          ? {
              inputTokens: tokenUsage.inputTokens,
              outputTokens: tokenUsage.outputTokens,
              totalTokens: tokenUsage.totalTokens,
              inputTokenDetails: {
                noCacheTokens: undefined,
                cacheReadTokens: undefined,
                cacheWriteTokens: undefined,
              },
              outputTokenDetails: {
                textTokens: undefined,
                reasoningTokens: undefined,
              },
            }
          : undefined
      }
      modelId={modelId}
      selectedServers={selectedServers}
      mcpToolsTokenCount={mcpToolsTokenCount}
      mcpToolsTokenCountErrors={mcpToolsTokenCountErrors}
      mcpToolsTokenCountLoading={mcpToolsTokenCountLoading}
      connectedOrConnectingServerConfigs={connectedOrConnectingServerConfigs}
      systemPromptTokenCount={systemPromptTokenCount}
      systemPromptTokenCountLoading={systemPromptTokenCountLoading}
      hasMessages={hasMessages}
    >
      <ContextTrigger />
      {/* Only render popover content when there's something to show */}
      {(hasMessages && tokenUsage && tokenUsage.totalTokens > 0) ||
      (systemPromptTokenCount && systemPromptTokenCount > 0) ||
      systemPromptTokenCountLoading ||
      (mcpToolsTokenCount && Object.keys(mcpToolsTokenCount).length > 0) ||
      (mcpToolsTokenCountErrors &&
        Object.keys(mcpToolsTokenCountErrors).length > 0) ||
      mcpToolsTokenCountLoading ? (
        <ContextContent>
          {hasMessages && tokenUsage && tokenUsage.totalTokens > 0 && (
            <ContextContentHeader />
          )}
          <ContextContentBody>
            {hasMessages && tokenUsage && tokenUsage.totalTokens > 0 && (
              <>
                <ContextInputUsage />
                <ContextOutputUsage />
              </>
            )}
            <ContextSystemPromptUsage />
            <ContextMCPServerUsage />
          </ContextContentBody>
        </ContextContent>
      ) : null}
    </Context>
  );
}
