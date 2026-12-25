import { useMemo, useState, type ReactNode } from "react";
import { useAction, useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  ChevronRight,
  ImageIcon,
  MessagesSquare,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import type { JudgeEvidenceManifest } from "@mcpjam/sdk/contract";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import { useActorCanQuery } from "@/hooks/use-actor-can-query";

export type EvidenceSource =
  | { iterationId: string }
  | { sessionId: string; generationId: string };
type Summary = Pick<
  JudgeEvidenceManifest,
  "messageCount" | "screenshotCount" | "toolResultCount" | "changes"
> & { revision: string };
type Change = NonNullable<Summary["changes"]>[number];
type Details = {
  goal?: string;
  judgeNote?: string;
  criteria?: string[];
  verified: { text: string; instructions: string | null } | null;
};
const summaryQuery = makeFunctionReference<
  "query",
  { source: EvidenceSource },
  Summary | null
>("goalCompletion:judgeEvidenceSummary");
const readText = makeFunctionReference<
  "action",
  { source: EvidenceSource; revision: string },
  Details | null
>("goalCompletionAction:judgeEvidenceText");

function kilobytes(bytes: number) {
  if (bytes > 0 && bytes < 10) return "<0.01 KB";
  return (
    (bytes / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " KB"
  );
}

function describe(change: Change, screenshotCount?: number) {
  const index = Number(change.item.match(/\[(\d+)\]/)?.[1]) + 1;
  switch (change.reason) {
    case "widget_html":
      return [
        `Widget ${index}`,
        change.usedScreenshots
          ? "HTML left out. The judge used the screenshots."
          : change.usedScreenshots === false || screenshotCount === 0
            ? "HTML left out. The judge used the recorded activity instead."
            : "HTML left out.",
      ];
    case "unsupported_media":
      return [
        `Artifact ${index}`,
        "Left out because the judge can’t read this media type.",
      ];
    case "context_limit":
      return [
        change.item.startsWith("messages")
          ? `Tool result in message ${index}`
          : `Widget ${index} tool result`,
        "Result shortened to fit the judge’s limit.",
      ];
    default:
      return [
        change.item,
        change.action === "shortened" ? "Shortened." : "Left out.",
      ];
  }
}

function ExactText({
  source,
  revision,
}: {
  source: EvidenceSource;
  revision: string;
}) {
  const read = useAction(readText);
  const [details, setDetails] = useState<
    Details | null | "idle" | "loading" | "error"
  >("idle");
  async function open() {
    setDetails("loading");
    try {
      setDetails(await read({ source, revision }));
    } catch {
      setDetails("error");
    }
  }
  if (typeof details === "string")
    return (
      <>
        {details === "error" && (
          <p role="alert" className="mt-3 text-destructive">
            Couldn’t load the exact text.
          </p>
        )}
        <Button
          variant="outline"
          size="sm"
          type="button"
          className="mt-3"
          disabled={details === "loading"}
          onClick={open}
        >
          {details === "loading" ? "Loading exact text…" : "Show exact text"}
        </Button>
      </>
    );
  const { goal, judgeNote, criteria, verified } = details ?? {};
  return (
    <div className="mt-3 min-w-0 space-y-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {goal && (
        <div>
          <h4 className="font-medium">Goal</h4>
          {goal}
        </div>
      )}
      {judgeNote && (
        <div>
          <h4 className="font-medium">Judge note</h4>
          {judgeNote}
        </div>
      )}
      {!!criteria?.length && (
        <div>
          <h4 className="font-medium">Criteria</h4>
          <ul className="list-disc pl-4">
            {criteria.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      {verified ? (
        <>
          <h4 className="font-medium">Exact evidence text</h4>
          <pre
            aria-label="Exact evidence text"
            tabIndex={0}
            className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-code text-xs whitespace-pre-wrap"
          >
            {verified.text}
          </pre>
          {verified.instructions ? (
            <details>
              <summary className="cursor-pointer font-medium">
                Judge instructions
              </summary>
              <pre className="mt-2 max-h-60 overflow-auto font-sans whitespace-pre-wrap">
                {verified.instructions}
              </pre>
            </details>
          ) : (
            <p>The judge’s instructions have changed since this grade.</p>
          )}
        </>
      ) : (
        <p>The exact text isn’t available for this grade.</p>
      )}
    </div>
  );
}

function Disclosure({
  source,
  summary,
}: {
  source: EvidenceSource;
  summary: Summary;
}) {
  const counts = [
    [MessagesSquare, summary.messageCount, "message"],
    [Wrench, summary.toolResultCount, "tool result"],
    [ImageIcon, summary.screenshotCount, "screenshot"],
  ] as const;
  return (
    <Collapsible className="min-w-0 border-t border-border/60 text-xs">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-md px-3 py-2.5 font-medium hover:bg-muted/40">
        <ChevronRight
          className="size-3.5 group-data-[state=open]:rotate-90"
          aria-hidden
        />
        What the judge saw
      </CollapsibleTrigger>
      <CollapsibleContent className="max-h-96 overflow-auto px-3 pb-3 sm:pl-9">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-1">
          {counts.map(
            ([Icon, count, label]) =>
              count !== undefined && (
                <span key={label} className="inline-flex items-center gap-1.5">
                  <Icon
                    className="size-3.5 text-muted-foreground"
                    aria-hidden
                  />
                  {count} {label}
                  {count === 1 ? "" : "s"}
                </span>
              ),
          )}
        </div>
        {!!summary.changes?.length && (
          <ul className="mt-2 divide-y border-t">
            {summary.changes.map((change, i) => {
              const [label, reason] = describe(change, summary.screenshotCount);
              const original = kilobytes(change.originalBytes);
              const sent = kilobytes(change.sentBytes);
              return (
                <li
                  key={i}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pt-3 pb-2"
                >
                  <div className="min-w-0 grow basis-72">
                    <div className="font-medium">{label}</div>
                    <p className="mt-1 leading-relaxed text-foreground/80">
                      {reason}
                    </p>
                  </div>
                  <span
                    className="whitespace-nowrap tabular-nums"
                    aria-label={`${original} original, ${sent} sent`}
                  >
                    {original} → {sent}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <ExactText source={source} revision={summary.revision} />
      </CollapsibleContent>
    </Collapsible>
  );
}

type Slots = { warning?: ReactNode; disclosure?: ReactNode };
type Props = { source?: EvidenceSource; children: (slots: Slots) => ReactNode };

export function JudgeEvidence({ source, children }: Props) {
  return source ? (
    <GradeEvidence key={JSON.stringify(source)} source={source}>
      {children}
    </GradeEvidence>
  ) : (
    children({})
  );
}

function GradeEvidence({ source, children }: Required<Props>) {
  const canQuery = useActorCanQuery();
  const queries = useMemo(() => {
    const requests: Parameters<typeof useQueries>[0] = {};
    if (canQuery) requests.summary = { query: summaryQuery, args: { source } };
    return requests;
  }, [canQuery, source]);
  const summary: Summary | Error | null | undefined =
    useQueries(queries).summary;
  if (!summary || summary instanceof Error) return children({});
  const shortened = summary.changes?.some(
    (change) => change.action === "shortened",
  );
  return children({
    warning: shortened && (
      <Badge tone="warning" className="max-w-full whitespace-normal text-left">
        <TriangleAlert className="shrink-0" aria-hidden />
        Graded on shortened evidence
      </Badge>
    ),
    disclosure: (
      <Disclosure key={summary.revision} source={source} summary={summary} />
    ),
  });
}
