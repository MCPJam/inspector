import { usePaginatedQuery } from "convex/react";
import { Link, useLocation } from "react-router";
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
  possibleGap: "Gap flagged",
  unknown: "Unknown",
  notPinned: "Not pinned",
  notRun: "Not run",
  noGrade: "No grade",
};
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function Observations({ items }: { items: Observation[] }) {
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

export function BenchmarkEvidence({
  result,
  head,
}: {
  result: Comparison;
  head?: ScenarioHead;
}) {
  const { pathname } = useLocation();
  const {
    benchmarkId,
    revision,
    environmentName,
    environmentId,
    status,
    met,
    graded,
    iterations,
  } = result;
  const title =
    head && head.revisionId === result.revisionId ? head.title : undefined;
  return (
    <div className="space-y-1 wrap-anywhere">
      <span className="font-medium tabular-nums">
        {status === "graded" ? `${met}/${graded} met` : labels[status]}
      </span>
      {revision !== undefined && (
        <div className="text-muted-foreground">
          Revision {revision}
          {head && head.revision > revision ? ", older pin" : ""}
        </div>
      )}
      {(environmentName || environmentId || iterations.length > 0 || title) && (
        <details>
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            Details
          </summary>
          {title && <div>{title}</div>}
          {(environmentName || environmentId) && (
            <div>{environmentName || environmentId}</div>
          )}
          {iterations.length > 0 && (
            <div>
              {iterations.map(
                ({ runId, iterationId, caseId, passed, observedAt }, index) => (
                  <div key={iterationId}>
                    <Link
                      className="block py-1 underline"
                      to={scopeNavigationTarget(
                        buildEvaluatePath({
                          type: "run-detail",
                          suiteId: benchmarkId,
                          runId,
                          testCaseId: caseId,
                          iteration: iterationId,
                        }),
                        pathname,
                      )}
                    >
                      Iteration {index + 1}:{" "}
                      {passed === undefined
                        ? "No grade"
                        : passed
                          ? "Met"
                          : "Not met"}{" "}
                      ({date.format(observedAt)})
                    </Link>
                    {passed === undefined && (
                      <p className="text-muted-foreground">
                        No goal grade for this iteration. Open the run to see
                        its checks.
                      </p>
                    )}
                  </div>
                ),
              )}
            </div>
          )}
        </details>
      )}
    </div>
  );
}
