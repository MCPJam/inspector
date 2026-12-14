import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { PersonaPixelAvatar } from "./persona-pixel-avatar";
import { cn } from "@/lib/utils";

type PersonaIdentity = {
  seed: string;
  name: string;
  role: string;
  avatarShape?: number;
  avatarPalette?: number;
};

export function PersonaReviewChoice({
  seed,
  name,
  role,
  avatarShape,
  avatarPalette,
  active,
  disabled,
  onSelect,
}: PersonaIdentity & {
  active: boolean;
  disabled: boolean;
  onSelect: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={cn(
          "flex w-full items-center gap-2.5 rounded-md border border-transparent p-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active && "border-primary/30 bg-primary/10 hover:bg-primary/10",
        )}
        aria-current={active || undefined}
        disabled={disabled}
        onClick={(event) => onSelect(event.currentTarget)}
        data-testid="new-swarm-persona-compact"
      >
        <PersonaPixelAvatar seed={seed} shapeIndex={avatarShape} paletteIndex={avatarPalette} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-card-foreground">{name || "Untitled persona"}</span>
          {role ? <span className="block truncate text-xs text-foreground">{role}</span> : null}
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
    </li>
  );
}

export function PersonaReviewSummary({
  seed,
  name,
  role,
  context,
  avatarShape,
  avatarPalette,
  goals,
  loadingGoals,
  graded,
  onEdit,
  onRemove,
  editLabel,
  removeLabel,
  readOnly,
}: PersonaIdentity & {
  context?: string;
  goals: readonly { key: string; label: string }[];
  loadingGoals?: boolean;
  graded?: boolean;
  /** Omit where the persona can't be edited or opened from here. */
  onEdit?: () => void;
  onRemove?: () => void;
  editLabel: string;
  removeLabel: string;
  readOnly?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-3 p-4" data-testid="new-swarm-persona-summary">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <PersonaPixelAvatar seed={seed} shapeIndex={avatarShape} paletteIndex={avatarPalette} size="lg" />
          <div className="min-w-0">
            <h3 className="break-words text-base font-medium text-card-foreground">{name || "Untitled persona"}</h3>
            {role ? <p className="break-words text-sm text-foreground">{role}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={editLabel}
              onClick={onEdit}
            >
              {readOnly ? "View" : "Edit"}
            </Button>
          ) : null}
          {onRemove ? (
            <Button type="button" variant="outline" size="sm" aria-label={removeLabel} onClick={onRemove}>
              Remove
            </Button>
          ) : null}
        </div>
      </div>
      {context ? <p className="whitespace-pre-wrap break-words text-sm text-foreground">{context}</p> : null}
      <div className="space-y-1">
        <h4 className="text-sm font-medium text-card-foreground">Goals</h4>
        {loadingGoals ? (
          <p className="text-sm text-muted-foreground">Loading goals…</p>
        ) : goals.length > 0 ? (
          <ul className="divide-y divide-border">
            {goals.map(({ key, label }) => (
              <li className="flex items-baseline gap-2 break-words py-2 text-sm" key={key}>
                <span aria-hidden className="text-muted-foreground">•</span>
                <span className="min-w-0">{label.trim() ? label : "Untitled goal"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No goals yet.</p>
        )}
        {graded ? <p className="text-xs text-muted-foreground">Has its own grading.</p> : null}
      </div>
    </div>
  );
}

export function PersonaReviewWorkspace({
  choices,
  details,
  conversations,
  ariaLabel = "Swarm personas",
}: {
  choices: ReactNode;
  details: ReactNode;
  conversations?: ReactNode;
  /** Names the persona list; other flows than New swarm name their own. */
  ariaLabel?: string;
}) {
  return (
    <div className="grid overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-[minmax(0,1fr)_minmax(0,2.6fr)]">
      <nav
        aria-label={ariaLabel}
        className="min-w-0 space-y-1 border-b border-border p-2 sm:border-b-0 sm:border-r"
      >
        {choices}
      </nav>
      <div className="flex min-w-0 flex-col">
        <div className="min-w-0 flex-1">{details}</div>
        {conversations ? <div className="border-t border-border px-4 py-3">{conversations}</div> : null}
      </div>
    </div>
  );
}
