import { useRef, useState } from "react";
import { Pencil, Settings2 } from "lucide-react";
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
      <p className="text-sm text-muted-foreground">
        No goals yet.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border/40">
      {journeys.map((journey) => (
        <li key={journey._id} className="flex items-start gap-1 py-2">
          <EditGoal journey={journey} onSave={onSave} />
          <Popover>
            <PopoverTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="size-8 shrink-0"
                aria-label={`Goal settings: ${journey.goal}`}
                title="Goal settings"
              >
                <Settings2 />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" aria-label="Goal settings" className="flex flex-wrap gap-2">
              {environmentsEnabled &&
                Boolean(journey.environmentIds?.length) && (
                  <JourneyEnvironmentsEditor
                    restoreFocus
                    {...{ projectId, journey, environments }}
                  />
                )}
              <JourneyGradingEditor restoreFocus {...{ journey, projectId }} />
            </PopoverContent>
          </Popover>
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
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const restoreFocus = useRef(false);
  const close = () => {
    restoreFocus.current = true;
    setDraft(undefined);
  };
  if (draft === undefined) {
    return (
      <Button
        variant="ghost"
        className="h-auto min-h-8 min-w-0 flex-1 justify-between px-2 text-left whitespace-normal"
        ref={(trigger) => {
          if (trigger && restoreFocus.current) {
            trigger.focus();
            restoreFocus.current = false;
          }
        }}
        aria-label={`Edit goal: ${journey.goal}`}
        onClick={() => setDraft(journey.goal)}
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">{journey.goal}</span>
        <Pencil className="text-muted-foreground" />
      </Button>
    );
  }
  const goal = draft.trim();
  return (
    <form
      aria-label="Edit goal"
      className="min-w-0 flex-1 space-y-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !goal || goal === journey.goal) return;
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
          disabled={saving || !goal || goal === journey.goal}
        >
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
