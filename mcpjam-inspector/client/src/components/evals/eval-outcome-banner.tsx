import type { ComponentProps, ReactNode } from "react";
import { CheckCircle2, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export const OUTCOME_GLYPHS = {
  passed: { Icon: CheckCircle2, cls: "text-success" },
  failed: { Icon: XCircle, cls: "text-destructive" },
};

const TONES = {
  passed: "border-success/30 bg-success/5",
  failed: "border-destructive/30 bg-destructive/5",
  neutral: "border-border bg-muted/20",
};

export function EvalOutcomeBanner({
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
  const glyph = tone === "neutral" ? null : OUTCOME_GLYPHS[tone];
  return (
    <section
      className={cn("flex items-start gap-3 rounded-md border px-4 py-3", TONES[tone], className)}
      {...props}
    >
      {glyph && (
        <glyph.Icon className={cn("mt-0.5 size-4 shrink-0", glyph.cls)} aria-hidden />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2 @min-[32rem]:flex-row @min-[32rem]:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">{heading}</div>
          {description && (
            <p className="line-clamp-2 break-words text-xs text-foreground">{description}</p>
          )}
        </div>
        {summary}
      </div>
    </section>
  );
}
