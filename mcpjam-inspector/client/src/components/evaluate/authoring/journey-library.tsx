import { useState } from "react";
import type { UsePaginatedQueryResult } from "convex/react";
import { ChevronRight, FileText, Plus, Users } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { AuthoringForm } from "./authoring-form";
import type { Goal, Persona, ScenarioHead } from "./authoring-api";
import { useAppNavigate } from "@/lib/app-navigation";

export function JourneyLibrary({
  projectId,
  personas,
  goals,
  clients,
  scenarios,
  openEditor,
  isPersonas = false,
}: {
  projectId: string;
  personas: Persona[];
  goals: Goal[];
  clients: { hostId: string; name: string }[];
  scenarios: UsePaginatedQueryResult<ScenarioHead>;
  openEditor: (goalId: string, revisionId?: string) => void;
  isPersonas?: boolean;
}) {
  const [form, setForm] = useState<Persona | "persona" | null>(null);
  const navigate = useAppNavigate();
  return (
    <div className="space-y-5">
      {personas.length > 0 && (
        <Button variant="outline" onClick={() => setForm("persona")}>
          <Plus />
          New persona
        </Button>
      )}
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">
          {isPersonas ? "Personas" : "Journeys by goal and persona"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isPersonas
            ? "The people behind your Journeys. Their background gives each goal a perspective."
            : "Author and reopen saved Journeys without starting a run."}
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
                    onClick={() => navigate("/evaluate/preview?tab=coverage")}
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
                                ? `${saved.length} saved ${saved.length === 1 ? "Journey" : "Journeys"}`
                                : "No saved Journeys"}
                            </p>
                          </div>
                          <Button
                            className="shrink-0"
                            variant="outline"
                            size="sm"
                            disabled={
                              !saved.length && scenarios.status !== "Exhausted"
                            }
                            onClick={() => openEditor(item._id)}
                          >
                            New Journey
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
            : "Load more saved Journeys"}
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
