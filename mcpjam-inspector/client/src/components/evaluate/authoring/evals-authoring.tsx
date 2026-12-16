import { useState } from "react";
import { useQuery, usePaginatedQuery } from "convex/react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { ArrowLeft, ChevronRight, FileText, Plus, Users } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { useEvalsPreviewStatus } from "@/hooks/useEvalsPreview";
import { useSoftQuery } from "@/hooks/use-soft-query";
import { useAppNavigate } from "@/lib/app-navigation";
import { buildProjectPath } from "@/lib/project-route";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { AuthoringForm } from "./authoring-form";
import { ScenarioEditor } from "./scenario-editor";
import { authoringApi, type Persona, type Revision } from "./authoring-api";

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
  return <AuthoringWorkspace key={projectId} projectId={projectId} />;
}

function AuthoringWorkspace({ projectId }: { projectId: string }) {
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
  const [form, setForm] = useState<Persona | "persona" | null>(null);
  const isPersonas = location.pathname.endsWith("/personas");
  const openEditor = (id: string, saved?: string) =>
    navigate(
      `/evaluate/preview?goal=${encodeURIComponent(id)}${saved ? `&revision=${encodeURIComponent(saved)}` : ""}`,
    );
  const loading =
    personas === undefined ||
    goals === undefined ||
    clients === undefined ||
    scenarios.status === "LoadingFirstPage";
  if (revisionError)
    return <ReadRecovery
      title="Couldn't open this Journey revision. Retry or choose a saved revision from Goals."
      backLabel="Back to goals"
      onBack={() => navigate("/evaluate/preview")}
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
            onClick={() => navigate("/evaluate/preview")}
          >
            Back to goals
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
        onBack={() => navigate("/evaluate/preview")}
        onSaved={(id) =>
          setSearch({ goal: goal._id, revision: id }, { replace: true })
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
          {isPersonas && personas.length > 0 && (
            <Button onClick={() => setForm("persona")}>
              <Plus />
              New persona
            </Button>
          )}
        </div>
        <nav aria-label="Evals Preview" className="flex gap-2 border-b pb-3">
          <Button
            variant={!isPersonas ? "secondary" : "ghost"}
            size="sm"
            onClick={() => navigate("/evaluate/preview")}
            aria-current={!isPersonas ? "page" : undefined}
          >
            <FileText />
            Goals
          </Button>
          <Button
            variant={isPersonas ? "secondary" : "ghost"}
            size="sm"
            onClick={() => navigate("/evaluate/preview/personas")}
            aria-current={isPersonas ? "page" : undefined}
          >
            <Users />
            Personas<Badge variant="outline">{personas.length}</Badge>
          </Button>
        </nav>
      </header>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">
          {isPersonas ? "Personas" : "Goals by persona"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isPersonas
            ? "The people behind your journeys. Their background gives each goal a perspective."
            : "Author and reopen saved journeys without starting a run."}
        </p>
      </div>
      {!personas.length && (
        <div className="space-y-3 rounded-lg border border-dashed py-16 text-center">
          <Users className="mx-auto size-8 text-muted-foreground" />
          <h3 className="font-medium">Who is using your app?</h3>
          <p className="text-sm text-muted-foreground">
            Create a persona before adding their first goal.
          </p>
          <Button onClick={() => setForm("persona")}>
            <Plus />
            New persona
          </Button>
        </div>
      )}
      <div className={isPersonas ? "grid gap-4 md:grid-cols-2" : "space-y-5"}>
        {personas.map((persona) => {
          const grouped = goals.filter(
            (item) => item.personaRefId === persona._id,
          );
          return (
            <section
              key={persona._id}
              className="overflow-hidden rounded-lg border bg-card text-card-foreground"
            >
              <div className="flex items-center justify-between gap-4 p-5">
                <div className="flex min-w-0 items-center gap-3">
                  <PersonaPixelAvatar seed={persona.personaId} size="sm" />
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold">{persona.name}</h3>
                    <p className="truncate text-xs text-muted-foreground">
                      {persona.role}
                    </p>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setForm(persona)}
                >
                  <Plus />
                  New goal
                </Button>
              </div>
              {isPersonas ? (
                <div className="space-y-3 px-5 pb-5">
                  <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                    {persona.notes}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate("/evaluate/preview")}
                  >
                    {grouped.length} {grouped.length === 1 ? "goal" : "goals"}
                    <ChevronRight />
                  </Button>
                </div>
              ) : (
                <div className="border-t">
                  {!grouped.length && (
                    <p className="px-5 py-6 text-sm text-muted-foreground">
                      No goals yet. Add what {persona.name} wants to accomplish.
                    </p>
                  )}
                  {grouped.map((item) => {
                    const saved = scenarios.results.filter(
                      (entry) => entry.journeyId === item._id,
                    );
                    return (
                      <div
                        key={item._id}
                        className="space-y-3 border-b px-5 py-4 last:border-b-0"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <p className="text-sm font-medium whitespace-pre-wrap">
                              {item.goal}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {saved.length
                                ? `${saved.length} saved ${saved.length === 1 ? "journey" : "journeys"}`
                                : "No saved journeys"}
                            </p>
                          </div>
                          <Button
                            className="shrink-0"
                            variant="outline"
                            size="sm"
                            disabled={!saved.length && scenarios.status !== "Exhausted"}
                            onClick={() => openEditor(item._id)}
                          >
                            New journey
                          </Button>
                        </div>
                        {saved.map((entry) => (
                          <Button
                            key={entry.scenarioId}
                            variant="outline"
                            className="h-auto w-full justify-between px-3 py-2 text-left font-normal"
                            onClick={() =>
                              openEditor(item._id, entry.revisionId)
                            }
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <FileText className="size-4 shrink-0 text-muted-foreground" />
                              <span className="truncate">{entry.title}</span>
                            </span>
                            <span className="flex items-center gap-2 text-xs text-muted-foreground">
                              Revision {entry.revision}
                              <ChevronRight className="size-4" />
                            </span>
                          </Button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
      {scenarios.status !== "Exhausted" && (
        <Button
          variant="outline"
          disabled={scenarios.status === "LoadingMore"}
          onClick={() => scenarios.loadMore(50)}
        >
          {scenarios.status === "LoadingMore"
            ? "Loading…"
            : "Load more saved journeys"}
        </Button>
      )}
      {form && (
        <AuthoringForm
          projectId={projectId}
          persona={form === "persona" ? undefined : form}
          clients={clients.map((client) => ({
            _id: client.hostId,
            name: client.name,
          }))}
          onClose={() => setForm(null)}
        />
      )}
    </div>
  );
}
