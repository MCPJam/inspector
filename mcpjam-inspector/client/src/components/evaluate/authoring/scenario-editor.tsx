import { useRef, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import isEqual from "fast-deep-equal";
import { useConvexAccessToken } from "@/hooks/use-convex-access-token";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { convexErrMessage } from "@/lib/convex-error";
import { ArrowLeft, Check, Save } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import { StepListEditor } from "@/components/evals/step-list-editor";
import { CheckDraftBoundary } from "@/components/evals/checks-section";
import { newStepId } from "@/shared/steps";
import { JourneyPinDialog } from "./journey-pin-dialog";
import {
  authoringApi,
  journeySources,
  readJourneySources,
  type Goal,
  type Persona,
  type Revision,
  type ScenarioContent,
} from "./authoring-api";

export function ScenarioEditor({
  projectId,
  goal,
  revision: savedRevision,
  persona,
  onBack,
  onDiscard,
  onSaved,
  benchmarkId,
  caseId,
  onResult,
  onCaseSelected,
}: {
  projectId: string;
  goal: Goal;
  revision?: Revision;
  persona: Persona | undefined;
  onBack: () => void;
  onDiscard?: () => void;
  onSaved: (revisionId: string) => void;
  benchmarkId?: string;
  caseId?: string;
  onResult?: (suiteId: string, runId: string) => void;
  onCaseSelected?: (suiteId: string, caseId?: string) => void;
}) {
  const save = useMutation(authoringApi.save);
  const { url } = useConvex();
  const getToken = useConvexAccessToken();
  const [initialContent] = useState<ScenarioContent>(
    () =>
      savedRevision?.content ?? {
        caseDefinition: {
          title: goal.name || "Untitled journey",
          steps: [{ id: newStepId("prompt"), kind: "prompt", prompt: "" }],
        },
        userPlan: "",
        continueSimulation: false,
      },
  );
  const [content, setContent] = useState(initialContent);
  const dirty = !isEqual(content, initialContent);
  const [invalidDraft, setInvalidDraft] = useState(false);
  const [sources, setSources] = useState(() => journeySources(goal, persona));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Preserve the exact request across uncertain failures. Editing creates a new save.
  const retry = useRef<{ serialized: string; key: string } | undefined>(
    undefined,
  );
  const update = (patch: Partial<ScenarioContent>) => {
    setContent((value) => ({ ...value, ...patch }));
    setError("");
  };
  const runnableRevision =
    savedRevision?.goalCompletion &&
    !savedRevision.content.continueSimulation &&
    savedRevision.content.caseDefinition.steps.length > 0 &&
    !savedRevision.content.caseDefinition.rubric?.length
      ? savedRevision
      : undefined;
  const definition = content.caseDefinition;
  const valid =
    definition.title.trim() &&
    definition.steps.length > 0 &&
    definition.steps.every(
      (step) => step.kind !== "prompt" || step.prompt.trim(),
    );
  const canSave = !saving && valid && !invalidDraft && sources && (!savedRevision || dirty);
  const editor = useRef<HTMLDivElement>(null);
  const savedId = useRef<string | null>(null);
  useUnsavedChangesGuard(
    dirty || invalidDraft || saving,
    onDiscard,
    "Leave this journey without saving your changes?",
    saving,
    (current, next, action) =>
      action === "REPLACE" && current.pathname === next.pathname &&
      savedId.current !== null &&
      new URLSearchParams(next.search).get("revision") === savedId.current,
    "Wait for this journey to finish saving before leaving.",
  );
  return (
    <div ref={editor} className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={onBack} disabled={saving}>
          <ArrowLeft />
          Back to Preview
        </Button>
        <div className="flex items-center gap-3">
          {savedRevision && (
            <Badge variant="secondary">
              <Check className="size-3" />
              Revision {savedRevision.revision}
            </Badge>
          )}
          <Button
            disabled={!canSave}
            onClick={async () => {
              if (!canSave) return;
              setSaving(true);
              setError("");
              const request = {
                projectId,
                journeyId: goal._id,
                scenarioId: savedRevision?.scenarioId,
                expectedHeadRevision: savedRevision?.revision ?? 0,
                content,
                ...(savedRevision?.goalCompletion && {
                  goalCompletion: savedRevision.goalCompletion,
                }),
              };
              const serialized = JSON.stringify(request);
              if (retry.current?.serialized !== serialized)
                retry.current = { serialized, key: crypto.randomUUID() };
              try {
                const current = await readJourneySources(
                  url, await getToken(), projectId, goal._id,
                );
                if (!current) {
                  setError("Couldn't find the active goal or persona. Check that both are still active and try again.");
                  return;
                }
                if (!isEqual(current, sources)) {
                  setSources(current);
                  setError("The goal or persona changed. Review the updated sources, then save again.");
                  return;
                }
                const result = await save({
                  ...request,
                  idempotencyKey: retry.current.key,
                });
                retry.current = undefined;
                if (!editor.current) return;
                savedId.current = result.revisionId;
                onSaved(result.revisionId);
              } catch (cause) {
                const message = convexErrMessage(
                  cause,
                  "Couldn't save this journey. Try again.",
                )
                  .replaceAll("Scenario", "Journey")
                  .replaceAll("scenario", "journey");
                setError(
                  message.startsWith("Journey changed.")
                    ? "Journey changed. Copy your draft, then use Back to Preview to reopen the latest revision."
                    : message,
                );
              } finally {
                savedId.current = null;
                setSaving(false);
              }
            }}
          >
            <Save />
            {saving ? "Saving…" : "Save journey"}
          </Button>
        </div>
      </div>
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span>{savedRevision?.persona.name ?? sources?.persona.name}</span>
          <span>/</span>
          <span>Journey</span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Edit journey</h1>
        <p className="text-sm text-muted-foreground">
          Write the conversation you want to test. Saving creates a revision,
          not a run.
        </p>
      </header>
      <div className="rounded-lg border bg-muted/30 p-4">
        {savedRevision && (
          <div className="mb-3 text-sm">
            <h2 className="text-xs font-medium">Saved revision {savedRevision.revision}</h2>
            <p className="whitespace-pre-wrap">{savedRevision.goal.goal}</p>
            <p>{savedRevision.persona.name} {savedRevision.persona.role}</p>
          </div>
        )}
        <h2 className="text-xs font-medium">Goal and persona for the next save</h2>
        {sources ? (
          <div className="space-y-1 break-words text-sm whitespace-pre-wrap">
            {sources.goal.name && <p>{sources.goal.name}</p>}
            <p>{sources.goal.goal}</p>
            {sources.goal.judgeNote && <p>Judge note · {sources.goal.judgeNote}</p>}
            {sources.goal.sources?.map(({ url, title }) => (
              <p key={url}>{title ? `${title} · ${url}` : url}</p>
            ))}
            {sources.goal.possibleGap && <p>Possible capability gap</p>}
            <p>{sources.persona.name} · {sources.persona.role}</p>
            {sources.persona.notes && <p>{sources.persona.notes}</p>}
          </div>
        ) : <p className="text-sm">Choose an active persona for this goal before saving.</p>}
      </div>
      <fieldset disabled={saving} className="space-y-6">
        <div className="space-y-2">
          <Label htmlFor="scenario-title">Journey name</Label>
          <Input
            id="scenario-title"
            value={definition.title}
            onChange={(e) =>
              update({
                caseDefinition: { ...definition, title: e.target.value },
              })
            }
          />
        </div>
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold">Scripted steps</h2>
            <p className="text-xs text-muted-foreground">
              Prompts and tool calls run in this order.
            </p>
          </div>
          <CheckDraftBoundary onValidityChange={setInvalidDraft}>
            <StepListEditor
              steps={definition.steps}
              onStepsChange={(steps) =>
                update({ caseDefinition: { ...definition, steps } })
              }
              availableTools={[]}
              suiteServers={[]}
              evalValidationBorderClass="border-destructive"
            />
          </CheckDraftBoundary>
        </section>
        <details className="rounded-lg border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            Advanced settings
          </summary>
          <div className="space-y-2 border-t p-4">
            <Label htmlFor="scenario-plan">Private user plan</Label>
            <Textarea
              id="scenario-plan"
              value={content.userPlan}
              onChange={(e) => update({ userPlan: e.target.value })}
              rows={4}
            />
            <p className="text-xs text-muted-foreground">
              Stored with this revision. Scripted Journeys can run after pinning.
              Simulated conversations cannot run in this preview.
            </p>
            {content.continueSimulation && (
              <p className="text-xs text-muted-foreground">
                This saved revision retains its simulation setting; editing does
                not launch it.
              </p>
            )}
          </div>
        </details>
      </fieldset>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground"
        >
          {error}
          <p className="mt-2">Your draft is still here.</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="text-xs text-muted-foreground">
          {!savedRevision || dirty || invalidDraft
            ? "Save the revision before pinning or running it."
            : runnableRevision
              ? "Add this revision to a Benchmark before running it."
              : "Run requires a scripted Journey with goal grading and no simulation or rubric."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {runnableRevision ? (
            <>
              <JourneyPinDialog
                key={runnableRevision._id}
                projectId={projectId}
                revision={runnableRevision}
                disabled={dirty || invalidDraft || saving}
                initialSuiteId={benchmarkId}
                initialCaseId={caseId}
                onResult={onResult}
                onCaseSelected={onCaseSelected}
              />
              <JourneyPinDialog
                key={`run-${runnableRevision._id}`}
                projectId={projectId}
                revision={runnableRevision}
                disabled={dirty || invalidDraft || saving}
                intent="run"
                initialSuiteId={benchmarkId}
                initialCaseId={caseId}
                onResult={onResult}
                onCaseSelected={onCaseSelected}
              />
            </>
          ) : (
            <Button disabled variant="outline">Run journey</Button>
          )}
        </div>
      </div>
    </div>
  );
}
