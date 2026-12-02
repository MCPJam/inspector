import { useId } from "react";
import { Info } from "lucide-react";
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

const SUITE_OWNERSHIP_INFO_COPY =
  "This suite’s settings are managed outside the app and are read-only here. Update the source that defines the suite, or duplicate it to edit a copy.";

export function SuiteOwnershipInfoButton() {
  const descriptionId = useId();

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild aria-describedby={descriptionId}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-muted-foreground"
              aria-label="Why can't I edit this suite?"
              data-testid="suite-detail-ownership-info"
            >
              <Info className="size-4" aria-hidden />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent
          variant="muted"
          side="bottom"
          className="max-w-[20rem] text-left leading-relaxed"
        >
          {SUITE_OWNERSHIP_INFO_COPY}
        </TooltipContent>
      </Tooltip>
      <span id={descriptionId} className="sr-only">
        {SUITE_OWNERSHIP_INFO_COPY}
      </span>
      <PopoverContent
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="text-left leading-relaxed"
      >
        {SUITE_OWNERSHIP_INFO_COPY}
      </PopoverContent>
    </Popover>
  );
}
