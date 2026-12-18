import { usePaginatedQuery } from "convex/react";
import {
  makeFunctionReference,
  type PaginationOptions,
  type PaginationResult,
} from "convex/server";
import { isSafeExternalLinkUrl } from "@/lib/safe-external-url";
import { buildEvaluatePath, scopeNavigationTarget } from "@/lib/app-navigation";
import type { ScenarioHead } from "./authoring-api";

import type { ProjectCoverageRow as CoverageRow } from "@mcpjam/sdk/platform";

type Observation = CoverageRow["ui"][number];
type Comparison = CoverageRow["results"][number];

const read = makeFunctionReference<
  "query",
  {
    projectId: string;
    benchmarkIds: string[];
    paginationOpts: PaginationOptions;
  },
  PaginationResult<CoverageRow>
>("journeys:getProjectCoverage");

export function useCoverage(
  projectId: string | undefined,
  benchmarkIds: string[],
) {
  const page = usePaginatedQuery(
    read,
    projectId ? { projectId, benchmarkIds } : "skip",
    { initialNumItems: 25 },
  );
  return {
    ...page,
    byId: new Map(page.results.map((row) => [row.goalId, row])),
  };
}

const labels = {
  observed: "Observed",
  possibleGap: "Possible gap",
  unknown: "Unknown",
  notPinned: "Not pinned",
  notRun: "Not run",
  noGrade: "No grade",
};
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function Observations({ items }: { items: Observation[] }) {
  if (!items.length)
    return <span className="text-muted-foreground">Unknown</span>;
  return items.map(({ status, url, observedAt, scope }, i) => (
    <div key={i} className="space-x-1 wrap-anywhere">
      <span>{labels[status]}</span>
      {scope && <span className="text-muted-foreground">{scope}</span>}
      {observedAt !== undefined && <span>{date.format(observedAt)}</span>}
      {isSafeExternalLinkUrl(url) && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          {new URL(url).hostname}
        </a>
      )}
    </div>
  ));
}

function BenchmarkEvidence({
  result,
  head,
}: {
  result: Comparison;
  head?: ScenarioHead;
}) {
  const {
    benchmarkId,
    benchmarkName,
    revision,
    environmentName,
    environmentId,
    status,
    met,
    graded,
    iterations,
  } = result;
  return (
    <div className="grid gap-x-4 gap-y-1 py-2 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <span className="font-medium wrap-anywhere">{benchmarkName}</span>
      <div className="text-muted-foreground wrap-anywhere">
        {revision !== undefined && (
          <span>
            {head?.title ?? "Journey"} (revision {revision}
            {head && head.revision > revision ? ", older pin" : ""})
          </span>
        )}
        {(environmentName || environmentId) && (
          <div>{environmentName ?? environmentId}</div>
        )}
      </div>
      <span className="tabular-nums">
        {status === "graded" ? `${met}/${graded} met` : labels[status]}
      </span>
      {iterations.length > 0 && (
        <details className="col-span-full">
          <summary className="cursor-pointer text-muted-foreground">
            {iterations.length === 1
              ? "View iteration"
              : `View ${iterations.length} iterations`}
          </summary>
          {iterations.map(
            ({ runId, iterationId, caseId, passed, observedAt }, index) => (
              <a
                key={iterationId}
                className="block py-1 underline"
                href={scopeNavigationTarget(
                  buildEvaluatePath({
                    type: "run-detail",
                    suiteId: benchmarkId,
                    runId,
                    resultPage: { caseKey: caseId, iterationId },
                  }),
                )}
              >
                Iteration {index + 1}:{" "}
                {passed === undefined ? "No grade" : passed ? "Met" : "Not met"}{" "}
                ({date.format(observedAt)})
              </a>
            ),
          )}
        </details>
      )}
    </div>
  );
}

export function CoverageEvidence({
  row,
  benchmarkIds,
  saved,
}: {
  row: CoverageRow;
  benchmarkIds: string[];
  saved: ScenarioHead[];
}) {
  return (
    <div className="mt-2 space-y-2 pl-8 text-xs">
      <dl className="grid gap-3 @lg:grid-cols-3">
        {(["ui", "api", "mcp"] as const).map((surface) => (
          <div key={surface}>
            <dt className="font-medium">{surface.toUpperCase()}</dt>
            <dd>
              <Observations items={row[surface]} />
            </dd>
          </div>
        ))}
      </dl>
      {benchmarkIds.length > 0 && (
        <div className="divide-y border-t">
          {row.results
            .filter((r) => benchmarkIds.includes(r.benchmarkId))
            .map((result, index) => (
              <BenchmarkEvidence
                key={[
                  result.benchmarkId,
                  result.revisionId,
                  result.environmentId,
                  index,
                ].join(":")}
                result={result}
                head={saved.find((h) => h.scenarioId === result.journeyId)}
              />
            ))}
        </div>
      )}
    </div>
  );
}
