import { useQuery, usePaginatedQuery } from "convex/react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { useEvalsPreviewStatus } from "@/hooks/useEvalsPreview";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { useAppNavigate } from "@/lib/app-navigation";
import { buildProjectPath } from "@/lib/project-route";
import { ScenarioEditor } from "./scenario-editor";
import { authoringApi, type Revision } from "./authoring-api";

import { JourneyLibrary } from "./journey-library";
import { PersonaCoverage } from "./persona-coverage";
import { PreviewBenchmarks } from "./preview-benchmarks";
import { BenchmarkApproval } from "./benchmark-approval";
import { PreviewExperimentsPanel } from "./preview-experiments-panel";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { PreviewNavigation, previewEditorSearch, previewPanelSearch, type PreviewTab } from "./preview-navigation";
import { previewRunPath } from "./preview-result-navigation";

const clientsQuery = makeFunctionReference<
  "query",
  { projectId: string },
  { hostId: string; name: string }[]
>("hosts:listHosts");

function ReadRecovery({ title, backLabel, onBack }: {
  title: string;
  backLabel: string;
  onBack: () => void;
}) {
  return (
    <div className="space-y-4 p-6">
      <h1 role="alert" className="text-xl font-semibold">{title}</h1>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => window.location.reload()}>Retry</Button>
        <Button variant="outline" onClick={onBack}>{backLabel}</Button>
      </div>
    </div>
  );
}

export function EvalsAuthoring({
  projectId,
}: {
  projectId: string | null | undefined;
}) {
  const [params] = useSearchParams();
  const approval = params.get("approval");
  const privateAuthoringEnabled =
    import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING === "true";
  const { enabled, error } = useEvalsPreviewStatus(
    privateAuthoringEnabled ? projectId : null,
  );
  const navigate = useAppNavigate();
  if (privateAuthoringEnabled && error)
    return <ReadRecovery
      title="Couldn't check access to Evals Preview. Retry or go back to Evaluate."
      backLabel="Back to Evaluate"
      onBack={() => navigate("/evaluate")}
    />;
  if (projectId && (!privateAuthoringEnabled || enabled === false))
    return <Navigate replace to={buildProjectPath(projectId, "/evaluate")} />;
  if (privateAuthoringEnabled && enabled === undefined)
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  if (!privateAuthoringEnabled || !enabled || !projectId)
    return (
      <div className="mx-auto max-w-lg space-y-4 py-20 text-center">
        <h1 className="text-xl font-semibold">Evals Preview is unavailable</h1>
        <p className="text-sm text-muted-foreground">
          This private preview is available to project members when Evals
          Preview is enabled.
        </p>
        <Button variant="outline" onClick={() => navigate("/evaluate")}>
          Back to Evaluate
        </Button>
      </div>
    );
  if (approval !== null && params.get("tab") === "benchmarks")
    return <BenchmarkApproval key={JSON.stringify([projectId, approval])} projectId={projectId} requestId={approval} />;
  return <AuthoringWorkspace key={projectId} projectId={projectId} />;
}

