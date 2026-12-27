import type { ReactElement } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";

/** Says why a disabled button is off. Without a reason, only the button shows. */
export function BlockedButtonTooltip({
  reason,
  children,
}: {
  reason?: string;
  children: ReactElement;
}) {
  if (!reason) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer or focus events of its own. */}
        <span className="inline-flex" tabIndex={0}>
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent variant="muted" side="bottom" className="max-w-[16rem]">
        {reason}
      </TooltipContent>
    </Tooltip>
  );
}
