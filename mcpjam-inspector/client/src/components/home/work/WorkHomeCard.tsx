import type { ReactNode } from "react";
import { Loader2, type LucideIcon } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";

// Two card edges peek 4px and 8px below a card that stands for several.
const STACKED =
  "mb-4 shadow-[0_8px_0_-4px_var(--card),0_8px_0_-3px_var(--border),0_16px_0_-8px_var(--card),0_16px_0_-7px_var(--border)]";

/** A card under Home's greeting: icon tile, title with a pill, text, actions. */
export function WorkHomeCard({
  icon: Icon,
  title,
  pill,
  text,
  actions,
  stacked = false,
}: {
  icon: LucideIcon;
  title: string;
  pill?: ReactNode;
  text: string;
  actions?: ReactNode;
  stacked?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-xl border border-border bg-card p-4",
        stacked && STACKED,
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted">
        <Icon className="size-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm leading-5 font-semibold">{title}</h3>
          {pill}
        </div>
        <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">
          {text}
        </p>
        {actions ? (
          <div className="mt-2.5 flex flex-wrap gap-2">{actions}</div>
        ) : null}
      </div>
    </div>
  );
}

/** ClockPill's info tint without the clock, for a count. */
export function CountPill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-info/18 px-2 text-xs leading-5 font-medium text-foreground">
      {children}
    </span>
  );
}

/**
 * A small card button; while its call runs it shows a spinner and aria-busy.
 * A long label wraps at phone width instead of leaving the card.
 */
export function CardButton({
  label,
  variant = "outline",
  busy = false,
  disabled = false,
  onClick,
}: {
  label: string;
  variant?: "outline" | "ghost";
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant={variant}
      size="sm"
      className="h-auto min-h-8 max-w-full py-1.5 whitespace-normal"
      disabled={disabled || busy}
      aria-busy={busy}
      onClick={onClick}
    >
      {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
      {label}
    </Button>
  );
}
