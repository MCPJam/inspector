import type { ComponentProps } from "react";
import { cn } from "../cn";
import { Badge } from "./badge";

export const RESULT_BADGE_BASE =
  "inline-flex shrink-0 items-center whitespace-nowrap rounded-sm border border-transparent px-1.5 py-0.5 text-[10px] font-semibold uppercase";

export const RESULT_BADGE_TONE = {
  passed: "border-success bg-success/50 text-foreground dark:bg-success/35",
  failed: "border-destructive bg-destructive/50 text-foreground dark:bg-destructive/35",
  warning: "bg-warning/20 text-foreground",
  neutral: "bg-muted text-muted-foreground",
} as const;

/** A text-only result. Color reinforces the label. */
export function ResultBadge({
  tone,
  children,
  accessiblePrefix,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  tone: keyof typeof RESULT_BADGE_TONE;
  children: string;
  accessiblePrefix?: string;
}) {
  return (
    <Badge
      variant="outline"
      data-slot="result-badge"
      className={cn(RESULT_BADGE_BASE, RESULT_BADGE_TONE[tone], className)}
      {...props}
    >
      {accessiblePrefix && <span className="sr-only">{accessiblePrefix}</span>}
      {children}
    </Badge>
  );
}
