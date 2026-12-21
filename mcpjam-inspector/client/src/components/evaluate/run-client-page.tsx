/**
 * The client page eval runs used (HARN-266, acceptance criterion 7): a fact
 * in the run page's header, and a note beside each comparison whose two sides
 * used different pages.
 *
 * Each reads `clientPages`, the pages of runs whose records the suite view
 * already holds, so none adds a query. A run missing from it hides the label
 * rather than letting the others stand for the whole launch.
 */
import type { ReactNode } from "react";
import { makeFunctionReference } from "convex/server";
import { AppWindow } from "lucide-react";
import { Alert } from "@mcpjam/design-system/alert";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  CLIENT_PAGE_HINT,
  clientPageComparisonNote,
  clientPageLabels,
  type RecordedRun,
  type RunClientPage,
} from "@/lib/client-page-labels";
import type { RunRecordQuery } from "@/hooks/use-run-client-pages";
import { runHostLabel } from "../evals/helpers";
import type { EvalSuiteRunListItem } from "../evals/types";
import { RunFact } from "./run-fact";

/** Each run's client page, by run id. */
export type ClientPages = ReadonlyMap<string, RunClientPage>;

/** Run detail's read, for a comparison whose records no one holds yet. */
export const evalRunRecordQuery: RunRecordQuery = makeFunctionReference<
  "query",
  { runId: string },
  RecordedRun | null
>("testSuites:getTestSuiteRun");

function pagesOf(
  runs: readonly { _id: string }[],
  clientPages: ClientPages | undefined,
): RunClientPage[] | null {
  const pages = runs.map((run) => clientPages?.get(run._id));
  return pages.every((page) => page !== undefined) ? pages : null;
}

/** The header fact: the page this launch's runs used, and which runs when they differ. */
export function RunClientPageFacts({
  targets,
  clientPages,
  hostNamesById,
}: {
  targets: readonly EvalSuiteRunListItem[];
  clientPages?: ClientPages;
  hostNamesById: Map<string, string | null>;
}) {
  const pages = pagesOf(targets, clientPages);
  if (!pages) return null;
  const labels = clientPageLabels(
    targets.map((run, index) => ({ run, page: pages[index] })),
    (target) => target.page,
    (covered) => {
      const clients = covered.map(({ run }) => runHostLabel(run, hostNamesById));
      return clients.every((client) => client !== null)
        ? [...new Set(clients)].join(", ")
        : `${covered.length} of ${targets.length} runs`;
    },
  );
  return labels.map((label) => (
    <Tooltip key={label}>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="min-w-0"
          data-testid="evaluate-run-client-page"
        >
          <RunFact icon={AppWindow}>{label}</RunFact>
        </span>
      </TooltipTrigger>
      <TooltipContent>{CLIENT_PAGE_HINT}</TooltipContent>
    </Tooltip>
  ));
}

/** Beside a run page's changes since an earlier run: says so when the two used different pages. */
export function RunClientPageSinceNote({
  runs,
  previousRuns,
  clientPages,
}: {
  runs: readonly { _id: string }[];
  /** The earlier launch the page's deltas compare against. */
  previousRuns: readonly { _id: string; runNumber: number }[];
  clientPages?: ClientPages;
}) {
  const now = pagesOf(runs, clientPages);
  const before = pagesOf(previousRuns, clientPages);
  const note =
    now &&
    before &&
    previousRuns[0] &&
    clientPageComparisonNote(
      { name: `Run #${previousRuns[0].runNumber}`, pages: before },
      { name: "this run", pages: now },
    );
  return note ? (
    <div className="px-5 pb-3">
      <ClientPageNote>{note}</ClientPageNote>
    </div>
  ) : null;
}

/** Beside a comparison of two runs: says so when they used different pages. */
export function ComparedRunsClientPageNote({
  baseRunId,
  compareRunId,
  clientPages,
}: {
  baseRunId: string;
  compareRunId: string;
  clientPages?: ClientPages;
}) {
  const base = clientPages?.get(baseRunId);
  const compare = clientPages?.get(compareRunId);
  const note =
    base !== undefined &&
    compare !== undefined &&
    clientPageComparisonNote(
      { name: "the base run", pages: [base] },
      { name: "the compared run", pages: [compare] },
    );
  return note ? <ClientPageNote>{note}</ClientPageNote> : null;
}

/** A note, not an alert: nothing failed, and it reads in place beside the numbers. */
function ClientPageNote({ children }: { children: ReactNode }) {
  return (
    <Alert
      layout="detailed"
      tone="info"
      role="note"
      className="text-sm text-foreground"
      data-testid="client-page-comparison-note"
    >
      <AppWindow data-slot="alert-icon" aria-hidden="true" />
      <p className="col-start-2 min-w-0">{children}</p>
    </Alert>
  );
}
