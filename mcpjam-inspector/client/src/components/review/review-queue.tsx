import { Check, Circle, NotebookPen } from "lucide-react";
import { cn } from "@/lib/utils";
import type { QueueItem } from "./review-api";

export type Mark = "unread" | "clear" | "noted";

const SECTIONS: {
  title: string;
  why: string;
  pick: (i: QueueItem) => boolean;
}[] = [
  {
    title: "Failed, from each group",
    why: "MCPJam grouped the failed sessions by what went wrong. These are the most typical of each group.",
    pick: (i) => i.reason.kind === "group",
  },
  {
    title: "Failed, spread across cases",
    why: "This run has no failure groups yet, so these are spread across cases and environments.",
    pick: (i) => i.reason.kind === "spread",
  },
  {
    title: "Passed, same cases",
    why: "One pass for each case above, to compare.",
    pick: (i) => i.reason.kind === "same_case",
  },
  {
    title: "Picked at random",
    why: "From the whole run, to catch what the grouping misses.",
    pick: (i) => i.reason.kind === "random",
  },
];

/** The queue in the order the left pane shows it. */
export const orderItems = (items: QueueItem[]) =>
  SECTIONS.flatMap((s) => items.filter(s.pick));

function MarkIcon({ mark }: { mark: Mark }) {
  if (mark === "noted")
    return <NotebookPen className="mt-0.5 size-4 shrink-0 text-primary-strong" aria-label="Has notes" />;
  if (mark === "clear")
    return <Check className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Nothing to note" />;
  return <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground/50" aria-label="Not read yet" />;
}

export function ReviewQueue({
  blind,
  items,
  currentId,
  markOf,
  onPick,
}: {
  blind: boolean;
  items: QueueItem[];
  currentId: string | null;
  markOf: (sessionId: string) => Mark;
  onPick: (sessionId: string) => void;
}) {
  const sections = blind ? [{ title: "Sessions", why: "", pick: () => true }] : SECTIONS;
  return (
    <nav aria-label="Review queue" className="pb-4">
      {sections.map((section) => {
        const rows = items.filter(section.pick);
        if (rows.length === 0) return null;
        return (
          <section
            key={section.title}
            className="border-b border-border/60 pb-2 pt-3 last:border-b-0"
            aria-label={section.title}
          >
            {!blind && <div className="px-3 pb-1">
              <p className="text-sm font-semibold">{section.title}</p>
              <p className="text-xs leading-snug text-muted-foreground">{section.why}</p>
            </div>}
            {rows.map((item) => (
              <button
                key={item.sessionId}
                type="button"
                onClick={() => onPick(item.sessionId)}
                aria-current={item.sessionId === currentId}
                data-testid={`queue-row-${item.sessionId}`}
                className={cn(
                  "flex w-full items-start gap-2.5 border-l-2 px-3 py-2 text-left",
                  item.sessionId === currentId
                    ? "border-primary bg-accent"
                    : "border-transparent hover:bg-muted/60",
                )}
              >
                <MarkIcon mark={markOf(item.sessionId)} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-sm font-medium">{item.environment}</span>
                    {!blind && <span
                      className={cn(
                        "text-xs",
                        item.result === "failed" ? "text-destructive" : "text-muted-foreground",
                      )}
                    >
                      {item.result === "failed" ? "Failed" : "Passed"}
                    </span>}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {item.caseTitle}
                  </span>
                </span>
              </button>
            ))}
          </section>
        );
      })}
    </nav>
  );
}
