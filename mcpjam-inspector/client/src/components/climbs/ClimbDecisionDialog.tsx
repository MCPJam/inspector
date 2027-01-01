import { useId, useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Label } from "@mcpjam/design-system/label";
import { Textarea } from "@mcpjam/design-system/textarea";
import { describeConvexFailure } from "@/lib/convex-error";
import { setRoundDecision } from "./climb-api";

export type Decision = "kept" | "reverted";

/** The longest reason the backend takes. */
const REASON_LIMIT = 500;

const COPY = {
  kept: {
    title: "Keep this round?",
    description:
      "The change becomes the best so far, and later rounds are compared with it. Say why you keep it.",
    label: "Reason",
    confirm: "Keep",
  },
  reverted: {
    title: "Revert this round?",
    description: "The change no longer counts as the best so far.",
    label: "Reason (optional)",
    confirm: "Revert",
  },
} as const;

/**
 * A member's keep or revert of a settled change round. A keep needs a reason
 * and a revert may give one; it shows beside the round. When the backend
 * refuses, its message shows under the reason, which stays as typed.
 * Mount it with a new `key` for each opening, so every one starts empty.
 */
export function ClimbDecisionDialog({
  climbId,
  round,
  decision,
  open,
  onClose,
}: {
  climbId: string;
  round: number;
  decision: Decision;
  open: boolean;
  onClose: () => void;
}) {
  const decide = useMutation(setRoundDecision);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const fieldId = useId();
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  const copy = COPY[decision];
  const given = reason.trim();
  // A pasted reason stays whole, so its writer sees how much to cut.
  const over = given.length - REASON_LIMIT;
  const ready = (decision === "reverted" || given.length > 0) && over <= 0;

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await decide({
        climbId,
        number: round,
        verdict: decision,
        ...(given ? { reason: given } : {}),
      });
      onClose();
    } catch (failure) {
      const fallback =
        "Couldn't save your decision. Check your connection and try again.";
      const { refusal, message } = describeConvexFailure(failure, fallback);
      setError(refusal ? message : fallback);
    } finally {
      setSaving(false);
    }
  };

  return (
    // While a save is pending it can still close the dialog, so nothing else
    // may: a later opening would be closed by this one's save.
    <Dialog open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent>
        <form className="flex flex-col gap-4" onSubmit={confirm} noValidate>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor={fieldId}>{copy.label}</Label>
            <Textarea
              id={fieldId}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              readOnly={saving}
              aria-invalid={error || over > 0 ? true : undefined}
              aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            />
            <p
              id={hintId}
              className={
                over > 0
                  ? "text-xs text-destructive"
                  : "text-xs text-muted-foreground"
              }
            >
              {over > 0
                ? `${given.length} of ${REASON_LIMIT} characters. Shorten it by ${over} to save it.`
                : `Shown beside the round. ${given.length} of ${REASON_LIMIT} characters.`}
            </p>
            <FieldError id={errorId}>{error}</FieldError>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready || saving}>
              {copy.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
