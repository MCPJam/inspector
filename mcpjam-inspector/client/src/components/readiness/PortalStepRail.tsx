/**
 * The portal's steps down the left edge, marked the way the portal marks
 * them, with MCPJam's counts beside each.
 *
 * The app's `ProgressStepper` derives every step's look from one active
 * index, so it cannot show something to fix on step 3 while step 7 is open.
 */
import { Check } from "lucide-react";
import { cn } from "@mcpjam/design-system/cn";

export interface RailStep {
  id: string;
  title: string;
  /** The portal's missing answers plus MCPJam's blockers. */
  toFix: number;
  likelyFlags: number;
  notChecked: number;
}

/**
 * The portal marks a step only once you leave it or open the review page.
 * A run reads every step, so it marks them all.
 */
export function portalMarks(
  left: ReadonlySet<number>,
  active: number,
  last: number,
  hasRun: boolean,
): (index: number) => boolean {
  const all = hasRun || left.has(last) || active === last;
  return (index) => all || left.has(index);
}

function Count({
  value,
  label,
  className,
}: {
  value: number;
  label: string;
  className: string;
}) {
  if (value <= 0) return null;
  return (
    <span
      title={`${value} ${label}`}
      className={cn(
        "flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs tabular-nums",
        className,
      )}
    >
      {value}
      <span className="sr-only"> {label}</span>
    </span>
  );
}

export function PortalStepRail({
  label,
  steps,
  active,
  marked,
  onSelect,
  showCompletionMarks = true,
  preview = false,
  labeledCounts = false,
}: {
  label: string;
  steps: readonly RailStep[];
  active: number;
  marked: (index: number) => boolean;
  onSelect: (index: number) => void;
  showCompletionMarks?: boolean;
  preview?: boolean;
  labeledCounts?: boolean;
}) {
  return (
    <nav
      aria-label={label}
      className={cn("shrink-0 pt-1", !labeledCounts && "w-56")}
    >
      {(preview || labeledCounts) && (
        <p className="px-2.5 pb-2 text-xs font-medium text-muted-foreground">
          Portal steps
        </p>
      )}
      <ol
        className={cn(
          "gap-0.5",
          labeledCounts
            ? "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1"
            : "flex flex-col",
        )}
      >
        {steps.map((step, index) => {
          const toFix = marked(index) ? step.toFix : 0;
          // The portal's tick: nothing required is missing. Never a pass of
          // MCPJam's checks, whose open results show as counts beside it. The
          // review page has none, since MCPJam does not submit.
          const done = showCompletionMarks && marked(index) && toFix === 0 && index < steps.length - 1;
          return (
            <li
              key={step.id}
              aria-current={index === active ? "step" : undefined}
            >
              <button
                type="button"
                disabled={preview}
                onClick={() => onSelect(index)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  labeledCounts && "items-start py-2",
                  preview
                    ? "text-muted-foreground"
                    : index === active
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent/60",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-full text-xs tabular-nums",
                    done
                      ? "bg-foreground text-background"
                      : "border border-muted-foreground/60 text-muted-foreground",
                  )}
                >
                  {done ? (
                    <Check className="size-3" strokeWidth={3} />
                  ) : (
                    index + 1
                  )}
                </span>
                <span
                  className={cn("min-w-0 flex-1", !labeledCounts && "truncate")}
                >
                  {step.title}
                  {done ? <span className="sr-only">, complete</span> : null}
                  {labeledCounts && (
                    <span className="flex flex-wrap gap-x-2.5 text-xs tabular-nums text-muted-foreground">
                      {toFix > 0 && (
                        <span className="font-medium text-foreground">
                          {toFix} to fix
                        </span>
                      )}
                      {step.likelyFlags > 0 && (
                        <span>{step.likelyFlags} to review</span>
                      )}
                      {step.notChecked > 0 && (
                        <span>{step.notChecked} not checked</span>
                      )}
                    </span>
                  )}
                </span>
                {!labeledCounts && (
                  <>
                    <Count
                      value={toFix}
                      label="to fix"
                      className="bg-destructive/20 text-destructive"
                    />
                    <Count
                      value={step.likelyFlags}
                      label="likely flags"
                      className="border border-dashed border-warning text-foreground"
                    />
                    <Count
                      value={step.notChecked}
                      label="not checked"
                      className="border border-dashed border-muted-foreground/60 text-muted-foreground"
                    />
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
