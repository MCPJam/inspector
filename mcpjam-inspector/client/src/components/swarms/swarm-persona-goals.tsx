import { useId, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Textarea } from "@mcpjam/design-system/textarea";
import { readEnvironmentErrorPayload } from "@/lib/environment-error";
import { toast } from "@/lib/toast";
import type { JourneyListJourney } from "./journey-list";
import { GOAL_MAX_CHARS, textLimitError } from "./swarm-text-limits";

const DEFAULT_SAVE_ERROR = "Couldn’t save goal changes. Try again.";

function editGoalErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "data" in error) {
    return readEnvironmentErrorPayload(error.data, DEFAULT_SAVE_ERROR).message;
  }
  return DEFAULT_SAVE_ERROR;
}

type PersonaGoal = Pick<JourneyListJourney, "_id" | "goal">;

export function SwarmPersonaGoals({
  journeys,
  onSave,
}: {
  journeys: PersonaGoal[];
  onSave: (id: string, goal: string) => Promise<void>;
}) {
  if (!journeys.length) {
    return (
      <p className="text-sm text-muted-foreground">
        No goals yet.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border/40">
      {journeys.map((journey) => (
        <li key={journey._id} className="py-2">
          <EditGoal journey={journey} onSave={onSave} />
        </li>
      ))}
    </ul>
  );
}

function EditGoal({
  journey,
  onSave,
}: {
  journey: PersonaGoal;
  onSave: (id: string, goal: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string>();
  // The goal text the editor opened with. Save compares against this, not the
  // live `journey.goal`: a teammate's rename while the editor is open must not
  // make the untouched draft look like an edit and write the old text back.
  const [opened, setOpened] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restoreFocus = useRef(false);
  const errorId = useId();
  const close = () => {
    restoreFocus.current = true;
    setError(null);
    setDraft(undefined);
  };
  if (draft === undefined) {
    return (
      <Button
        variant="ghost"
        className="h-auto min-h-8 w-full justify-between px-2 text-left whitespace-normal"
        ref={(trigger) => {
          if (trigger && restoreFocus.current) {
            trigger.focus();
            restoreFocus.current = false;
          }
        }}
        aria-label={`Edit goal: ${journey.goal}`}
        onClick={() => {
          setOpened(journey.goal);
          setDraft(journey.goal);
        }}
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">{journey.goal}</span>
        <Pencil className="text-muted-foreground" />
      </Button>
    );
  }
  const goal = draft.trim();
  const limitError = textLimitError(draft, GOAL_MAX_CHARS);
  const fieldError = limitError ?? error;
  return (
    <form
      aria-label="Edit goal"
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !goal || goal === opened || limitError) return;
        setSaving(true);
        setError(null);
        try {
          await onSave(journey._id, goal);
          close();
        } catch (err) {
          const message = editGoalErrorMessage(err);
          setError(message);
          toast.error(message);
        } finally {
          setSaving(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) close();
      }}
    >
      <Textarea
        aria-label="Goal"
        autoFocus
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          if (error) setError(null);
        }}
        readOnly={saving}
        required
        aria-invalid={fieldError !== null}
        aria-describedby={fieldError ? errorId : undefined}
      />
      <FieldError id={errorId}>{fieldError}</FieldError>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={close}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={saving || !goal || goal === opened || limitError !== null}
        >
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
