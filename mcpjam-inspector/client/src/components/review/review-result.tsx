import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { ClimbFromRunAction } from "@/components/climbs/ClimbFromRunButton";
import { fixShort } from "./review-api";
import { FindingFollowUpActions } from "./finding-follow-up-actions";
import { sourceLabel, type SortCard } from "./review-cards";

export function ResultStep({
  cards,
  noteCount,
  onBackToSort,
  projectId,
  runId,
  serverNames,
  suiteId,
  findingAction,
  journeyClimbAction,
}: {
  cards: SortCard[];
  noteCount: number;
  onBackToSort: () => void;
  projectId?: string;
  runId: string;
  serverNames?: string[];
  suiteId?: string;
  findingAction?: (findingId: string) => ReactNode;
  journeyClimbAction?: ReactNode;
}) {
  const accepted = cards.filter((c) => c.status === "accepted");
  const dismissed = cards.filter((c) => c.status === "dismissed");
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto w-full max-w-[760px] px-8 py-8">
        <h2 className="text-lg font-semibold" data-testid="result-title">
          {accepted.length} {accepted.length === 1 ? "finding" : "findings"} accepted
          {dismissed.length > 0 ? `, ${dismissed.length} dismissed` : ""}
        </h2>
        {noteCount > 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">
            {noteCount === 1
              ? "1 note stays on its session."
              : `${noteCount} notes stay on their sessions.`}
          </p>
        ) : null}
        <h3 className="mb-2 mt-6 text-sm font-semibold">Accepted</h3>
        {accepted.length > 0 ? (
          <ul className="divide-y divide-border/60 border-y border-border/60">
            {accepted.map((c) => (
              <li key={c.id} className="flex items-start gap-4 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{c.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {sourceLabel(c.source)} · {c.sessionCount}{" "}
                    {c.sessionCount === 1 ? "session" : "sessions"}
                  </p>
                  {suiteId && projectId && c.decidedId && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">
                      {c.fixIn !== "client" && c.fixIn !== "test" && findingAction?.(c.decidedId)}
                      <FindingFollowUpActions
                        findingId={c.decidedId}
                        projectId={projectId}
                        suiteId={suiteId}
                        runId={runId}
                      />
                    </div>
                  )}
                </div>
                <Badge variant="outline" className="shrink-0" data-testid={`result-fix-${c.id}`}>
                  Fix: {fixShort(c.fixIn)}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            No finding is accepted yet. Go back to sorting to accept one.
          </p>
        )}
        {dismissed.length > 0 ? (
          <>
            <h3 className="mb-2 mt-6 text-sm font-semibold">Dismissed</h3>
            <ul className="divide-y divide-border/60 border-y border-border/60">
              {dismissed.map((c) => (
                <li key={c.id} className="py-3.5 text-sm text-muted-foreground">
                  {c.title}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onBackToSort}>
            <ArrowLeft /> Back to sorting
          </Button>
          {journeyClimbAction ?? (
            <ClimbFromRunAction projectId={projectId} runId={runId} serverNames={serverNames} />
          )}
        </div>
      </div>
    </div>
  );
}
