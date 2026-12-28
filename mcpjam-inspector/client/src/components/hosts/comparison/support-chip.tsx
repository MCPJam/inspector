import { cn } from "@/lib/utils";
import type { SupportLevel } from "./support-level";

/**
 * caniuse-style support pill: a colored dot + label. Tinted surface (`/40–/50`)
 * with a full-token dot and `text-foreground`, per the surface-vs-foreground
 * opacity convention. `untested` is outlined rather than filled so "no
 * reading" never looks like `neutral`'s "known off".
 */

const LEVEL_SURFACE: Record<SupportLevel, string> = {
  supported: "bg-success/50 text-foreground",
  partial: "bg-warning/50 text-foreground",
  neutral: "bg-muted/40 text-muted-foreground",
  unsupported: "bg-destructive/50 text-foreground",
  beta: "bg-info/40 text-foreground",
  // The 1px border replaces 1px of padding so the chip keeps its size.
  untested:
    "border border-dashed border-muted-foreground/40 px-[7px] py-px text-muted-foreground",
};

const LEVEL_DOT: Record<SupportLevel, string> = {
  supported: "bg-success",
  partial: "bg-warning",
  neutral: "bg-muted-foreground/50",
  unsupported: "bg-destructive",
  beta: "bg-info",
  untested: "border border-muted-foreground/60",
};

export function SupportChip({
  level,
  label,
  className,
  truncateLabel = false,
}: {
  level: SupportLevel;
  label: string;
  className?: string;
  truncateLabel?: boolean;
}) {
  return (
    <span
      data-support-level={level}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5",
        truncateLabel && "max-w-full",
        "text-[11px] font-medium leading-none whitespace-nowrap",
        LEVEL_SURFACE[level],
        className
      )}
    >
      <span
        aria-hidden
        data-support-dot=""
        className={cn("size-1.5 rounded-full", LEVEL_DOT[level])}
      />
      {truncateLabel ? (
        <span className="min-w-0 truncate">{label}</span>
      ) : (
        label
      )}
    </span>
  );
}
