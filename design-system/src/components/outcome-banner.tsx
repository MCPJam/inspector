import type { ComponentProps, ReactNode } from "react";
import { cn } from "../cn";
import { OutcomeIcon } from "./outcome-icon";

const TONES = {
  passed: "border-success/30 bg-success/5",
  failed: "border-destructive/30 bg-destructive/5",
  neutral: "border-border bg-muted/20",
};

export function OutcomeBanner({
  tone,
  heading,
  description,
  summary,
  className,
  ...props
}: ComponentProps<"section"> & {
  tone: keyof typeof TONES;
  heading: ReactNode;
  description?: string;
  summary?: ReactNode;
}) {
  return (
    <section
      className={cn(
        "flex items-start gap-3 rounded-md border px-4 py-3",
        TONES[tone],
        className,
      )}
      {...props}
    >
      {tone !== "neutral" && <OutcomeIcon tone={tone} className="mt-0.5" />}
      <div className="flex min-w-0 flex-1 flex-col gap-2 @min-[32rem]:flex-row @min-[32rem]:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
            {heading}
          </div>
          {description && (
            <p className="line-clamp-2 break-words text-xs text-foreground">
              {description}
            </p>
          )}
        </div>
        {summary}
      </div>
    </section>
  );
}
