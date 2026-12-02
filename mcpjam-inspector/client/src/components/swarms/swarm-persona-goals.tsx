import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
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
          className="flex items-center gap-2 py-2"
        >
          <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">
            {journey.goal}
          </p>
          <EditGoal journey={journey} onSave={onSave}>
            {environmentsEnabled && Boolean(journey.environmentIds?.length) && (
              <JourneyEnvironmentsEditor {...{ projectId, journey, environments }} />
            )}
            <JourneyGradingEditor {...{ journey, projectId }} />
          </EditGoal>
        </li>
      ))}
    </ul>
  );
}

function EditGoal({
  journey,
  onSave,
  children,
}: {
  journey: JourneyListJourney;
  onSave: (id: string, goal: string) => Promise<void>;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Popover open={open} onOpenChange={(next) => !saving && setOpen(next)}>
      <PopoverTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="size-7 shrink-0"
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
            const goal = String(new FormData(event.currentTarget).get("goal") ?? "").trim();
            if (saving || !goal) return;
            setSaving(true);
            try {
              if (goal !== journey.goal) await onSave(journey._id, goal);
              setOpen(false);
            } catch {
              toast.error("Couldn’t save goal changes. Try again.");
            } finally {
              setSaving(false);
            }
          }}
        >
          <Textarea aria-label="Goal" name="goal" defaultValue={journey.goal} disabled={saving} required />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button>
          </div>
        </form>
        <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
