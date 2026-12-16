import { cn } from "@/lib/utils";
import { ThinkingLabel } from "@/components/chat-v2/thread/parts/reasoning-block";

/**
 * MCPJam thinking indicator: the reasoning block's waiting state, a breathing
 * `primary` dot beside a shimmering "Thinking". When reasoning streams, the
 * reasoning block takes over with the same label, so the swap reads as one
 * line coming alive rather than a loader being replaced.
 *
 * Honors `prefers-reduced-motion` via the CSS media query fallback.
 * Registry-shaped: accepts only `className` so it slots into any
 * `HostChatUi.loadingIndicator`.
 */
export function MCPJamMarkIndicator({ className }: { className?: string }) {
  return (
    <span
      role="status"
      data-testid="loading-indicator-mcpjam"
      className={cn(
        "inline-flex min-h-6 items-center gap-1.5 text-sm text-muted-foreground",
        className,
      )}
    >
      <ThinkingLabel />
    </span>
  );
}
