import type { HarnessStartupPhase } from "@/shared/harness-startup";
import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import type { CSSProperties } from "react";

import type { UIMessage } from "@ai-sdk/react";
import type { DynamicToolUIPart, ToolUIPart, UITools } from "ai";
import { ArrowUp, ChevronDown, ChevronUp, Square } from "lucide-react";
import { CancelSendingIcon } from "./cancel-sending-icon";

import {
  useScenarioHostStyle,
  useScenarioHostTheme,
} from "@/contexts/scenario-client-style-context";
import {
  getScenarioChatBackground,
  getScenarioHostFamily,
  type ScenarioHostStyle,
} from "@/lib/scenario-client-style";
import { cn } from "@/lib/utils";
import { Button } from "@mcpjam/design-system/button";
import { TextareaAutosize } from "@/components/ui/textarea-autosize";
import {
  LoadingIndicatorContent,
  useResolvedHostStyleForIndicator,
  usesClaudeInlineStreamingFooter,
  usesMcpjamInlineStreamingFooter,
} from "@/components/chat-v2/shared/loading-indicator-content";
import { ClaudeMarkIndicator } from "@/lib/client-styles/indicators/claude-mark";
import { MCPJamMarkIndicator } from "@/lib/client-styles/indicators/mcpjam-mark";
import {
  type AnyPart,
  getRenderableConversationMessages,
  getToolInfo,
  isDataPart,
  isDynamicTool,
  isToolPart,
} from "@/components/chat-v2/thread/thread-helpers";
import { ToolPart } from "@/components/chat-v2/thread/parts/tool-part";
import {
  AppSessionScopeContext,
  useAppSessionScope,
} from "./thread/app-session-scope";
import { describeUserContext } from "@/components/chat-v2/thread/user-context-card";
import { getUserContextBlocks } from "@/shared/user-context-message";
import { TextPart } from "@/components/chat-v2/thread/parts/text-part";
import {
  ContextAttachmentList,
  type ContextAttachment,
} from "./chat-input/attachments/context-attachment-chip";

function extractTextFromUnknown(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value.map(extractTextFromUnknown).filter(Boolean).join("\n").trim();
  }
  if (!value || typeof value !== "object") return "";

  const record = value as Record<string, unknown>;
  if (typeof record.text === "string") return record.text.trim();
  if (Array.isArray(record.content)) {
    return extractTextFromUnknown(record.content);
  }
  if (record.value !== undefined) {
    return extractTextFromUnknown(record.value);
  }
  return "";
}

function getNonToolPartPreview(part: AnyPart): string {
  if (isDataPart(part)) {
    return extractTextFromUnknown((part as { data?: unknown }).data);
  }

  if (
    part.type === "reasoning" &&
    typeof (part as { text?: unknown }).text === "string" &&
    (part as { text: string }).text.trim() !== "[REDACTED]"
  ) {
    return "Reasoning...";
  }

  return "";
}

function getLegacyMessageContentText(message: UIMessage): string {
  const content = (message as unknown as { content?: unknown }).content;
  if (typeof content !== "string") {
    return "";
  }

  return content.trim();
}

function getTextPartPreview(part: AnyPart): string {
  if (!part || typeof part !== "object") return "";
  if (part.type !== "text") return "";
  if (typeof (part as { text?: unknown }).text !== "string") return "";
  return (part as { text: string }).text.trim();
}

type FullscreenToolPart = ToolUIPart<UITools> | DynamicToolUIPart;

type FullscreenMessageEntry =
  | {
      kind: "bubble";
      key: string;
      message: UIMessage;
      text: string;
    }
  | {
      kind: "tool";
      key: string;
      message: UIMessage;
      part: FullscreenToolPart;
    };

