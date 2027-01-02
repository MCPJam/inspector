import * as React from "react";
import { Slot as SlotPrimitive } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../cn";

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground [a&]:hover:bg-primary/90",
        secondary:
          "border-transparent bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90",
        destructive:
          "border-transparent bg-destructive text-destructive-foreground [a&]:hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline:
          "text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        // For a badge sitting on a primary fill (such as a tooltip pill),
        // where `default` would vanish. The popover pair rather than the
        // primary pair swapped: that one is large-text-only contrast.
        inverse:
          "border-transparent bg-popover text-popover-foreground",
      },
      // A status or severity, as a tint with the reading foreground: small
      // text on a solid status fill falls below AA (see DESIGN.md, Colors).
      // Danger keeps `text-destructive`, the one tint whose text is its hue.
      tone: {
        neutral: "border-border bg-muted text-foreground",
        pending: "border-pending/40 bg-pending/10 text-foreground",
        info: "border-info/40 bg-info/10 text-foreground",
        success: "border-success/40 bg-success/10 text-foreground",
        warning: "border-warning/50 bg-warning/15 text-foreground",
        danger: "border-destructive/40 bg-destructive/10 text-destructive",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant,
  tone,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? SlotPrimitive.Slot : "span";

  return (
    <Comp
      data-slot="badge"
      data-tone={tone ?? undefined}
      className={cn(
        // A tone brings its own fill, so it sits on the outline variant
        // unless the caller asks for another.
        badgeVariants({
          variant: variant ?? (tone ? "outline" : undefined),
          tone,
        }),
        className,
      )}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
