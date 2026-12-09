import {
  openEvalChat,
  useEvalAgentScopes,
} from "@/lib/mcpjam-agent/eval-scope";
import { useDescribeSurface } from "@/lib/mcpjam-agent/describe-surface";
/**
 * Header sparkle button that toggles the MCPJam Agent side panel.
 */
import { useCallback } from "react";
import { flushSync } from "react-dom";
import { MessageCircle } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { useActiveTab } from "@/lib/app-navigation";
import { useAgentPanelStore } from "@/stores/agent-panel/agent-panel-store";
import { track } from "@/lib/analytics";
import { isPlatformAgentEnabled } from "@/lib/runtime-config";

const SHORTCUT_LABEL =
  typeof navigator !== "undefined" &&
  /Mac|iP(hone|od|ad)/.test(navigator.platform)
    ? "⌘\\"
    : "Ctrl+\\";

function focusPanel() {
  const panel = document.querySelector('[data-slot="agent-side-panel"]');
  const target =
    panel?.querySelector<HTMLElement>("textarea:not(:disabled)") ??
    panel?.querySelector<HTMLElement>('[aria-label="Close MCPJam Agent"]');
  target?.focus();
}

export function AgentSidePanelTrigger() {
  const isOpen = useAgentPanelStore((s) => s.isOpen);
  const toggle = useAgentPanelStore((s) => s.toggle);
  const activeTab = useActiveTab();
  const describeScope = useDescribeSurface((s) => s.scope);

  const onClick = useCallback(() => {
    const next = !isOpen;
    const context =
      next && activeTab === "evaluate" ? describeScope : undefined;
    if (next) {
      track("mcpjam_agent_panel_opened", {
        location: "agent_side_panel",
        via: "click",
        tab: activeTab,
      });
    }
    // Ask turns inert once open, so commit the open panel now and hand it
    // focus instead of dropping focus to the page.
    flushSync(() => {
      if (context) openEvalChat(context);
      else {
        const sessionId = useAgentPanelStore.getState().activeSessionId;
        if (
          next &&
          sessionId &&
          (sessionId.startsWith("eval-") ||
            useEvalAgentScopes.getState().scopes[sessionId])
        ) {
          useAgentPanelStore.getState().setActiveSession(null, null);
        }
        toggle();
      }
    });
    if (next) focusPanel();
  }, [activeTab, describeScope, isOpen, toggle]);

  if (!isPlatformAgentEnabled()) return null;

  // While chat is open the panel's close button takes over, so Ask fades out
  // and collapses, letting the actions beside it slide into the corner.
  return (
    <div
      data-slot="ask-trigger-slot"
      inert={isOpen}
      className={cn(
        "grid transition-[grid-template-columns,opacity,margin] duration-300 ease-out motion-reduce:transition-none",
        isOpen ? "-ml-2 grid-cols-[0fr] opacity-0" : "grid-cols-[1fr]",
      )}
    >
      <div className="min-w-0 overflow-hidden">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="chrome"
              size="sm"
              aria-label="Ask MCPJam"
              onClick={onClick}
              className="gap-1.5 px-2.5"
            >
              <MessageCircle className="h-4 w-4" aria-hidden data-chrome-icon />
              <span>Ask</span>
            </Button>
          </TooltipTrigger>
          {!isOpen && (
            <TooltipContent side="bottom">
              Ask MCPJam ({SHORTCUT_LABEL})
            </TooltipContent>
          )}
        </Tooltip>
      </div>
    </div>
  );
}
