import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@mcpjam/design-system/dialog";
import { Radio } from "lucide-react";

export function EventPauseDialog({
  change,
  compare,
  onCancel,
  onConfirm,
}: {
  change?: { from: string; to: string };
  compare: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const description = change
    ? `${change.from} will skip events until you switch back.${compare ? " Other panes will keep responding." : ""}`
    : `${compare ? "All panes" : "Playground"} will skip incoming events until you return. Your server subscriptions will stay active.`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        className="max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] overflow-y-auto [overflow-wrap:anywhere] sm:max-w-lg"
      >
        <Radio className="size-8 text-primary" aria-hidden />
        <DialogTitle>
          {change
            ? `Switch from ${change.from} to ${change.to}?`
            : "Leave Playground?"}
        </DialogTitle>
        <DialogDescription asChild>
          <p className="text-sm text-muted-foreground">{description}</p>
        </DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            className="h-auto min-h-9 whitespace-normal"
            onClick={onConfirm}
          >
            {change ? `Switch to ${change.to}` : "Leave Playground"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
