import { useMemo } from "react";
import { useQueries, useQuery } from "convex/react";
import { Link, useSearchParams } from "react-router";
import {
  ArrowLeft,
  ChevronRight,
  FlaskConical,
  History,
  Route,
} from "lucide-react";
import { PreviewExperimentsPanel } from "./preview-experiments-panel";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { buildEvaluatePath, useAppNavigate } from "@/lib/app-navigation";
import { buildProjectPath } from "@/lib/project-route";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { benchmarkApi } from "./benchmark-api";
import { authoringApi, type Revision } from "./authoring-api";
import { BenchmarkRuns } from "./benchmark-runs";
import { BenchmarkTestAccounts } from "./persona-test-accounts";
import { CreateBenchmarkDialog } from "./create-benchmark-dialog";
import { JourneyPinDialog } from "./journey-pin-dialog";
import { previewRunPath } from "./preview-result-navigation";
import type { BenchmarkCase } from "./journey-pin-api";
import type { EvalSuite } from "@/components/evals/types";

export function PreviewBenchmarks({
  projectId,
  benchmarkId,
  showExperiments = false,
  onSelect,
  openEditor,
}: {
  projectId: string;
  benchmarkId: string | null;
  showExperiments?: boolean;
  onSelect: (suiteId: string | null) => void;
  openEditor: (goalId: string, revisionId?: string, caseId?: string) => void;
}) {
  const overview = useQuery(benchmarkApi.overview, { projectId });
  const suites = overview?.filter(({ suite }) => suite.projectId === projectId);
  if (!suites) return <Skeleton className="h-48 w-full" />;
  const selected = suites.find(({ suite }) => suite._id === benchmarkId);
  if (benchmarkId)
    return selected ? (
      <BenchmarkDetail
        key={selected.suite._id}
        projectId={projectId}
        suite={selected.suite}
        showExperiments={showExperiments}
        onBack={() => onSelect(null)}
        openEditor={openEditor}
      />
    ) : (
      <div className="space-y-3">
        <h2 className="font-semibold">Benchmark unavailable</h2>
        <p className="text-sm text-muted-foreground">
          Choose a Benchmark in this project.
        </p>
        <Button variant="outline" onClick={() => onSelect(null)}>
          Back to Benchmarks
        </Button>
      </div>
    );
  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Benchmarks</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <Link
              to={buildProjectPath(projectId, "/evaluate/preview?tab=journeys")}
            >
              Journeys
            </Link>
          </Button>
          <CreateBenchmarkDialog projectId={projectId} onCreated={onSelect} />
        </div>
      </div>
      {!suites.length ? (
        <div className="space-y-3 rounded-lg border border-dashed p-10 text-center">
          <h3 className="font-medium">Create your first Benchmark</h3>
          <p className="text-sm text-muted-foreground">
            Collect Journeys here, pin their revisions and keep their runs
            together.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Benchmark</TableHead>
                <TableHead>Environments</TableHead>
                <TableHead>Latest run</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {suites.map(({ suite, latestRun }) => (
                <TableRow
                  key={suite._id}
                  className="relative focus-within:bg-muted"
                >
                  <TableCell>
                    <Link
                      className="font-medium underline-offset-4 after:absolute after:inset-0 hover:underline"
                      to={buildProjectPath(
                        projectId,
                        `/evaluate/preview?benchmark=${encodeURIComponent(suite._id)}`,
                      )}
                    >
                      {suite.name}
                    </Link>
                  </TableCell>
                  <TableCell>
                    {suite.environmentIds?.length ??
                      suite.hostAttachments?.length ??
                      0}
                  </TableCell>
                  <TableCell>
                    {latestRun ? (
                      <Link
                        className="relative underline-offset-4 hover:underline"
                        to={buildProjectPath(
                          projectId,
                          previewRunPath(suite._id, latestRun._id),
                        )}
                      >
                        {latestRun.runNumber
                          ? `Run #${latestRun.runNumber}`
                          : "Open run"}{" "}
                        · {latestRun.status}
                      </Link>
                    ) : (
                      "No runs yet"
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Button variant="link" asChild>
        <Link
          to={buildProjectPath(projectId, "/evaluate/preview?tab=coverage")}
        >
          View goal coverage
          <ChevronRight />
        </Link>
      </Button>
    </section>
  );
}

function BenchmarkDetail({
  projectId,
  suite,
  showExperiments,
  onBack,
  openEditor,
}: {
  projectId: string;
  suite: EvalSuite;
  showExperiments: boolean;
  onBack: () => void;
  openEditor: (goalId: string, revisionId?: string, caseId?: string) => void;
}) {
  const navigate = useAppNavigate();
  const [params] = useSearchParams();
  const tab = params.get("tab");
  const active = tab === "runs" || tab === "experiments" ? tab : "journeys";
  const tabs = [
    { id: "journeys", label: "Journeys", Icon: Route },
    { id: "runs", label: "Runs", Icon: History },
    { id: "experiments", label: "Experiments", Icon: FlaskConical },
  ];
  const cases = useQuery(
    benchmarkApi.cases,
    active === "journeys" ? { suiteId: suite._id } : "skip",
  );
  const queries = useMemo(
    () =>
      Object.fromEntries(
        (cases ?? []).flatMap((row) =>
          row.evalScenarioRevisionId
            ? [
                [
                  row.evalScenarioRevisionId,
                  {
                    query: authoringApi.revision,
                    args: { projectId, revisionId: row.evalScenarioRevisionId },
                  },
                ],
              ]
            : [],
        ),
      ),
    [cases, projectId],
  );
  const revisions = useQueries(queries) as Record<
    string,
    Revision | Error | undefined | null
  >;
  const groups = new Map<
    string,
    { revision: Revision; rows: { row: BenchmarkCase; revision: Revision }[] }
  >();
  const unresolved: BenchmarkCase[] = [];
  for (const row of cases ?? []) {
    if (!row.evalScenarioRevisionId) continue;
    const revision = revisions[row.evalScenarioRevisionId];
    if (!revision || revision instanceof Error) {
      unresolved.push(row);
      continue;
    }
    const key = JSON.stringify([
      revision.persona.personaRefId,
      revision.journeyId,
      revision.persona.name,
      revision.persona.role,
      revision.goal.goal,
    ]);
    const group = groups.get(key) ?? { revision, rows: [] };
    group.rows.push({ row, revision });
    groups.set(key, group);
  }
  const ordinaryPath = buildEvaluatePath({
    type: "suite-overview",
    suiteId: suite._id,
  });
  return (
    <section className="space-y-6">
      <Button variant="ghost" size="sm" onClick={onBack}>
        <ArrowLeft />
        Benchmarks
      </Button>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <h2 className="text-xl font-semibold break-words">{suite.name}</h2>
          {suite.description && (
            <p className="text-sm text-muted-foreground">{suite.description}</p>
          )}
        </div>
        <Button variant="outline" onClick={() => navigate(ordinaryPath)}>
          Configure Benchmark
        </Button>
      </header>
      <BenchmarkTestAccounts
        projectId={projectId}
        suite={suite}
        personas={Array.from(groups.values(), ({ revision }) => revision.persona)}
      />
      <nav
        aria-label="Benchmark"
        className="flex flex-wrap gap-1 border-b pb-2"
      >
        {tabs.map(({ id, label, Icon }) => {
          if (id === "experiments" && !showExperiments) return null;
          const query = new URLSearchParams({ benchmark: suite._id });
          if (id !== "journeys") query.set("tab", id);
          return (
            <Button
              key={id}
              asChild
              size="sm"
              variant={active === id ? "secondary" : "ghost"}
            >
              <Link
                aria-current={active === id ? "page" : undefined}
                to={buildProjectPath(projectId, `/evaluate/preview?${query}`)}
              >
                <Icon />
                {label}
              </Link>
            </Button>
          );
        })}
      </nav>
      {active === "runs" ? (
        <BenchmarkRuns
          suiteId={suite._id}
          onOpen={(runId) => navigate(previewRunPath(suite._id, runId, "runs"))}
        />
      ) : active === "experiments" ? (
        <PreviewExperimentsPanel
          projectId={projectId}
          suiteId={suite._id}
          climbId={params.get("climb") || undefined}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold">Journeys</h3>
            <Button variant="outline" asChild>
              <Link
                to={buildProjectPath(
                  projectId,
                  `/evaluate/preview?tab=journeys&benchmark=${encodeURIComponent(suite._id)}`,
                )}
              >
                Add a Journey
              </Link>
            </Button>
          </div>
          {!cases ? (
            <Skeleton className="h-32 w-full" />
          ) : (
            <>
              {![...groups.values()].length && !unresolved.length && (
                <p className="text-sm text-muted-foreground">
                  No pinned Journeys yet. Add a saved Journey or create one from
                  a goal.
                </p>
              )}
              {[...groups.entries()].map(([key, { revision, rows }]) => (
                <section
                  key={key}
                  className="overflow-hidden rounded-lg border bg-card text-card-foreground"
                >
                  <header className="space-y-1 border-b px-4 py-3">
                    <p className="text-xs text-muted-foreground">
                      {revision.persona.name} · {revision.persona.role}
                    </p>
                    <h4 className="text-sm font-medium whitespace-pre-wrap">
                      {revision.goal.goal}
                    </h4>
                  </header>
                  <div className="divide-y">
                    {rows.map(({ row, revision }) => (
                      <div
                        key={row._id}
                        className="flex flex-wrap items-center justify-between gap-3 p-4"
                      >
                        <div className="min-w-0 space-y-1">
                          <Button
                            variant="link"
                            className="h-auto max-w-full justify-start whitespace-normal p-0 text-left"
                            onClick={() =>
                              openEditor(
                                revision.journeyId,
                                revision._id,
                                row._id,
                              )
                            }
                          >
                            {row.title}
                          </Button>
                          <p className="text-xs text-muted-foreground">
                            Pinned revision {revision.revision}
                          </p>
                        </div>
                        <JourneyPinDialog
                          projectId={projectId}
                          revision={revision}
                          disabled={isCiOwnedSuite(suite)}
                          intent="run"
                          benchmarkRun
                          initialSuiteId={suite._id}
                          initialCaseId={row._id}
                          onResult={(suiteId, runId) =>
                            navigate(previewRunPath(suiteId, runId))
                          }
                        />
                      </div>
                    ))}
                  </div>
                </section>
              ))}
              {unresolved.map((row) => (
                <div key={row._id} className="space-y-2 rounded-lg border p-4">
                  <p className="text-sm font-medium">{row.title}</p>
                  <p className="text-sm text-muted-foreground">
                    {revisions[row.evalScenarioRevisionId!] instanceof Error ||
                    revisions[row.evalScenarioRevisionId!] === null
                      ? "Couldn't open the pinned revision. Reload to try again, or open Evaluate."
                      : "Loading pinned revision…"}
                  </p>
                  <Button
                    variant="outline"
                    onClick={() =>
                      navigate(
                        buildEvaluatePath({
                          type: "test-detail",
                          suiteId: suite._id,
                          testId: row._id,
                        }),
                      )
                    }
                  >
                    Open in Evaluate
                  </Button>
                </div>
              ))}
              {cases.some((row) => !row.evalScenarioRevisionId) && (
                <div className="space-y-2 rounded-lg border p-4">
                  <h3 className="text-sm font-semibold">Standalone tests</h3>
                  {cases
                    .filter((row) => !row.evalScenarioRevisionId)
                    .map((row) => (
                      <Button
                        key={row._id}
                        variant="link"
                        className="block h-auto whitespace-normal px-0 text-left"
                        onClick={() =>
                          navigate(
                            buildEvaluatePath({
                              type: "test-detail",
                              suiteId: suite._id,
                              testId: row._id,
                            }),
                          )
                        }
                      >
                        {row.title}
                      </Button>
                    ))}
                  <p className="text-xs text-muted-foreground">
                    These tests keep their existing settings and run from
                    Evaluate.
                  </p>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
