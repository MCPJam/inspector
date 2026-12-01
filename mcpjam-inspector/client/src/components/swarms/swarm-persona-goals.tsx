import { useId, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { toast } from "@/lib/toast";
import {
  JourneyEnvironmentsEditor,
  JourneyGradingEditor,
  type JourneyListJourney,
} from "./journey-list";

export function SwarmPersonaGoals({
  journeys,
  projectId,
  environments = [],
  environmentsEnabled,
  onSave,
}: {
  journeys: JourneyListJourney[];
  projectId: string;
  environments?: ProjectEnvironmentView[];
  environmentsEnabled: boolean;
  onSave: (id: string, goal: string) => Promise<void>;
}) {
  const [edit, setEdit] = useState<JourneyListJourney | null>(null);
  if (!journeys.length) {
    return (
      <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        No goals yet.
      </p>
    );
  }
  return (
    <>
      <ul className="divide-y divide-border/40 border-y border-border/40">
        {journeys.map((journey) => (
          <li
            key={journey._id}
            className="flex flex-wrap items-center justify-between gap-2 py-3"
          >
            <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">
              {journey.goal}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              {environmentsEnabled &&
                Boolean(journey.environmentIds?.length) && (
                  <JourneyEnvironmentsEditor
                    projectId={projectId}
                    journey={journey}
                    environments={environments}
                  />
                )}
              <JourneyGradingEditor journey={journey} projectId={projectId} />
              <Button
                size="icon"
                variant="ghost"
                className="size-7"
                aria-label={`Edit goal: ${journey.goal}`}
                onClick={() => setEdit(journey)}
              >
                <Pencil />
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {edit && (
        <EditGoal
          journey={edit}
          onSave={onSave}
          onClose={() => setEdit(null)}
        />
      )}
    </>
  );
}

function EditGoal({
  journey,
  onSave,
  onClose,
}: {
  journey: JourneyListJourney;
  onSave: (id: string, goal: string) => Promise<void>;
  onClose: () => void;
}) {
  const goalId = useId();
  const [goal, setGoal] = useState(journey.goal);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Edit goal</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving || !goal.trim() || goal.trim() === journey.goal) return;
            setSaving(true);
            try {
              await onSave(journey._id, goal.trim());
              onClose();
            } catch (error) {
              toast.error(
                error instanceof Error
                  ? error.message
                  : "Failed to update goal",
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={goalId}>Goal</Label>
            <Textarea
              id={goalId}
              value={goal}
              disabled={saving}
              onChange={(event) => setGoal(event.target.value)}
              required
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving || !goal.trim() || goal.trim() === journey.goal}
            >
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
