import { useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useMutation, type UsePaginatedQueryResult } from "convex/react";
import { ArrowLeft, ChevronRight, Plus, Users } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { PersonaProfileForm } from "@/components/swarms/swarm-persona-workspace";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { buildProjectPath } from "@/lib/project-route";
import {
  authoringApi,
  type Persona,
  type Goal,
  type ScenarioHead,
} from "./authoring-api";
import { AuthoringForm } from "./authoring-form";
import { GoalCoverage } from "./goal-coverage";

type Props = {
  projectId: string;
  personas: Persona[];
  goals: Goal[];
  clients: { hostId: string; name: string }[];
  scenarios: Pick<
    UsePaginatedQueryResult<ScenarioHead>,
    "status" | "loadMore" | "results"
  >;
  openEditor: (goalId: string, revisionId?: string) => void;
};

function Avatar({ persona, large }: { persona: Persona; large?: boolean }) {
  return (
    <PersonaPixelAvatar
      seed={persona._id}
      shapeIndex={persona.avatarShape}
      paletteIndex={persona.avatarPalette}
      size={large ? "lg" : "sm"}
    />
  );
}

function Profile({ persona }: { persona: Persona }) {
  const update = useMutation(authoringApi.updatePersona);
  return (
    <PersonaProfileForm
      persona={persona}
      onSave={async (patch) => {
        await update({ personaRefId: persona._id, ...patch });
      }}
    />
  );
}

export function PersonaCoverage({
  projectId,
  personas,
  goals,
  clients,
  scenarios,
  openEditor,
}: Props) {
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const isPersonas = useLocation().pathname.endsWith("/personas");
  const id = isPersonas ? search.get("persona") : null;
  const profile = personas.find((persona) => persona._id === id);
  const [form, setForm] = useState<{ persona?: Persona; goal?: Goal }>();
  const base = buildProjectPath(projectId, "/evaluate/preview");
  const directory = base + "/personas";
  const filters = new URLSearchParams();
  if (search.get("by") === "goal") filters.set("by", "goal");
  if (search.get("gaps") === "1") filters.set("gaps", "1");
  const query = search.get("q") ?? "";
  if (query) filters.set("q", query);
  const fromCoverage = !isPersonas || search.get("from") === "coverage";
  function profilePath(persona: Persona) {
    const params = new URLSearchParams(filters);
    params.set("persona", persona._id);
    if (fromCoverage) params.set("from", "coverage");
    return directory + "?" + params;
  }
  const back = fromCoverage
    ? base +
      "?" +
      new URLSearchParams({ tab: "coverage", ...Object.fromEntries(filters) })
    : directory;
  const complete = scenarios.status === "Exhausted";
  const newPersona = (
    <Button size="sm" variant="outline" onClick={() => setForm({})}>
      <Plus /> New persona
    </Button>
  );
  if (id && !profile)
    return (
      <div className="space-y-3">
        <p role="alert">
          Couldn't find this persona. Choose another persona in this project.
        </p>
        <Button asChild variant="outline">
          <Link to={directory}>Back to Personas</Link>
        </Button>
      </div>
    );
  return (
    <div className="space-y-5">
      {profile ? (
        <>
          <Button variant="ghost" size="sm" asChild>
            <Link to={back}>
              <ArrowLeft />{" "}
              {fromCoverage ? "Back to Coverage" : "Back to Personas"}
            </Link>
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar persona={profile} large />
              <div className="min-w-0 wrap-anywhere">
                <h2 className="text-2xl font-bold tracking-tight">
                  {profile.name}
                </h2>
                <p className="text-sm text-muted-foreground">{profile.role}</p>
              </div>
            </div>
            {newPersona}
          </div>
          <Profile key={profile._id} persona={profile} />
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-xl font-semibold tracking-tight">
              {isPersonas ? "Personas" : "Coverage"}
            </h2>
            <p className="text-sm text-muted-foreground">
              {!personas.length && (isPersonas || !goals.length)
                ? "Create a persona before adding their first goal."
                : isPersonas
                  ? "Choose a persona to edit their profile, goals and Journeys."
                  : "Compare what each persona needs with the Journeys in this project."}
            </p>
          </div>
          {isPersonas || !personas.length ? (
            newPersona
          ) : (
            <Button asChild variant="outline" size="sm">
              <Link to={directory}>
                <Users /> Personas
              </Link>
            </Button>
          )}
        </div>
      )}
      {isPersonas && !profile && (
        <div className="divide-y">
          {personas.map((persona) => (
            <div className="flex items-center gap-2 py-3" key={persona._id}>
              <Link
                to={profilePath(persona)}
                className="flex min-w-0 flex-1 items-center gap-3 hover:underline"
              >
                <Avatar persona={persona} />
                <div className="min-w-0 text-sm wrap-anywhere">
                  <p className="font-medium">{persona.name}</p>
                  <p className="text-muted-foreground">{persona.role}</p>
                </div>
                <ChevronRight className="size-4 shrink-0" />
              </Link>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setForm({ persona })}
              >
                <Plus /> New goal
              </Button>
            </div>
          ))}
        </div>
      )}
      {(profile || !isPersonas) &&
        (personas.length > 0 || goals.length > 0) && (
          <>
            <GoalCoverage
              personas={personas}
              goals={goals}
              heads={scenarios.results}
              profile={profile}
              byGoal={!profile && filters.has("by")}
              gaps={!profile && filters.has("gaps")}
              query={query}
              setFilter={(key, value) => {
                const next = new URLSearchParams(search);
                if (value) next.set(key, value);
                else next.delete(key);
                setSearch(next, { replace: key === "q" });
              }}
              actions={{
                complete,
                openEditor,
                edit: (persona, goal) => setForm({ persona, goal }),
                profileLink: (persona) => (
                  <Link
                    className="inline-flex min-w-0 items-center gap-2 hover:underline"
                    to={profilePath(persona)}
                  >
                    <Avatar persona={persona} />
                    <span className="wrap-anywhere">{persona.name}</span>
                  </Link>
                ),
              }}
            />
            {!complete && (
              <Button
                variant="outline"
                disabled={scenarios.status !== "CanLoadMore"}
                onClick={() => scenarios.loadMore(50)}
              >
                {scenarios.status === "CanLoadMore"
                  ? "Load more Journeys"
                  : "Loading Journeys…"}
              </Button>
            )}
            {!profile && personas.length > 0 && (
              <div className="flex justify-end border-t pt-4">{newPersona}</div>
            )}
          </>
        )}
      {form && (
        <AuthoringForm
          {...form}
          projectId={projectId}
          clients={clients.map(({ hostId, name }) => ({ _id: hostId, name }))}
          onCreated={(persona) => navigate(profilePath(persona))}
          onClose={() => setForm(undefined)}
        />
      )}
    </div>
  );
}
