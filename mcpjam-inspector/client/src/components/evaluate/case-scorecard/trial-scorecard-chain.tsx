import { Fragment, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import type { UserValueStage } from "@mcpjam/sdk/contract";
import { USER_VALUE_STAGES } from "@mcpjam/sdk/contract";
import { cn } from "@/lib/utils";

export type TrialScorecardChainStage = {
  stage: UserValueStage;
  label: string;
  question: string;
  state?: { label: string; tone: "passed" | "failed" | "neutral" };
  content: ReactNode;
};

const GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  stages: readonly UserValueStage[];
  grid: string;
}> = [
  {
    id: "client",
    label: "Client",
    stages: ["connection", "discovery", "selection"],
    grid: "@min-[32rem]:grid-cols-3",
  },
  {
    id: "server",
    label: "Server",
    stages: ["call", "response"],
    grid: "@min-[32rem]:grid-cols-2",
  },
  {
    id: "client-return",
    label: "Client return",
    stages: ["userValue"],
    grid: "grid-cols-1",
  },
];

export function TrialScorecardChain({
  notice,
  stages,
  selectedStage,
  onSelectStage,
}: {
  notice?: ReactNode;
  stages: readonly TrialScorecardChainStage[];
  selectedStage: UserValueStage | null;
  onSelectStage: (stage: UserValueStage) => void;
}) {
  const byStage = new Map(stages.map((stage) => [stage.stage, stage]));
  const selected = selectedStage ? byStage.get(selectedStage) : undefined;

  return (
    <section className="space-y-4" aria-label="User-value chain">
      {notice}
      <header className="space-y-1">
        <h3 className="text-sm font-semibold text-foreground">Stage findings</h3>
        <p className="text-xs text-muted-foreground">
          Stage grades are separate from the iteration verdict.
        </p>
      </header>
      <div className="grid gap-3 @min-[52rem]:grid-cols-[minmax(0,3fr)_auto_minmax(0,2fr)_auto_minmax(0,1fr)]">
        {GROUPS.map((group, index) => {
          const groupStages = group.stages.flatMap((stage) => {
            const item = byStage.get(stage);
            return item ? [item] : [];
          });
          return (
            <Fragment key={group.id}>
              <section
                aria-label={`${group.label} stages`}
                className="min-w-0"
                role="group"
              >
                <h4 className="mb-1.5 rounded-md bg-muted/60 px-2.5 py-1.5 text-xs font-medium text-muted-foreground">
                  {group.label}
                </h4>
                {groupStages.length > 0 ? (
                  <div className={cn("grid gap-2", group.grid)}>
                    {groupStages.map((stage) => {
                      const selected = selectedStage === stage.stage;
                      const ordinal = String(
                        USER_VALUE_STAGES.indexOf(stage.stage) + 1,
                      ).padStart(2, "0");
                      return (
                        <button
                          key={stage.stage}
                          type="button"
                          data-testid={`user-value-stage-${stage.stage}`}
                          data-stage={stage.stage}
                          aria-label={`${stage.label}. ${stage.question}${stage.state ? `. ${stage.state.label}` : ""}`}
                          aria-pressed={selected}
                          onClick={() => onSelectStage(stage.stage)}
                          className={cn(
                            "flex min-h-24 min-w-0 flex-col rounded-md border bg-background p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            selected
                              ? "border-primary ring-1 ring-primary"
                              : "border-border hover:bg-muted/30",
                          )}
                        >
                          <span className="mb-2 flex w-full items-center justify-between gap-2">
                            <span className="text-[10px] tabular-nums text-muted-foreground">
                              {ordinal}
                            </span>
                            {stage.state ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "h-2 w-2 shrink-0 rounded-full",
                                    stage.state.tone === "passed"
                                      ? "bg-success"
                                      : stage.state.tone === "failed"
                                        ? "bg-destructive"
                                        : "border border-muted-foreground/50",
                                  )}
                                />
                                <span className="text-[10px] text-muted-foreground">
                                  {stage.state.label}
                                </span>
                              </span>
                            ) : null}
                          </span>
                          <span className="text-xs font-semibold text-foreground">
                            {stage.label}
                          </span>
                          <span className="mt-1 line-clamp-3 text-[11px] leading-snug text-muted-foreground">
                            {stage.question}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-md border border-dashed border-border/60 px-2.5 py-3 text-xs text-muted-foreground">
                    No stage rows recorded.
                  </p>
                )}
              </section>
              {index < GROUPS.length - 1 ? (
                <ArrowRight
                  aria-hidden="true"
                  className="hidden h-4 w-4 self-center text-muted-foreground @min-[52rem]:block"
                />
              ) : null}
            </Fragment>
          );
        })}
      </div>
      {selected ? (
        <div className="min-w-0" data-testid="user-value-stage-detail">
          {selected.content}
        </div>
      ) : (
        <p className="rounded-md border border-border/60 px-3 py-2 text-sm text-muted-foreground">
          Stage details are unavailable for this iteration.
        </p>
      )}
    </section>
  );
}
