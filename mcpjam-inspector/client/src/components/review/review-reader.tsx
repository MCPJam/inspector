import { useState } from "react";
import { useAction } from "convex/react";
import { Loader2 } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { TraceViewer } from "../evals/trace-viewer";
import { ErrorCard } from "../ui/error-card";
import { getTrace, type Comparison, type QueueItem, type Suggestion } from "./review-api";
import { Kbd, reviewError } from "./review-parts";

export type Loaded = { trace?: Record<string, unknown>; error?: unknown };

/** Loads traces with the action the iteration page uses, when a session is picked. */
export function useTraces(comparison?: Comparison) {
  const fetchTrace = useAction(getTrace);
  const [traces, setTraces] = useState<Record<string, Loaded>>({});
  const load = (iterationId: string) => {
    setTraces((t) => ({ ...t, [iterationId]: {} }));
    fetchTrace({ iterationId, ...(comparison ? { comparison } : {}) }).then(
      (trace) =>
        setTraces((t) => ({
          ...t,
          [iterationId]: trace ? { trace } : { error: new Error("No saved trace") },
        })),
      (error: unknown) => setTraces((t) => ({ ...t, [iterationId]: { error } })),
    );
  };
  return { traces, load };
}

/** How many user turns a loaded trace has, for the turn picker. */
export function turnCountOf(trace: Record<string, unknown> | undefined): number {
  const messages = trace?.messages;
  return Array.isArray(messages)
    ? messages.filter((m) => (m as { role?: string })?.role === "user").length
    : 0;
}

export function SessionReader({
  blind,
  item,
  position,
  total,
  loaded,
  onRetry,
}: {
  blind: boolean;
  item: Pick<QueueItem, "iterationId" | "caseTitle" | "environment" | "result">;
  position: number;
  total: number;
  loaded: Loaded | undefined;
  onRetry: () => void;
}) {
  const { trace, error } = loaded ?? {};
  const loading = !trace && !error;
  const retry = onRetry;
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-5">
        <h2 className="min-w-0 truncate text-sm font-semibold">{item.caseTitle}</h2>
        <Badge variant="outline" className="shrink-0">
          {item.environment}
        </Badge>
        {!blind && <Badge
          className="shrink-0"
          variant={item.result === "failed" ? "destructive" : "secondary"}
        >
          {item.result === "failed" ? "Failed" : "Passed"}
        </Badge>}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {position} of {total}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {loading ? (
          <div
            className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
            data-testid="review-trace-loading"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading the session...
          </div>
        ) : error || !trace ? (
          <div className="p-4">
            <ErrorCard
              error={reviewError(
                "Couldn't load this session",
                "Retry, or move to the next session. Your notes are saved.",
                error,
              )}
              onRetry={retry}
              density="card"
            />
          </div>
        ) : (
          <TraceViewer
            key={item.iterationId}
            trace={trace}
            forcedViewMode="chat"
            hideToolbar
            fillContent
            frame="none"
            interactive={false}
          />
        )}
      </div>
    </>
  );
}

/** How the queue was picked, counted from the items it holds, so it never names a kind it has none of. */
function howPicked(items: QueueItem[]): string {
  const count = (kind: QueueItem["reason"]["kind"]) => items.filter((i) => i.reason.kind === kind).length;
  const are = (n: number) => (n === 1 ? "is" : "are");
  const typical = count("group");
  const groups = new Set(items.flatMap((i) => (i.reason.kind === "group" ? [i.reason.groupIndex] : []))).size;
  const spread = count("spread");
  const passes = count("same_case");
  const random = count("random");
  return [
    `It picked ${items.length} sessions.`,
    typical > 0
      ? `${typical} ${typical === 1 ? "is a failure" : "are failures"} from ${groups} ${groups === 1 ? "group" : "groups"} of similar failures, the most typical first.`
      : "",
    spread > 0
      ? `${spread} ${spread === 1 ? "is a failure" : "are failures"} spread across cases, because this run's failures are not grouped yet.`
      : "",
    passes > 0 ? `${passes} passed the same cases.` : "",
    random > 0 ? `${random} ${are(random)} picked at random from the whole run.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const STEPS = (items: QueueItem[], blind: boolean) =>
  [
    ["MCPJam picks what to read", blind ? "Read each session before checking the results." : howPicked(items)],
    [
      "You read and note",
      blind
        ? "Write what is wrong in your own words."
        : "Write what is wrong in your own words. A pass can hide trouble too. MCPJam's guess about a session stays hidden until you have left a note on it.",
    ],
    [
      "You decide",
      "MCPJam's suggestions are guesses to check. Accept the ones your reading supports, dismiss the rest, and say where each fix belongs.",
    ],
  ] as const;

export function ReviewOverview({
  blind,
  items,
  suggestions,
  onStart,
}: {
  blind: boolean;
  items: QueueItem[];
  suggestions: Suggestion[];
  onStart: () => void;
}) {
  return (
    <div className="mx-auto w-full max-w-[760px] overflow-auto px-8 py-8">
      <h2 className="text-lg font-semibold">
        Read {items.length} sessions, note what is wrong
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        A finding is one way this server lets its users down. You find them by reading. Your
        notes become the findings, and you decide which ones are real.
      </p>
      <ol className="mt-4 grid gap-3 md:grid-cols-3" data-testid="how-it-works">
        {STEPS(items, blind).map(([title, text], i) => (
          <li key={title} className="rounded-md border border-border bg-card p-3">
            <p className="text-sm font-semibold">
              {i + 1}. {title}
            </p>
            <p className="mt-1 text-sm leading-snug text-muted-foreground">{text}</p>
          </li>
        ))}
      </ol>
      <Button className="mt-5" onClick={onStart} data-testid="start-reading">
        Start reading <Kbd>J</Kbd>
      </Button>
      {suggestions.length > 0 ? (
        <section className="mt-8" data-testid="guesses">
          <h3 className="text-sm font-semibold">Suggested by MCPJam</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Guesses to check when you sort your notes. Each cause stays hidden until you have read.
          </p>
          <ul className="mt-2 divide-y divide-border/60 border-y border-border/60">
            {suggestions.map((s) => (
              <li key={s.id} className="py-3">
                <p className="text-sm font-medium">{s.title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {s.affected.length} {s.affected.length === 1 ? "session" : "sessions"}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