function AuthoringWorkspace({ projectId }: { projectId: string }) {
  const climbs = useFeatureFlagEnabled("climbs-enabled");
  const navigate = useAppNavigate();
  const location = useLocation();
  const [search, setSearch] = useSearchParams();
  const personas = useQuery(authoringApi.personas, { projectId });
  const goals = useQuery(authoringApi.goals, { projectId });
  const clients = useQuery(clientsQuery, { projectId });
  const scenarios = usePaginatedQuery(
    authoringApi.scenarios,
    { projectId },
    { initialNumItems: 50 },
  );
  const goalId = search.get("goal");
  const revisionId = search.get("revision");
  const { data: revision, error: revisionError } = useSoftQuery<Revision | null>(
    getFunctionName(authoringApi.revision),
    revisionId ? { projectId, revisionId } : "skip",
  );
  const isPersonas = location.pathname.endsWith("/personas");
  const tab = search.get("tab");
  const activeTab: PreviewTab = isPersonas ? "personas" : tab === "coverage" || tab === "experiments" || tab === "journeys" ? tab : "benchmarks";
  const openEditor = (id: string, saved?: string, caseId?: string) => {
    const params = previewEditorSearch(search, id, saved);
    if (caseId) params.set("case", caseId);
    else params.delete("case");
    navigate(`${isPersonas ? "/evaluate/preview/personas" : "/evaluate/preview"}?${params}`);
  };
  const back = () => setSearch(previewPanelSearch(search));
  const selectBenchmark = (id: string | null) => {
    const params = new URLSearchParams();
    if (id) params.set("benchmark", id);
    navigate(`/evaluate/preview${params.size ? `?${params}` : ""}`);
  };
  const loading =
    personas === undefined ||
    goals === undefined ||
    clients === undefined ||
    scenarios.status === "LoadingFirstPage";
  if (revisionError)
    return <ReadRecovery
      title="Couldn't open this Journey revision. Retry or choose a saved revision from Goals."
      backLabel="Back to Preview"
      onBack={back}
    />;
  if (loading || (revisionId && revision === undefined))
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  const goal = goals.find(
    (item) => item._id === (revision?.journeyId ?? goalId),
  );
  if (goalId || revisionId) {
    if (!goal || (revisionId && !revision))
      return (
        <div className="space-y-4 p-6">
          <h1 className="text-xl font-semibold">Journey unavailable</h1>
          <p className="text-sm text-muted-foreground">
            Choose an active goal or reopen a saved journey in this project.
          </p>
          <Button
            variant="outline"
            onClick={back}
          >
            Back to Preview
          </Button>
        </div>
      );
    const persona = personas.find((item) => item._id === goal.personaRefId);
    return (
      <ScenarioEditor
        key={`${goal._id}:${revisionId ?? "new"}`}
        projectId={projectId}
        goal={goal}
        revision={revision ?? undefined}
        persona={persona}
        onBack={back}
        benchmarkId={search.get("benchmark") ?? undefined}
        caseId={search.get("case") ?? undefined}
        onResult={(suiteId, runId) => navigate(previewRunPath(suiteId, runId))}
        onCaseSelected={(suiteId, caseId) => {
          const params = new URLSearchParams(search);
          params.set("benchmark", suiteId);
          if (caseId) params.set("case", caseId);
          else params.delete("case");
          setSearch(params, { replace: true });
        }}
        onSaved={(id) =>
          setSearch(previewEditorSearch(search, goal._id, id), { replace: true })
        }
      />
    );
  }
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-6 py-6">
      <header className="space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate("/evaluate")}>
          <ArrowLeft />
          Evaluate
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight">
                Evals Preview
              </h1>
              <Badge variant="secondary">Private</Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Start with a person. Give them a goal. Write the conversation.
            </p>
          </div>
        </div>
        <PreviewNavigation
          projectId={projectId}
          activeTab={activeTab}
          personaCount={personas.length}
          benchmarkId={search.get("benchmark")}
          showExperiments={climbs === true}
        />
      </header>
      {activeTab === "benchmarks" ? (
        <PreviewBenchmarks projectId={projectId} benchmarkId={search.get("benchmark")} onSelect={selectBenchmark} openEditor={openEditor} />
      ) : activeTab === "experiments" && climbs !== false ? (
        <PreviewExperimentsPanel projectId={projectId} climbId={search.get("climb") || undefined} />
      ) : activeTab === "experiments" ? (
        <section className="space-y-3"><h2 className="font-semibold">Climbs are unavailable</h2><p className="text-sm text-muted-foreground">Return to Benchmarks to review Journeys and runs.</p><Button variant="outline" onClick={() => selectBenchmark(null)}>Back to Benchmarks</Button></section>
      ) : activeTab === "journeys" ? (
        <JourneyLibrary projectId={projectId} personas={personas} goals={goals} clients={clients} scenarios={scenarios} openEditor={openEditor} />
      ) : (
        <PersonaCoverage projectId={projectId} personas={personas} goals={goals} clients={clients} scenarios={scenarios} openEditor={openEditor} />
      )}
    </div>
  );
}
