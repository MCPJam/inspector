import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../cn";

/**
 * Compact rounded-full pill for inline counts and status indicators (such as
 * `1 suggested` or `3 passed` in a section header). Tinted surfaces use
 * semantic status tokens so light and dark modes stay in sync with DESIGN.md.
 */
const statusPillVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-px text-xs font-medium tabular-nums [&>svg]:size-3 [&>svg]:shrink-0 [&>svg]:pointer-events-none",
  {
    variants: {
      tone: {
        neutral: "bg-muted text-muted-foreground",
        info: "bg-info/10 text-info",
        success: "bg-success/15 text-success",
        warning: "bg-warning/15 text-warning-foreground",
        pending: "bg-pending/15 text-pending-foreground",
        destructive: "bg-destructive/10 text-destructive",
      },
    },
    defaultVariants: {
      tone: "neutral",
    },
  },
);

type StatusPillProps = React.ComponentProps<"span"> &
  VariantProps<typeof statusPillVariants>;

function StatusPill({
  className,
  tone = "neutral",
  ...props
}: StatusPillProps) {
  return (
    <span
      data-slot="status-pill"
      data-tone={tone}
      className={cn(statusPillVariants({ tone }), className)}
      {...props}
    />
  );
}

export { StatusPill, statusPillVariants };
export type { StatusPillProps };
