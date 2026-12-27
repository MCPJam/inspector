import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../cn";

const alertVariants = cva(
  "relative",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive:
          "text-destructive bg-card [&>svg]:text-current *:data-[slot=alert-description]:text-destructive/90",
        // Tints with the reading foreground: small text never sits on a solid
        // status fill.
        success: "border-success/40 bg-success/10 text-foreground",
        warning: "border-warning/40 bg-warning/10 text-foreground",
      },
      layout: {
        default: "rounded-lg border px-4 py-3 text-sm [&>svg]:text-current",
        detailed:
          "rounded-lg border border-l-2 border-border bg-muted/40 p-3 text-xs dark:bg-muted/20",
        compact: "text-xs",
      },
      tone: {
        info: "[&_[data-slot=alert-icon]]:text-info",
        warning: "[&_[data-slot=alert-icon]]:text-warning",
        error: "[&_[data-slot=alert-icon]]:text-destructive",
      },
    },
    compoundVariants: [
      {
        layout: ["default", "detailed"],
        class:
          "grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4",
      },
      { layout: "default", class: "[&>svg]:translate-y-0.5" },
      // Center the icon against the first line at the alert's text size.
      { layout: "detailed", class: "[&>svg]:translate-y-[calc((1lh_-_100%)/2)]" },
      { layout: "detailed", tone: "info", class: "border-l-info/60" },
      { layout: "detailed", tone: "warning", class: "border-l-warning/60" },
      { layout: "detailed", tone: "error", class: "border-l-destructive/60" },
    ],
    defaultVariants: {
      layout: "default",
    },
  },
);

function Alert({
  className,
  layout,
  variant = layout && layout !== "default" ? null : "default",
  tone,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant, layout, tone }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-muted-foreground col-start-2 grid justify-items-start gap-1 text-sm [&_p]:leading-relaxed",
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
