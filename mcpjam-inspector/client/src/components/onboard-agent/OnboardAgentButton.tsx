import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { cn } from "@mcpjam/design-system/cn";
import { AgentSetupContent } from "./AgentSetupContent";
import { track } from "@/lib/analytics";
import { getHostLogoSrc } from "@/lib/host-ui-metadata";

const AGENT_LOGOS = [
  { hostId: "claude", label: "Claude" },
  { hostId: "codex", label: "Codex" },
  { hostId: "cursor", label: "Cursor" },
] as const;

const TRIGGER_LABEL = "Onboard your agent to MCPJam";
const TRIGGER_SHORT_LABEL = "Connect your agent";

export function OnboardAgentButton() {
  const [open, setOpen] = useState(false);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) track("onboard_agent_opened", { location: "header" });
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="chrome"
              size="sm"
              aria-label={TRIGGER_LABEL}
              // Below 2xl only the logos show, so the server selector keeps room.
              className={cn(
                "gap-2 px-1.5 2xl:pl-2.5",
                open && "bg-chrome-button-hover",
              )}
            >
              <span className="hidden 2xl:inline">{TRIGGER_SHORT_LABEL}</span>
              <span className="flex items-center gap-1" aria-hidden>
                {AGENT_LOGOS.map(({ hostId, label }) => (
                  <img
                    key={hostId}
                    src={getHostLogoSrc(hostId)}
                    alt={label}
                    className="size-4.5 rounded object-contain"
                    data-chrome-icon
                  />
                ))}
              </span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{TRIGGER_LABEL}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        sideOffset={8}
        className={cn(
          "max-h-[var(--radix-popover-content-available-height)] w-[min(400px,calc(100vw-16px))]",
          "overflow-x-hidden overflow-y-auto rounded-xl p-0",
        )}
      >
        <div className="flex flex-col gap-4 px-3.5 py-3">
          <AgentSetupContent
            onCopyResult={(agent, copied) => {
              track("onboard_agent_setup_copied", {
                location: "header",
                agent,
                copied,
              });
              track("onboard_agent_command_copied", {
                location: "header",
                copied,
              });
            }}
            onSetupGuideClick={() =>
              track("onboard_agent_link_clicked", {
                location: "header",
                link: "setup_guide",
              })
            }
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
