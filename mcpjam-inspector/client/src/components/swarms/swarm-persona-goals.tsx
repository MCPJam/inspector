import { useId, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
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
  if (!journeys.length) {
    return (
      <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        No goals yet.
      </p>
    );
  }
  return (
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
            {environmentsEnabled && Boolean(journey.environmentIds?.length) && (
              <JourneyEnvironmentsEditor
                projectId={projectId}
                journey={journey}
                environments={environments}
              />
            )}
            <JourneyGradingEditor journey={journey} projectId={projectId} />
            <EditGoal journey={journey} onSave={onSave} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function EditGoal({
  journey,
  onSave,
}: {
  journey: JourneyListJourney;
  onSave: (id: string, goal: string) => Promise<void>;
}) {
  const goalId = useId();
  const [goal, setGoal] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const canSave = !saving && goal.trim() && goal.trim() !== journey.goal;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (next) setGoal(journey.goal);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={`Edit goal: ${journey.goal}`}
        >
          <Pencil />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Edit goal">
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!canSave) return;
            setSaving(true);
            try {
              await onSave(journey._id, goal.trim());
              setOpen(false);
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
          <Label htmlFor={goalId}>Goal</Label>
          <Textarea
            id={goalId}
            value={goal}
            disabled={saving}
            onChange={(event) => setGoal(event.target.value)}
            required
          />
          <Button type="submit" size="sm" disabled={!canSave}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
