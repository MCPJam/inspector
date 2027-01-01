import { CheckCircle2, XCircle } from "lucide-react";
import { cn } from "../cn";

const outcomes = {
  passed: { Icon: CheckCircle2, color: "text-success" },
  failed: { Icon: XCircle, color: "text-destructive" },
} as const;

/** Pair this decorative icon with a visible or accessible outcome label. */
export function OutcomeIcon({
  tone,
  className,
}: {
  tone: keyof typeof outcomes;
  className?: string;
}) {
  const { Icon, color } = outcomes[tone];
  return <Icon className={cn("size-4 shrink-0", color, className)} aria-hidden />;
}
