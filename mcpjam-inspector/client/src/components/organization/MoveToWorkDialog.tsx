import { useState, type ReactNode, type RefObject } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { personalLabel, workLabel } from "@/components/signup/CompanyStep";
import { reportCaught } from "@/lib/error-reporting";
import type { ProjectMovePreview } from "@/hooks/useProjectMoves";
import {
  collaboratorsLine,
  guestsLine,
  projectCount,
} from "./move-to-work-copy";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 border-b border-border px-3 py-2.5 last:border-b-0">
      <span className="w-[104px] shrink-0 font-medium">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * The review before Move Personal Org to Work Org. Every project starts
 * ticked and the review box unticked; Move waits for both. `counts` is the
 * preview for the ticked ids, and the last answer stays while the next loads.
 */
export function MoveToWorkDialog({
  open,
  onOpenChange,
  preview,
  counts,
  onTickedChange,
  start,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preview: ProjectMovePreview;
  counts: ProjectMovePreview | null | undefined;
  onTickedChange: (projectIds: string[]) => void;
  /** Closes the dialog when it resolves. */
  start: (projectIds: string[]) => Promise<string>;
  /** Where focus goes when the dialog closes. */
  returnFocus?: RefObject<HTMLButtonElement | null>;
}) {
  const [ticked, setTicked] = useState(() =>
    preview.projects.map((project) => project.projectId),
  );
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Keep the last counts while a new selection's counts load.
  const [lastCounts, setLastCounts] = useState(counts ?? preview);
  if (counts && counts !== lastCounts) setLastCounts(counts);
  const shown = counts ?? lastCounts;
  const personal = personalLabel(preview.from.name);
  const work = workLabel(preview.to.name);

  const toggle = (projectId: string, on: boolean) => {
    const next = preview.projects
      .map((project) => project.projectId)
      .filter((id) => (id === projectId ? on : ticked.includes(id)));
    setTicked(next);
    onTickedChange(next);
  };

  const move = async () => {
    if (!reviewed || ticked.length === 0 || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await start(ticked);
      onOpenChange(false);
    } catch (error) {
      reportCaught(error, { source: "move_to_work_start" });
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-h-[90vh] gap-4 overflow-y-auto sm:max-w-[560px]"
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.current) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}
      >
        <DialogTitle className="pb-0 leading-6">
          Review what moves from {personal} to {work}
        </DialogTitle>
        <DialogDescription>
          Ticked projects move to {work}. Projects you leave unticked stay in{" "}
          {personal}.
        </DialogDescription>
        <div className="flex items-center gap-3">
          <span className="w-[104px] shrink-0 text-[13px] font-medium">
            From
          </span>
          <span className="text-sm">{personal}</span>
        </div>
        <div className="rounded-md border border-border text-[13px] leading-5">
          <Row label="Projects">
            <div className="grid gap-1.5">
              {preview.projects.map((project) => (
                <label
                  key={project.projectId}
                  className="flex items-center gap-2"
                >
                  <Checkbox
                    checked={ticked.includes(project.projectId)}
                    disabled={busy}
                    onCheckedChange={(value) =>
                      toggle(project.projectId, value === true)
                    }
                  />
                  {project.name}
                </label>
              ))}
            </div>
          </Row>
          <Row label="Collaborators">
            {collaboratorsLine(shown.collaborators.members)}
          </Row>
          <Row label="Guests">{guestsLine(shown.collaborators)}</Row>
          <Row label="Plan, credits">
            Stay with {personal}. Moved projects use {work}'s plan and credits
            from the move on.
          </Row>
          <Row label="Afterward">
            {personal} stays, with {projectCount(shown.remainingProjects)}
          </Row>
          <Row label="Move back">Available for 7 days in General settings</Row>
        </div>
        <label className="flex items-center gap-2 text-[13px] leading-5">
          <Checkbox
            checked={reviewed}
            disabled={busy}
            onCheckedChange={(value) => setReviewed(value === true)}
          />
          I reviewed what moves from {personal} to {work}.
        </label>
        {failed && (
          <p role="alert" className="text-[13px] text-destructive">
            Couldn't move the projects. Nothing changed. Try again.
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            disabled={!reviewed || ticked.length === 0 || busy}
            onClick={() => void move()}
          >
            {busy && (
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            )}
            Move {projectCount(ticked.length)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
