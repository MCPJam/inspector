import { useRef, useState } from "react";
import { makeFunctionReference } from "convex/server";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { Button } from "@mcpjam/design-system/button";
import { clipAtCodePoint } from "@/shared/event-at-turn";
import { toast } from "@/lib/toast";
import type { JourneyListJourney } from "./journey-list";

type PersonaGoal = Pick<JourneyListJourney, "_id" | "goal">;

const GOAL_PREVIEW_LENGTH = 140;

export const archiveJourneyRef = makeFunctionReference<
  "mutation",
  { journeyRefId: string },
  { ok: true }
>("journeys:archiveJourney");

export function goalPreview(goal: string): string {
  const clipped = clipAtCodePoint(goal, GOAL_PREVIEW_LENGTH);
  return clipped.length < goal.length ? `${clipped.trimEnd()}…` : goal;
}

export function DeleteGoalDialog({
  goal,
  onClose,
  onDelete,
  onDeleted,
  onCloseAutoFocus,
}: {
  goal: PersonaGoal | null;
  onClose: () => void;
  onDelete: (id: string) => Promise<void>;
  onDeleted: (goal: PersonaGoal) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [deleting, setDeleting] = useState(false);
  // Keep the last goal on screen while the dialog fades out after it closes.
  const [shown, setShown] = useState(goal);
  if (goal && goal !== shown) setShown(goal);
  return (
    <AlertDialog
      open={goal !== null}
      onOpenChange={(open) => {
        if (!open && !deleting) onClose();
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete goal?</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            “{goalPreview(shown?.goal ?? "")}” will be hidden from this persona
            and new swarms. Past runs will remain available in Sessions.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={deleting}
            onClick={async () => {
              if (!goal) return;
              setDeleting(true);
              try {
                await onDelete(goal._id);
                onDeleted(goal);
              } catch {
                toast.error("Couldn’t delete this goal. Try again.");
              } finally {
                setDeleting(false);
              }
            }}
          >
            {deleting ? "Deleting…" : "Delete goal"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * After a goal is deleted, focus the goal that took its place (or the one
 * before it), the empty-state text once no goals are left, or the open edit
 * form when that is all that is left. Cancel returns focus to the delete
 * button that opened the dialog.
 */
export function useFocusAfterDelete(journeys: PersonaGoal[]) {
  const listRef = useRef<HTMLUListElement>(null);
  const emptyState = useRef<HTMLParagraphElement | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const planned = useRef<FocusPlan | undefined>(undefined);
  const deleted = useRef<FocusPlan | undefined>(undefined);
  const pending = useRef<FocusPlan | undefined>(undefined);
  const focusPending = () => {
    const target = pending.current;
    if (!target) return;
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-goal-edit]") ?? [],
    ).filter((button) => button.dataset.goalEdit !== target.deletedId);
    const element =
      buttons.find((button) => button.dataset.goalEdit === target.nextId) ??
      buttons[0] ??
      emptyState.current ??
      listRef.current?.querySelector<HTMLElement>("form textarea");
    if (!element) return;
    element.focus();
    pending.current = undefined;
  };
  return {
    listRef,
    emptyRef: (element: HTMLParagraphElement | null) => {
      emptyState.current = element;
      focusPending();
    },
    plan(id: string, opener: HTMLElement) {
      const index = journeys.findIndex((journey) => journey._id === id);
      const next = journeys[index + 1] ?? journeys[index - 1];
      trigger.current = opener;
      planned.current = { deletedId: id, nextId: next?._id ?? null };
    },
    deleted() {
      deleted.current = planned.current;
    },
    onCloseAutoFocus(event: Event) {
      event.preventDefault();
      pending.current = deleted.current;
      deleted.current = undefined;
      if (pending.current) focusPending();
      else trigger.current?.focus();
    },
  };
}

type FocusPlan = { deletedId: string; nextId: string | null };