function getSerializableLength(value: unknown): number {
  if (value === undefined || value === null) return 0;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

function getToolEntrySignature(part: FullscreenToolPart): string {
  const toolInfo = getToolInfo(part);
  return [
    toolInfo.toolCallId ?? "",
    toolInfo.toolName,
    toolInfo.toolState ?? "",
    getSerializableLength(toolInfo.input),
    getSerializableLength(toolInfo.rawOutput),
    toolInfo.errorText?.length ?? 0,
  ].join(":");
}

function getMessageEntries(message: UIMessage): FullscreenMessageEntry[] {
  // Context the user added shows as one line naming it, not its full text.
  const contextBlocks = getUserContextBlocks(message);
  if (contextBlocks) {
    const summary = describeUserContext(contextBlocks);
    return summary
      ? [
          {
            kind: "bubble",
            key: `${message.id ?? message.role}:context`,
            message,
            text: summary,
          },
        ]
      : [];
  }

  const parts = Array.isArray(message?.parts) ? message.parts : [];
  const entries: FullscreenMessageEntry[] = [];
  const hasTextPart = parts.some((part) => getTextPartPreview(part).length > 0);
  const legacyContentText = hasTextPart
    ? ""
    : getLegacyMessageContentText(message);

  if (legacyContentText) {
    entries.push({
      kind: "bubble",
      key: `${message.id ?? message.role}:legacy-content`,
      message,
      text: legacyContentText,
    });
  }

  parts.forEach((part, partIndex) => {
    const text = getTextPartPreview(part);
    if (text) {
      entries.push({
        kind: "bubble",
        key: `${message.id ?? message.role}:text:${partIndex}`,
        message,
        text,
      });
      return;
    }

    if (isToolPart(part) || isDynamicTool(part)) {
      const toolInfo = getToolInfo(part);
      entries.push({
        kind: "tool",
        key: `${message.id ?? message.role}:tool:${
          toolInfo.toolCallId ?? toolInfo.toolName
        }:${partIndex}`,
        message,
        part,
      });
      return;
    }

    const fallbackText = getNonToolPartPreview(part);
    if (fallbackText) {
      entries.push({
        kind: "bubble",
        key: `${message.id ?? message.role}:fallback:${partIndex}`,
        message,
        text: fallbackText,
      });
    }
  });

  return entries;
}

function getVisibleMessageEntries(
  messages: UIMessage[]
): FullscreenMessageEntry[] {
  return getRenderableConversationMessages(messages).flatMap((message) =>
    getMessageEntries(message)
  );
}

function getFullscreenChatAppearance(
  scenarioHostStyle: ScenarioHostStyle | null,
  isDarkScenarioTheme: boolean
) {
  const hostFamily = getScenarioHostFamily(scenarioHostStyle);
  return {
    composerClassName:
      hostFamily === "chatgpt"
        ? cn(
            "scenario-host-composer rounded-[1.75rem]",
            isDarkScenarioTheme
              ? "border border-white/10 shadow-[0_1px_2px_rgba(0,0,0,0.28),0_4px_24px_rgba(130,130,130,0.14)]"
              : "border border-neutral-200/90 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_22px_rgba(100,100,100,0.08)]"
          )
        : hostFamily === "claude"
        ? cn(
            "scenario-host-composer rounded-[1.35rem]",
            isDarkScenarioTheme
              ? "border-[#4b463d] shadow-[0_1px_2px_rgba(0,0,0,0.28),0_4px_22px_rgba(120,120,120,0.12)]"
              : "border border-[#DFDFDB] shadow-[0_1px_2px_rgba(0,0,0,0.05),0_4px_20px_rgba(110,110,110,0.08)]"
          )
        : "rounded-full border border-border/40 bg-background/95 backdrop-blur-xl",
    activeSubmitButtonClassName:
      hostFamily === "chatgpt"
        ? isDarkScenarioTheme
          ? "bg-[#f4f4f4] text-[#1f1f1f] hover:bg-[#e8e8e8]"
          : "bg-[#1f1f1f] text-white hover:bg-[#303030]"
        : hostFamily === "claude"
        ? isDarkScenarioTheme
          ? "bg-[#d07b53] text-[#fff7f0] hover:bg-[#c06f49]"
          : "bg-[#e27d47] text-white hover:bg-[#d16f3d]"
        : "bg-primary text-primary-foreground hover:bg-primary/90",
    inactiveSubmitButtonClassName:
      hostFamily === "chatgpt"
        ? isDarkScenarioTheme
          ? "bg-[#3a3a3a] text-[#8a8a8a] cursor-not-allowed"
          : "bg-[#e7e7e7] text-[#9b9b9b] cursor-not-allowed"
        : hostFamily === "claude"
        ? isDarkScenarioTheme
          ? "bg-[#45413b] text-[#8d857a] cursor-not-allowed"
          : "bg-[#ebe5dc] text-[#b6ada0] cursor-not-allowed"
        : "bg-muted text-muted-foreground cursor-not-allowed",
  };
}

function getFullscreenSurfaceStyle(
  scenarioHostStyle: ScenarioHostStyle | null,
  resolvedThemeMode: "light" | "dark"
): CSSProperties | undefined {
  const backgroundColor = getScenarioChatBackground(
    scenarioHostStyle,
    resolvedThemeMode
  );
  return backgroundColor ? { backgroundColor } : undefined;
}

function MessageBubble({
  text,
  isUser,
  claudeFooterActive = false,
  mcpjamFooterActive = false,
}: {
  text: string;
  isUser: boolean;
  claudeFooterActive?: boolean;
  mcpjamFooterActive?: boolean;
}) {
  const showClaudeFooter = !isUser && claudeFooterActive;
  const showMcpjamFooter = !isUser && mcpjamFooterActive;

  return (
    <div
      className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}
    >
      <div
        className={cn(
          "max-w-[85%]",
          (showClaudeFooter || showMcpjamFooter) && "space-y-3",
        )}
      >
        <div
          data-ph-no-capture
          className={cn(
            "ph-no-capture rounded-2xl px-3 py-2 text-sm leading-6 whitespace-pre-wrap",
            isUser
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground"
          )}
        >
          {isUser ? text : <TextPart text={text} role="assistant" />}
        </div>
        {showMcpjamFooter ? (
          <div data-testid="fullscreen-mcpjam-footer" className="pl-1">
            <MCPJamMarkIndicator />
          </div>
        ) : null}
        {showClaudeFooter ? (
          <div data-testid="fullscreen-claude-footer" className="pl-1">
            <ClaudeMarkIndicator />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ToolMessageEntry({
  part,
  chatSessionId,
  claudeFooterActive = false,
  mcpjamFooterActive = false,
}: {
  part: FullscreenToolPart;
  chatSessionId?: string;
  claudeFooterActive?: boolean;
  mcpjamFooterActive?: boolean;
}) {
  const showClaudeFooter = claudeFooterActive;
  const showMcpjamFooter = mcpjamFooterActive;

  return (
    <div className="flex w-full justify-start">
      <div
        className={cn(
          "w-full",
          (showClaudeFooter || showMcpjamFooter) && "space-y-3",
        )}
      >
        <ToolPart part={part} chatSessionId={chatSessionId} />
        {showMcpjamFooter ? (
          <div data-testid="fullscreen-mcpjam-footer" className="pl-1">
            <MCPJamMarkIndicator />
          </div>
        ) : null}
        {showClaudeFooter ? (
          <div data-testid="fullscreen-claude-footer" className="pl-1">
            <ClaudeMarkIndicator />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ThinkingRow({ modelProvider, startupPhase }: {
  modelProvider?: string | null;
  startupPhase?: HarnessStartupPhase | null;
}) {
  // Branded indicators (Claude / ChatGPT) render bare so the brand art
  // owns the spacing; the generic "Thinking…" text gets the muted bubble.
  const hasBrandIndicator =
    useResolvedHostStyleForIndicator(modelProvider) !== null;

  return (
    <div
      data-testid="fullscreen-thinking-row"
      className="flex w-full justify-start"
    >
      {hasBrandIndicator ? (
        <LoadingIndicatorContent modelProvider={modelProvider} startupPhase={startupPhase} />
      ) : (
        <div className="inline-flex items-center gap-2 rounded-2xl bg-muted px-3 py-2 text-sm text-muted-foreground/80">
          <LoadingIndicatorContent modelProvider={modelProvider} startupPhase={startupPhase} />
        </div>
      )}
    </div>
  );
}

function ToggleButton({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={open ? "Collapse chat" : "Expand chat"}
      className={cn(
        "absolute left-1/2 -translate-x-1/2 z-10 transition-all duration-200",
        open ? "-top-11" : "-top-9",
        "inline-flex h-8 w-8 items-center justify-center rounded-full",
        "border border-border/40 bg-background/95 shadow-sm backdrop-blur-md",
        "text-muted-foreground hover:text-foreground hover:bg-background hover:border-border/60"
      )}
      onClick={onToggle}
    >
      {open ? (
        <ChevronDown className="h-4 w-4" />
      ) : (
        <ChevronUp className="h-4 w-4" />
      )}
    </button>
  );
}

function MessageList({
  startupPhase,
  messages,
  isThinking,
  open,
  modelProvider,
  chatSessionId,
}: {
  startupPhase?: HarnessStartupPhase | null;
  messages: UIMessage[];
  isThinking: boolean;
  open: boolean;
  modelProvider?: string | null;
  chatSessionId?: string;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const resolvedIndicatorHostStyle =
    useResolvedHostStyleForIndicator(modelProvider);
  const hasBrandIndicator = resolvedIndicatorHostStyle !== null;
  const isClaudeFamily = usesClaudeInlineStreamingFooter(
    resolvedIndicatorHostStyle,
  );
  const isMcpjamHost = usesMcpjamInlineStreamingFooter(
    resolvedIndicatorHostStyle,
  );

  const visibleEntries = getVisibleMessageEntries(messages);
  const visibleMessageScrollKey = visibleEntries
    .map((entry) =>
      entry.kind === "tool"
        ? `${entry.key}:${entry.message.role}:${getToolEntrySignature(
            entry.part
          )}`
        : `${entry.key}:${entry.message.role}:${entry.text.length}`
    )
    .join("|");
  const lastVisibleEntry = visibleEntries.at(-1) ?? null;
  const lastVisibleMessage = lastVisibleEntry?.message ?? null;
  const hasVisibleAssistantResponse = lastVisibleMessage?.role === "assistant";
  const shouldShowStandaloneThinkingRow = hasBrandIndicator
    ? isThinking && !hasVisibleAssistantResponse
    : isThinking;

  useEffect(() => {
    if (!open) return;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [open, visibleMessageScrollKey, isThinking]);

  if (!open) return null;

  return (
    <div className="mb-4 overflow-hidden rounded-3xl border border-border/40 bg-background/95 shadow-2xl backdrop-blur-xl">
      <div className="max-h-[45vh] overflow-y-auto px-4 py-3 space-y-3">
        {visibleEntries.map((entry) => {
          const message = entry.message;
          const isLatestAssistantEntry =
            message.role === "assistant" &&
            entry.key === lastVisibleEntry?.key;
          const claudeFooterActive =
            isClaudeFamily && isLatestAssistantEntry && isThinking;
          const mcpjamFooterActive =
            isMcpjamHost && isLatestAssistantEntry && isThinking;
          return entry.kind === "tool" ? (
            <ToolMessageEntry
              key={entry.key}
              part={entry.part}
              chatSessionId={chatSessionId}
              claudeFooterActive={claudeFooterActive}
              mcpjamFooterActive={mcpjamFooterActive}
            />
          ) : (
            <MessageBubble
              key={entry.key}
              text={entry.text}
              isUser={message.role === "user"}
              claudeFooterActive={claudeFooterActive}
              mcpjamFooterActive={mcpjamFooterActive}
            />
          );
        })}
        {shouldShowStandaloneThinkingRow ? (
          <ThinkingRow modelProvider={modelProvider} startupPhase={startupPhase} />
        ) : null}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

function Composer({
  contextAttachments,
  value,
  onChange,
  placeholder,
  disabled,
  canSend,
  isThinking,
  isSubmitting,
  onCancelSubmit,
  onSubmit,
  onStop,
  composerClassName,
  composerStyle,
  activeSubmitButtonClassName,
  inactiveSubmitButtonClassName,
}: {
  contextAttachments: ContextAttachment[];
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  disabled: boolean;
  canSend: boolean;
  isThinking: boolean;
  isSubmitting: boolean;
  onCancelSubmit?: () => void;
  onSubmit: () => void;
  onStop?: () => void;
  composerClassName: string;
  composerStyle?: CSSProperties;
  activeSubmitButtonClassName: string;
  inactiveSubmitButtonClassName: string;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isThinking || isSubmitting || !canSend) return;
    onSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (isThinking || isSubmitting || !canSend) return;
      onSubmit();
    }
  };

  return (
    <form
      data-testid="fullscreen-composer"
      onSubmit={handleSubmit}
      className={composerClassName}
      style={composerStyle}
    >
      {contextAttachments.length > 0 && (
        <div className="flex flex-wrap gap-2 px-6 pt-3">
          <ContextAttachmentList attachments={contextAttachments} />
        </div>
      )}
      <div className="flex items-center gap-2 px-6 py-3">
        <TextareaAutosize
          ref={textareaRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          readOnly={disabled}
          minRows={1}
          maxRows={3}
          className={cn(
            "w-full resize-none border-none bg-transparent dark:bg-transparent px-0 py-0 min-h-0 text-sm leading-tight",
            "placeholder:text-muted-foreground/60 shadow-none",
            "focus-visible:ring-0 focus-visible:outline-none focus-visible:border-none"
          )}
        />
        {isThinking ? (
          <Button
            type="button"
            size="icon"
            aria-label="Stop generating"
            className={cn(
              "size-8 rounded-full shrink-0 transition-all",
              onStop
                ? activeSubmitButtonClassName
                : inactiveSubmitButtonClassName,
              onStop && "hover:scale-105"
            )}
            disabled={!onStop}
            onClick={() => onStop?.()}
          >
            <Square className="h-4 w-4" />
          </Button>
        ) : isSubmitting ? (
          <Button
            type="button"
            size="icon"
            aria-label="Cancel sending"
            className={cn(
              "size-8 rounded-full shrink-0 transition-all",
              activeSubmitButtonClassName,
            )}
            disabled={!onCancelSubmit}
            onClick={(event) => {
              // Send renders in this button's place before the click's default
              // action runs, which would then submit the cancelled message.
              event.preventDefault();
              onCancelSubmit?.();
              textareaRef.current?.focus();
            }}
          >
            <CancelSendingIcon />
          </Button>
        ) : (
          <Button
            type="submit"
            size="icon"
            aria-label="Send message"
            className={cn(
              "size-8 rounded-full shrink-0 transition-all",
              canSend
                ? activeSubmitButtonClassName
                : inactiveSubmitButtonClassName,
              canSend && "hover:scale-105"
            )}
            disabled={!canSend}
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
        )}
      </div>
    </form>
  );
}

type FullscreenChatOverlayProps = {
  contextAttachments?: ContextAttachment[];
  startupPhase?: HarnessStartupPhase | null;
  chatSessionId?: string;
  appSessionScopeId?: string;
  messages: UIMessage[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  input: string;
  onInputChange: (value: string) => void;
  placeholder: string;
  disabled: boolean;
  canSend: boolean;
  isThinking: boolean;
  /** A send is being prepared: Enter is refused and Send shows a spinner. */
  isSubmitting?: boolean;
  /** Cancels the send being prepared; without it the spinner is disabled. */
  onCancelSubmit?: () => void;
  onStop?: () => void;
  onSend: () => void;
  /**
   * Rendered directly above the composer, inside the pinned (and therefore
   * clickable) shell.
   *
   * This overlay REPLACES the docked composer — the caller stops rendering
   * that one entirely while the overlay is up — so anything that gates Send
   * has to be able to state its case, and offer its way out, here. Without
   * this slot a gate whose control lives in the docked composer disables the
   * only visible Send control and hides the only control that re-enables it.
   */
  notice?: ReactNode;
  /** Provider id from the active chat model — feeds the indicator's
   * fallback path for surfaces without a scenario host context. */
  modelProvider?: string | null;
  /**
   * Position within the nearest positioned ancestor instead of the window
   * (a global App's takeover of the client area, beside the side rails).
   */
  contained?: boolean;
};
export function FullscreenChatOverlay({
  contextAttachments = [],
  startupPhase,
  chatSessionId,
  appSessionScopeId,
  messages,
  open,
  onOpenChange,
  input,
  onInputChange,
  placeholder,
  disabled,
  canSend,
  isThinking,
  isSubmitting = false,
  onCancelSubmit,
  onStop,
  onSend,
  notice,
  modelProvider,
  contained = false,
}: FullscreenChatOverlayProps) {
  const inheritedAppSessionScopeId = useAppSessionScope(chatSessionId);
  const scenarioHostStyle = useScenarioHostStyle();
  const scenarioHostTheme = useScenarioHostTheme();
  const resolvedThemeMode = scenarioHostTheme ?? "light";
  const isDarkScenarioTheme = resolvedThemeMode === "dark";
  const appearance = useMemo(
    () => getFullscreenChatAppearance(scenarioHostStyle, isDarkScenarioTheme),
    [scenarioHostStyle, isDarkScenarioTheme]
  );
  const surfaceStyle = useMemo(
    () => getFullscreenSurfaceStyle(scenarioHostStyle, resolvedThemeMode),
    [scenarioHostStyle, resolvedThemeMode]
  );

  return (
    <div
      data-testid={contained ? "contained-chat-overlay" : undefined}
      className={cn(
        "pointer-events-none inset-x-0 bottom-6 z-50",
        contained ? "absolute" : "fixed",
      )}
    >
      <div
        className="pointer-events-auto mx-auto w-full max-w-3xl px-4 pb-4"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="relative">
          <ToggleButton open={open} onToggle={() => onOpenChange(!open)} />
          <AppSessionScopeContext.Provider
            value={appSessionScopeId ?? inheritedAppSessionScopeId}
          >
            <MessageList
              startupPhase={startupPhase}
              messages={messages}
              isThinking={isThinking}
              open={open}
              modelProvider={modelProvider}
              chatSessionId={chatSessionId}
            />
          </AppSessionScopeContext.Provider>
          {/* Above the composer and OUTSIDE the collapsible message list, so
              it stays visible when the thread is collapsed — the state in
              which the composer is all there is. */}
          {notice ? (
            <div
              data-testid="fullscreen-composer-notice"
              className="mb-2 rounded-3xl border border-border/40 bg-background/95 px-2 py-2 shadow-2xl backdrop-blur-xl"
            >
              {notice}
            </div>
          ) : null}
          <Composer
            contextAttachments={contextAttachments}
            value={input}
            onChange={onInputChange}
            placeholder={placeholder}
            disabled={disabled}
            canSend={canSend}
            isThinking={isThinking}
            isSubmitting={isSubmitting}
            onCancelSubmit={onCancelSubmit}
            composerClassName={appearance.composerClassName}
            composerStyle={surfaceStyle}
            activeSubmitButtonClassName={appearance.activeSubmitButtonClassName}
            inactiveSubmitButtonClassName={
              appearance.inactiveSubmitButtonClassName
            }
            onStop={onStop}
            onSubmit={() => {
              onOpenChange(true);
              onSend();
            }}
          />
        </div>
      </div>
    </div>
  );
}
