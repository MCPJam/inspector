import { useState, type Dispatch, type SetStateAction } from "react";
import { useQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { ErrorBoundary } from "../ui/error-boundary";
import {
  similarSessions,
  type DiscoveryScope,
  type SimilarSession,
} from "./review-api";
import { SessionReader, useTraces } from "./review-reader";

export type Choices = Record<
  string,
  { noteId: string; decision: "included" | "kept" | "dismissed" }
>;

type Props = {
  scope: DiscoveryScope;
  noteId: string;
  choices: Choices;
  setChoices: Dispatch<SetStateAction<Choices>>;
};

export function Discovery(props: Props) {
  return (
    <ErrorBoundary
      name="review-comparison"
      fallback={({ reset }) => (
        <>
          <p role="alert" className="text-sm">
            Couldn’t load similar sessions. You can still add a finding from
            your notes.
          </p>
          <Button variant="outline" size="sm" onClick={reset}>
            Retry comparison
          </Button>
        </>
      )}
    >
      <Matches {...props} />
    </ErrorBoundary>
  );
}

function Matches({
  scope: { projectId, runId },
  noteId,
  choices,
  setChoices,
}: Props) {
  const comparison = { projectId, runId, noteId };
  const results = useQuery(similarSessions, comparison);
  const [open, setOpen] = useState<string | null>(null);
  const { traces, load } = useTraces(comparison);
  if (!results)
    return (
      <p role="status" className="text-sm">
        Looking for similar sessions…
      </p>
    );
  const { current, previous, partial } = results;
  function group(rows: SimilarSession[], earlier: boolean) {
    if (!rows.length) return null;
    return (
      <section className="space-y-2">
        <h4 className="text-sm font-medium">
          {earlier ? "Earlier runs" : "This run"}
        </h4>
        {earlier && (
          <p className="text-xs text-muted-foreground">
            Keep examples here for comparison only. They won’t be added to this
            finding.
          </p>
        )}
        <ul className="divide-y divide-border">
          {rows.map((row, index) => {
            const id = row.sessionId;
            const choice = choices[id]?.decision;
            const expanded = open === id;
            return (
              <li key={id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-medium">
                    {earlier && `Run ${row.runNumber} · `}
                    {row.caseTitle}
                  </span>
                  <Badge variant="outline">
                    {row.result === "passed" ? "Passed" : "Failed"}
                  </Badge>
                  {choice && (
                    <span className="text-xs text-muted-foreground">
                      {choice === "dismissed"
                        ? "Dismissed"
                        : earlier
                          ? "Kept for comparison"
                          : "Included"}
                    </span>
                  )}
                </div>
                {choice !== "dismissed" && (
                  <>
                    <p className="break-words text-xs text-muted-foreground">
                      {row.environment} · {row.reason}
                    </p>
                    <p className="line-clamp-2 break-words">{row.prompt}</p>
                    {row.toolCalls.length > 0 && (
                      <p className="break-words text-xs text-muted-foreground">
                        {row.truncated
                          ? "First recorded calls"
                          : "Recorded calls"}
                        : {row.toolCalls.join(", ")}
                      </p>
                    )}
                    {expanded && (
                      <div className="flex h-96 min-w-0 flex-col overflow-hidden rounded-md border border-border">
                        <SessionReader
                          blind={false}
                          item={row}
                          position={index + 1}
                          total={rows.length}
                          loaded={traces[row.iterationId]}
                          onRetry={() => load(row.iterationId)}
                        />
                      </div>
                    )}
                  </>
                )}
                <div className="flex flex-wrap gap-1">
                  {choice !== "dismissed" && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-expanded={expanded}
                      onClick={() => {
                        setOpen(expanded ? null : id);
                        if (!expanded && !traces[row.iterationId])
                          load(row.iterationId);
                      }}
                    >
                      {expanded ? "Close session" : "Inspect session"}
                    </Button>
                  )}
                  {choice ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setChoices((c) => {
                          const next = { ...c };
                          delete next[id];
                          return next;
                        })
                      }
                    >
                      Undo
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setChoices((c) => ({
                            ...c,
                            [id]: {
                              noteId,
                              decision:
                                earlier || row.runId !== runId
                                  ? "kept"
                                  : "included",
                            },
                          }))
                        }
                      >
                        {earlier ? "Keep for comparison" : "Include"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setChoices((c) => ({
                            ...c,
                            [id]: { noteId, decision: "dismissed" },
                          }))
                        }
                      >
                        Dismiss
                      </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }
  return (
    <div className="space-y-3 border-y border-border py-3">
      <h3 className="text-sm font-semibold">Similar sessions</h3>
      {partial && (
        <p role="status" className="text-xs text-muted-foreground">
          Partial results. Some sessions or earlier runs couldn’t be checked or
          shown.
        </p>
      )}
      {!current.length && !previous.length && (
        <p className="text-sm">
          No matches in the sessions checked. You can still add a finding from
          your notes.
        </p>
      )}
      {group(current, false)}
      {group(previous, true)}
    </div>
  );
}
