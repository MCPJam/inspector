import { ClipboardCheck, FileText, Route } from "lucide-react";
import { cn } from "@mcpjam/design-system/cn";

export const prepareEnabled = true;

const stages = [
  { name: "Check server", icon: ClipboardCheck, hint: "Test the live server" },
  { name: "Prepare", icon: FileText, hint: "Complete the application" },
  { name: "Submit & track", icon: Route, hint: "Open the portal and track status" },
] as const;

export type Phase = (typeof stages)[number]["name"];

export function PhaseNav({
  phase,
  go,
  disabled,
}: {
  phase: Phase;
  go: (next: Phase) => void;
  disabled: boolean;
}) {
  return (
    <ol aria-label="Submission phases" className="flex overflow-hidden rounded-xl border bg-border">
      {stages.map(({ name, icon: Icon, hint }) => {
        if (name === "Prepare" && !prepareEnabled) return null;
        return (
          <li
            key={name}
            className="group min-w-0 flex-1"
            aria-current={name === phase ? "step" : undefined}
          >
            <button
              disabled={disabled}
              onClick={() => go(name)}
              className={cn(
                "group-last:-mr-3 -ml-2.5 flex h-full w-[calc(100%+10px)] items-center justify-center gap-3 bg-background px-4 py-3 text-left text-xs hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring @[46rem]:justify-start @[46rem]:pl-7 @[46rem]:text-sm",
                "[clip-path:polygon(0_0,calc(100%-12px)_0,100%_50%,calc(100%-12px)_100%,0_100%,12px_50%)] group-last:w-[calc(100%+23px)]",
                name === phase && "bg-[color-mix(in_oklch,var(--primary)_11%,var(--background))]",
              )}
            >
              <span
                className={cn(
                  "hidden size-9 shrink-0 place-items-center rounded-lg border bg-background text-muted-foreground @[46rem]:grid",
                  name === phase && "border-primary/40 text-primary",
                )}
              >
                <Icon className="size-5" aria-hidden />
              </span>
              <span>
                <strong className="font-semibold">{name}</strong>
                <span className="hidden text-xs text-muted-foreground @[52rem]:block">{hint}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
