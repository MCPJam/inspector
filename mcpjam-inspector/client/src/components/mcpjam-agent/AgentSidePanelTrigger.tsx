import {
  openEvalChat,
  useEvalAgentScopes,
} from "@/lib/mcpjam-agent/eval-scope";
import { useDescribeSurface } from "@/lib/mcpjam-agent/describe-surface";
/**
 * Header sparkle button that toggles the MCPJam Agent side panel.
 */
import { useCallback } from "react";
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
import {
  registerAskTrigger,
  useAskMorph,
} from "@/components/mcpjam-agent/ask-morph";

const SHORTCUT_LABEL =
  typeof navigator !== "undefined" &&
  /Mac|iP(hone|od|ad)/.test(navigator.platform)
    ? "⌘\\"
    : "Ctrl+\\";

export function AgentSidePanelTrigger() {
  const isOpen = useAgentPanelStore((s) => s.isOpen);
  const toggle = useAgentPanelStore((s) => s.toggle);
  const activeTab = useActiveTab();
  const describeScope = useDescribeSurface((s) => s.scope);
  const morph = useAskMorph((s) => (s.enabled ? s.phase : null));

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
  }, [activeTab, describeScope, isOpen, toggle]);

  if (!isPlatformAgentEnabled()) return null;

  const flying = morph !== null && morph !== "idle";
  return (
    <Tooltip open={flying ? false : undefined}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chrome"
          size="sm"
          aria-label="Ask MCPJam"
          aria-pressed={isOpen}
          onClick={onClick}
          ref={registerAskTrigger}
          className={cn(
            "gap-1.5 px-2.5",
            // In the docked layout the button becomes the panel's title row
            // while the panel is open.
            flying && "invisible overflow-hidden",
            morph === "idle" && isOpen && "hidden",
          )}
        >
          <MessageCircle className="h-4 w-4" aria-hidden data-chrome-icon />
          <span>Ask</span>
        </Button>
      </TooltipTrigger>
      {!flying && (
        <TooltipContent side="bottom">
          Ask MCPJam ({SHORTCUT_LABEL})
        </TooltipContent>
      )}
    </Tooltip>
  );
}
