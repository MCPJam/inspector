import { usePaginatedQuery } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { benchmarkApi } from "./benchmark-api";

export function BenchmarkRuns({
  suiteId,
  onOpen,
}: {
  suiteId: string;
  onOpen: (runId: string) => void;
}) {
  const history = usePaginatedQuery(
    benchmarkApi.runs,
    { suiteId },
    { initialNumItems: 20 },
  );
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">Runs</h3>
      {history.status === "LoadingFirstPage" ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <>
          {history.status === "Exhausted" && !history.results.length && (
            <p className="text-sm text-muted-foreground">
              No runs yet. Run a pinned Journey after reviewing its environment
              and estimate.
            </p>
          )}
          <div className="divide-y rounded-lg border">
            {history.results.map((run) => (
              <div
                key={run._id}
                className="flex flex-wrap items-center justify-between gap-3 p-3"
              >
                <Button variant="link" onClick={() => onOpen(run._id)}>
                  {run.runNumber ? `Run #${run.runNumber}` : "Open run"}
                </Button>
                <Badge variant="outline">{run.status}</Badge>
                <span className="text-xs text-muted-foreground">
                  {new Date(run.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      {history.status !== "Exhausted" && (
        <Button
          variant="outline"
          disabled={history.status !== "CanLoadMore"}
          onClick={() => history.loadMore(20)}
        >
          Load more runs
        </Button>
      )}
    </section>
  );
}
