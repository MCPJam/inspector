import type { ReactNode } from "react";
import { ListFilter } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";

export function SwarmFilters({
  activeCount,
  children,
}: {
  activeCount: number;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            aria-label={activeCount > 0 ? `Filters, ${activeCount} active` : undefined}
          >
          <ListFilter aria-hidden />
          Filters
          {activeCount > 0 && <span className="tabular-nums">{activeCount}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="grid w-64 gap-2 bg-card p-3 text-card-foreground shadow-none">
        {children}
      </PopoverContent>
    </Popover>
  );
}
