import type { ComponentProps } from "react";
import { cn } from "../cn";
import { Badge } from "./badge";

export const RESULT_BADGE_BASE =
  "inline-flex shrink-0 items-center whitespace-nowrap rounded border-0 px-1.5 py-1 text-[10px] font-semibold uppercase";

export const RESULT_BADGE_TONE = {
  passed: "bg-success/15 text-foreground dark:text-result-pass",
  failed: "bg-destructive/10 text-result-fail",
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
