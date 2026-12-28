/**
 * The popover for selecting saved personas and adding personas on Confirm.
 *
 * One component for both call sites in the create flow (BB-122/123). Describe
 * and Confirm shipped it as two near-identical 40-line bodies, which is exactly
 * how a persona row starts reading differently in two places that are supposed
 * to be the same list.
 *
 * The two sites do NOT have the same semantics, though, so that difference is
 * the prop rather than something the component papers over:
 *
 *  - Describe offers the whole library as a CHECKLIST — the picker is where you
 *    both attach and detach, so its rows are `role="checkbox"` and carry their
 *    selected state.
 *  - Confirm offers a new persona and saved personas that can still be added.
 *    Its rows are buttons; Remove lives in the selected persona's panel.
 */
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { cn } from "@/lib/utils";

/** The persona fields this picker draws. */
export type PersonaPickerOption = {
  _id: string;
  name: string;
  role: string;
  avatarShape?: number;
  avatarPalette?: number;
};

export type PersonaPickerMode =
  /** Attach and detach from inside the list. */
  | {
      kind: "toggle";
      selectedIds: readonly string[];
      onToggle: (personaId: string) => void;
    }
  /** Attach only; the caller has already filtered out what is attached. */
  | { kind: "add"; onAdd: (personaId: string) => void; onCreate: () => void };

export function PersonaPickerPopover({
  personas,
  open,
  onOpenChange,
  mode,
  groupLabel,
  triggerLabel = "Add existing personas",
  triggerDescription,
  triggerSize,
  triggerClassName,
  triggerTestId,
  listTestId,
  triggerIcon,
  triggerVariant = "secondary",
}: {
  personas: readonly PersonaPickerOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: PersonaPickerMode;
  /** Names the list for assistive tech; the two sites describe it differently. */
  groupLabel: string;
  triggerLabel?: string;
  triggerDescription?: string;
  triggerSize?: "sm";
  triggerClassName?: string;
  triggerTestId?: string;
  listTestId?: string;
  triggerIcon?: ReactNode;
  triggerVariant?: "secondary" | "outline";
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={triggerVariant}
          size={triggerSize}
          className={triggerClassName}
          data-testid={triggerTestId}
        >
          {triggerIcon ?? <Plus aria-hidden />}
          {triggerDescription ? (
            <span className="grid gap-0.5">
              <span className="font-medium">{triggerLabel}</span>
              <span className="text-sm font-normal text-foreground">
                {triggerDescription}
              </span>
            </span>
          ) : (
            triggerLabel
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={mode.kind === "add" ? "end" : "start"}
        className="w-80 max-w-[calc(100vw-2rem)] p-1"
      >
        {mode.kind === "add" ? (
          <div className="mb-1 border-b border-border pb-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2"
              onClick={() => {
                onOpenChange(false);
                mode.onCreate();
              }}
            >
              <Plus aria-hidden />
              New persona
            </Button>
          </div>
        ) : null}
        <div
          role="group"
          aria-label={groupLabel}
          className="max-h-72 space-y-0.5 overflow-y-auto"
          data-testid={listTestId}
        >
          {mode.kind === "add" && personas.length > 0 ? (
            <p className="px-2 pt-1.5 text-xs text-muted-foreground">
              Saved personas
            </p>
          ) : null}
          {personas.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              {mode.kind === "add"
                ? "No saved personas to add."
                : "This project has no saved personas yet."}
            </p>
          ) : null}
          {personas.map((persona) => {
            const selected =
              mode.kind === "toggle" && mode.selectedIds.includes(persona._id);
            return (
              <button
                key={persona._id}
                type="button"
                // Checkbox only where the row can actually be unchecked.
                role={mode.kind === "toggle" ? "checkbox" : undefined}
                aria-checked={mode.kind === "toggle" ? selected : undefined}
                aria-label={
                  mode.kind === "toggle"
                    ? `Include ${persona.name}`
                    : `Add ${persona.name}`
                }
                onClick={() => {
                  if (mode.kind === "toggle") {
                    mode.onToggle(persona._id);
                  } else {
                    onOpenChange(false);
                    mode.onAdd(persona._id);
                  }
                }}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                  selected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60"
                )}
              >
                <PersonaPixelAvatar
                  seed={persona._id}
                  shapeIndex={persona.avatarShape}
                  paletteIndex={persona.avatarPalette}
                  size="sm"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">
                    {persona.name}
                  </span>
                  {persona.role ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {persona.role}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
