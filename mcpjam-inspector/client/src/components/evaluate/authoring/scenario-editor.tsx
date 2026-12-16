import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { convexErrMessage } from "@/lib/convex-error";
import { ArrowLeft, Check, Save } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import { StepListEditor } from "@/components/evals/step-list-editor";
import { newStepId } from "@/shared/steps";
import { JourneyPinDialog } from "./journey-pin-dialog";
import {
  authoringApi,
  type Goal,
  type Revision,
  type ScenarioContent,
} from "./authoring-api";

export function ScenarioEditor({
  projectId,
  goal,
  revision,
  personaName,
  onBack,
  onSaved,
}: {
  projectId: string;
  goal: Goal;
  revision?: Revision;
  personaName: string;
  onBack: () => void;
  onSaved: (revisionId: string) => void;
}) {
  const save = useMutation(authoringApi.save);
  const [content, setContent] = useState<ScenarioContent>(
    () =>
      revision?.content ?? {
        caseDefinition: {
          title: goal.name || "Untitled journey",
          steps: [{ id: newStepId("prompt"), kind: "prompt", prompt: "" }],
        },
        userPlan: "",
        continueSimulation: false,
      },
  );
  const [savedRevision, setSavedRevision] = useState<Revision | undefined>(
    revision,
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // Preserve the exact request across uncertain failures. Editing creates a new save.
  const retry = useRef<{ serialized: string; key: string } | undefined>(
    undefined,
  );
  const update = (patch: Partial<ScenarioContent>) => {
    setContent((value) => ({ ...value, ...patch }));
    setDirty(true);
    setError("");
  };
  const definition = content.caseDefinition;
  const valid =
    definition.title.trim() &&
    definition.steps.length > 0 &&
    definition.steps.every(
      (step) => step.kind !== "prompt" || step.prompt.trim(),
    );
  const back = () => {
    if (
      !dirty ||
      window.confirm("Leave this journey without saving your changes?")
    )
      onBack();
  };
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={back} disabled={saving}>
          <ArrowLeft />
          Back to goals
        </Button>
        <div className="flex items-center gap-3">
          {savedRevision && (
            <Badge variant="secondary">
              <Check className="size-3" />
              Revision {savedRevision.revision}
            </Badge>
          )}
          <Button
            disabled={saving || !valid || (!!savedRevision && !dirty)}
            onClick={async () => {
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
                const result = await save({
                  ...request,
                  idempotencyKey: retry.current.key,
                });
                setSavedRevision({
                  _id: result.revisionId,
                  scenarioId: result.scenarioId,
                  journeyId: goal._id,
                  revision: result.revision,
                  content,
                  goalCompletion: request.goalCompletion ?? { role: "required" },
                  persona: { name: personaName },
                  goal: { goal: goal.goal },
                });
                setDirty(false);
                retry.current = undefined;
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
                    ? "Journey changed. Copy your draft, then use Back to goals to reopen the latest revision."
                    : message,
                );
              } finally {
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
          <span>{personaName}</span>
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
        <p className="mb-1 text-xs font-medium text-muted-foreground">Goal</p>
        <p className="text-sm whitespace-pre-wrap">
          {revision?.goal.goal ?? goal.goal}
        </p>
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
            <h2 className="text-sm font-semibold">Scripted prompts</h2>
            <p className="text-xs text-muted-foreground">
              Each prompt is a message from the persona, in order.
            </p>
          </div>
          <StepListEditor
            steps={definition.steps}
            onStepsChange={(steps) =>
              update({ caseDefinition: { ...definition, steps } })
            }
            availableTools={[]}
            suiteServers={[]}
            evalValidationBorderClass="border-destructive"
          />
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
              Stored with this revision. Simulation and launching are not
              available in this preview.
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
          <p className="mt-2">
            Your edits are still here. If another revision was saved, reopen it
            from Goals before saving again.
          </p>
        </div>
      )}
      {!dirty && savedRevision && (
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Check className="size-4" />
          Saved as revision {savedRevision.revision}. Reopen it from Goals or
          this page’s address.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p className="text-xs text-muted-foreground">
          Run is unavailable in this preview.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {savedRevision?.goalCompletion &&
            !savedRevision.content.continueSimulation &&
            savedRevision.content.caseDefinition.steps.length > 0 &&
            !savedRevision.content.caseDefinition.rubric?.length && (
              <JourneyPinDialog
                key={savedRevision._id}
                projectId={projectId}
                revision={savedRevision}
                disabled={dirty || saving}
              />
            )}
          <Button disabled variant="outline">
            Run journey
          </Button>
        </div>
      </div>
    </div>
  );
}
