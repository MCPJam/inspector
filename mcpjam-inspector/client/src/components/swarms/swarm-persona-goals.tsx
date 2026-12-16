import { useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Textarea } from "@mcpjam/design-system/textarea";
import { toast } from "@/lib/toast";
import type { JourneyListJourney } from "./journey-list";
import {
  DeleteGoalDialog,
  useFocusAfterDelete,
} from "./swarm-persona-goal-delete";

type PersonaGoal = Pick<JourneyListJourney, "_id" | "goal">;

export function SwarmPersonaGoals({
  journeys,
  onSave,
  onDelete,
}: {
  journeys: PersonaGoal[];
  onSave: (id: string, goal: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [deleteTarget, setDeleteTarget] = useState<PersonaGoal | null>(null);
  const focusAfterDelete = useFocusAfterDelete(journeys);
  return (
    <>
      {journeys.length ? (
        <ul
          ref={focusAfterDelete.listRef}
          className="divide-y divide-border/40"
        >
          {journeys.map((journey) => (
            <li key={journey._id} className="py-2">
              <EditGoal
                journey={journey}
                onSave={onSave}
                onRequestDelete={(opener) => {
                  focusAfterDelete.plan(journey._id, opener);
                  setDeleteTarget(journey);
                }}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p
          ref={focusAfterDelete.emptyRef}
          tabIndex={-1}
          className="text-sm text-muted-foreground outline-none"
        >
          No goals yet. Add a goal to include this persona in new swarms.
        </p>
      )}
      <DeleteGoalDialog
        goal={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDelete={onDelete}
        onDeleted={() => {
          focusAfterDelete.deleted();
          setDeleteTarget(null);
        }}
        onCloseAutoFocus={focusAfterDelete.onCloseAutoFocus}
      />
    </>
  );
}

function EditGoal({
  journey,
  onSave,
  onRequestDelete,
}: {
  journey: PersonaGoal;
  onSave: (id: string, goal: string) => Promise<void>;
  onRequestDelete: (opener: HTMLElement) => void;
}) {
  const [draft, setDraft] = useState<string>();
  // The goal text the editor opened with. Save compares against this, not the
  // live `journey.goal`: a teammate's rename while the editor is open must not
  // make the untouched draft look like an edit and write the old text back.
  const [opened, setOpened] = useState("");
  const [saving, setSaving] = useState(false);
  const restoreFocus = useRef(false);
  const close = () => {
    restoreFocus.current = true;
    setDraft(undefined);
  };
  if (draft === undefined) {
    return (
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          data-goal-edit={journey._id}
          className="h-auto min-h-8 min-w-0 flex-1 justify-between px-2 text-left whitespace-normal"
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
        <Button
          variant="ghost"
          size="icon"
          className="size-8 text-muted-foreground hover:text-destructive"
          aria-label={`Delete goal: ${journey.goal}`}
          onClick={(event) => onRequestDelete(event.currentTarget)}
        >
          <Trash2 />
        </Button>
      </div>
    );
  }
  const goal = draft.trim();
  return (
    <form
      aria-label="Edit goal"
      className="space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !goal || goal === opened) return;
        setSaving(true);
        try {
          await onSave(journey._id, goal);
          close();
        } catch {
          toast.error("Couldn’t save goal changes. Try again.");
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
        onChange={(event) => setDraft(event.target.value)}
        readOnly={saving}
        required
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={close}>
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={saving || !goal || goal === opened}
        >
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
