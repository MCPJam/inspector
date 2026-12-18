import { useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useMutation } from "convex/react";
import { ArrowLeft, ChevronRight, Plus } from "lucide-react";
import { PersonaPickerPopover } from "@/components/swarms/persona-picker-popover";
import { Button } from "@mcpjam/design-system/button";
import { PersonaProfileForm } from "@/components/swarms/swarm-persona-workspace";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { buildProjectPath } from "@/lib/project-route";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { authoringApi, type Persona, type Goal } from "./authoring-api";
import { AuthoringForm, personaLimitErrors } from "./authoring-form";
import { GoalCoverage, type CoverageData } from "./goal-coverage";
import { PersonaTestAccounts } from "./persona-test-accounts";

type Props = CoverageData & {
  projectId: string;
  headerActions?: React.ReactNode;
  picker?: React.ReactNode;
  benchmarkIds?: string[];
  clients: { hostId: string; name: string }[];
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

function DraftGuard({ discard, saving }: { discard: () => void; saving: boolean }) {
  useUnsavedChangesGuard(
    true,
    discard,
    "Leave without saving your persona changes?",
    saving,
    undefined,
    "Wait for your persona changes to finish saving.",
  );
  return null;
}

function Profile({ persona }: { persona: Persona }) {
  const update = useMutation(authoringApi.updatePersona);
  return (
    <PersonaProfileForm
      persona={persona}
      validate={personaLimitErrors}
      draftGuard={(discard, saving) => (
        <DraftGuard discard={discard} saving={saving} />
      )}
      onSave={async (patch) => {
        await update({ personaRefId: persona._id, ...patch });
      }}
    />
  );
}

export function PersonaCoverage(props: Props) {
  const { projectId, personas, goals, clients, scenarios, openEditor } = props;
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const isPersonas = useLocation().pathname.endsWith("/personas");
  const id = isPersonas ? search.get("persona") : null;
  const profile = personas.find((persona) => persona._id === id);
  const [form, setForm] = useState<{ persona?: Persona; goal?: Goal }>();
  const [picking, setPicking] = useState(false);
  const base = buildProjectPath(projectId, "/evaluate/preview");
  const directory = base + "/personas";
  const benchmark = search.get("benchmark");
  const context = new URLSearchParams(benchmark ? { benchmark } : {});
  const directoryLink = context.size ? directory + "?" + context : directory;
  const filters = new URLSearchParams(context);
  if (search.get("by") === "goal") filters.set("by", "goal");
  if (search.get("by") === "persona") filters.set("by", "persona");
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
    : directoryLink;
  const newGoal = (persona: Persona, variant: "outline" | "ghost" = "outline") => (
    <Button size="sm" variant={variant} onClick={() => setForm({ persona })}>
      <Plus /> New goal
    </Button>
  );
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
          <Link to={directoryLink}>Back to Personas</Link>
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
          <PersonaTestAccounts projectId={projectId} personaId={profile._id} />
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
          <div className="flex flex-wrap items-center gap-2">
            {isPersonas || !personas.length ? (
              newPersona
            ) : props.headerActions ? (
              props.headerActions
            ) : (
              <PersonaPickerPopover
                personas={personas}
                open={picking}
                onOpenChange={setPicking}
                triggerLabel="New goal"
                triggerSize="sm"
                groupLabel="Choose a persona for this goal"
                mode={{
                  kind: "add",
                  onCreate: () => setForm({}),
                  onAdd: (id) => {
                    const persona = personas.find((p) => p._id === id);
                    if (persona) setForm({ persona });
                  },
                }}
              />
            )}
          </div>
        </div>
      )}
      {!isPersonas && !personas.length && !goals.length && props.picker}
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
              {newGoal(persona)}
            </div>
          ))}
        </div>
      )}
      {(profile || !isPersonas) &&
        (personas.length > 0 || goals.length > 0) && (
          <GoalCoverage
            key={profile ? "profile" : "coverage"}
            personas={personas}
            goals={goals}
            scenarios={scenarios}
            profile={profile}
            projectId={projectId}
            benchmarkIds={props.benchmarkIds ?? []}
            picker={props.picker}
            byGoal={!profile && filters.get("by") !== "persona"}
            gaps={!profile && filters.has("gaps")}
            query={query}
            setFilter={(key, value) => {
              const next = new URLSearchParams(search);
              if (value) next.set(key, value);
              else next.delete(key);
              setSearch(next, { replace: key === "q", flushSync: key === "q" });
            }}
            actions={{
              openEditor,
              newGoal: !profile && props.headerActions ? () => null : newGoal,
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
