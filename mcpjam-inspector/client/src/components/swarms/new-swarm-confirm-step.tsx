/**
 * Confirm step of the New swarm create flow.
 *
 * The persona list selects a review panel. Draft goals stay local until launch,
 * and edits to an existing persona save explicitly.
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, Loader2, Minus, Plus, Trash2 } from "lucide-react";
import { useQuery } from "convex/react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { Button } from "@mcpjam/design-system/button";
import { FieldError } from "@mcpjam/design-system/field-error";
import { Input } from "@mcpjam/design-system/input";
import { PersonaPickerPopover } from "@/components/swarms/persona-picker-popover";
import { SectionLabel } from "@/components/shared/section-label";
import {
  PersonaPixelAvatar,
  mintPersonaAvatarLook,
} from "@/components/swarms/persona-pixel-avatar";
import {
  DEFAULT_SWARM_ITERATIONS,
  reusedIterationsSeed,
  estimateLaunchSessions,
  MAX_SWARM_ITERATIONS,
  MIN_SWARM_ITERATIONS,
} from "@/components/swarms/swarm-intensity";
import { SWARM_QUERIES } from "@/lib/swarm-api";
import { useSwarmFundingPreview } from "@/hooks/use-swarm-funding-preview";
import { useSwarmSponsorshipAllowance } from "@/hooks/use-swarm-sponsorship-allowance";
import {
  useCreditOrganizationId,
  useOutOfCreditsReason,
} from "@/hooks/useCreditBalance";
import { NewSwarmConfirmFooter } from "@/components/swarms/new-swarm-confirm-footer";
import {
  SwarmMcpTrafficSettings,
  validSwarmRequestRate,
  type SwarmMcpTrafficDraft,
} from "./swarm-mcp-traffic-settings";
import { NewSwarmJudgeRow } from "@/components/swarms/new-swarm-judge-row";
import {
  PersonaReviewChoice,
  PersonaReviewSummary,
  PersonaReviewWorkspace,
} from "./new-swarm-persona-review";
import {
  GOAL_MAX_CHARS,
  PERSONA_TEXT_LIMITS,
  textLimitError,
} from "./swarm-text-limits";
import {
  fundingPreviewRuns,
  fundingSplitOf,
  launchOutOfCreditsReason,
  withChosenIterations,
} from "@/components/swarms/swarm-funding-plan";
import {
  describeReusedEnvironmentMove,
  type EnvironmentMoveRow,
} from "@/components/swarms/reused-environment-move";
import { Alert, AlertDescription } from "@mcpjam/design-system/alert";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import { type JourneyCriterion } from "@/shared/journey-rubric";
import { toast } from "@/lib/toast";
import { convexErrMessage } from "@/lib/convex-error";

/** A generated persona + journeys, still only in memory. */
export type ProposedPersona = {
  /** Stable local key — these rows have no `_id` until launch. */
  key: string;
  name: string;
  role: string;
  notes?: string;
  avatarShape: number;
  avatarPalette: number;
  journeys: {
    key: string;
    name?: string;
    goal: string;
  }[];
};

/** An existing persona the user folded into this swarm. */
export type ReusedPersona = {
  _id: string;
  name: string;
  role: string;
  notes: string;
  avatarShape?: number;
  avatarPalette?: number;
};

/** One journey to launch, with the persona it belongs to (for the Running matrix). */
export type LaunchTarget = {
  journeyId: string;
  /** Local proposal identity until a launch returns a real run id. */
  launchProgressKey?: string;
  label: string;
  /** Goal/journey name alone — Running-step cells lead with this. */
  goalLabel?: string;
  personaId: string;
  personaName: string;
  personaRole: string;
  avatarShape?: number;
  avatarPalette?: number;
  /** Stored env fan-out of a REUSED journey (`null` = legacy client-based).
   * Launch compares this to the Describe selection to decide whether the
   * journey must be re-stamped before launching. Absent on created targets —
   * they are born with the selection. */
  environmentIds?: string[] | null;
  /** Legacy origin of a REUSED journey — the clients it runs against and the
   * server group overriding their servers. Inactive compatibility data on an
   * env-based row, so they are read only when `environmentIds` is `null`. */
  hostIds?: string[];
  legacyServerAttachmentId?: string | null;
  /** Stored sessions-per-target of a REUSED journey (`null` = the row carries
   * no config). Launch does not rewrite a shared journey's config, so this —
   * not the intensity preset — is what the run will execute. Absent on created
   * targets, which are born with the preset's config. */
  sessionsPerTarget?: number | null;
  /**
   * Which iterations counter on Confirm sizes this target (`iterationsByPersona`
   * is keyed by the proposed persona's local key, or a reused persona's id). A
   * target a previous attempt persisted keeps this so a counter changed since
   * can still reach the preview and the launch (see `withChosenIterations`).
   */
  iterationsKey?: string;
  /**
   * The iterations a just-created goal was born with, so a counter that has
   * since moved is told apart from one that has not (a goal born with the
   * counter's current value needs no per-run override). Created targets only.
   */
  bornIterations?: number;
  /** A reused goal's own judge, so a swarm-picked model is layered onto it. */
  judgeConfig?: GoalJudgeConfig;
};

export type ConfirmLaunchPayload = {
  rubric: JourneyCriterion[];
  judgeConfig?: GoalJudgeConfig;
  /** Existing journeys to launch. When the Describe step carries an explicit
   * environment selection, launch stamps it onto any of these whose stored
   * environments differ — the picker's promise wins over the journey's past. */
  reusedTargets: LaunchTarget[];
  /** Per reused journey: its current rubric. Confirm does not author
   * swarm-level grading, so this is empty from this screen. */
  reusedGrading: { journeyId: string; existingRubric: JourneyCriterion[] }[];
  /**
   * The sponsored conversations the person was shown when they pressed
   * launch, for the goals the preview covered; null when none was shown. New
   * goals do not have a preview yet. The launch is refused if fewer would be
   * sponsored now.
   */
  funding: { shownSponsored: number | null };
};

type SelectedPersona =
  | { kind: "proposed"; key: string }
  | { kind: "reused"; id: string };

/**
 * One existing journey's goal, as the editor edits it: the stored text, never
 * `journeyLabel`. The panel binds a field to this AND diffs against it to
 * decide what to write, so a display label here (a name, or a goal truncated
 * for a card) is what the user's edit would be saved as (UTSC-36).
 */
type ReusedGoal = {
  journeyId: string;
  goal: string;
};

type ReusedResolved = {
  targets: LaunchTarget[] | null;
  goals: ReusedGoal[];
  graded: boolean;
};

/** Uncommitted edits to one EXISTING persona, held while its panel is open. */
export type ReusedPersonaDraft = {
  name: string;
  role: string;
  notes: string;
  goals: Record<string, string>;
};

/**
 * What a draft would actually write.
 *
 * One definition of "what moved", because two callers ask the same question for
 * opposite reasons: Save sends exactly this, and closing the panel uses it to
 * know whether anything is about to be thrown away. Deriving them separately is
 * how a discard warning starts disagreeing with what a save would have done.
 */
export function diffReusedDraft(
  draft: ReusedPersonaDraft | undefined,
  persona: ReusedPersona,
  goals: readonly ReusedGoal[]
): {
  patch: { name?: string; role?: string; notes?: string };
  goalEdits: { journeyId: string; goal: string }[];
  dirty: boolean;
} {
  const patch: { name?: string; role?: string; notes?: string } = {};
  const goalEdits: { journeyId: string; goal: string }[] = [];
  if (!draft) return { patch, goalEdits, dirty: false };

  if (draft.name !== persona.name) patch.name = draft.name;
  if (draft.role !== persona.role) patch.role = draft.role;
  if (draft.notes !== (persona.notes ?? "")) patch.notes = draft.notes;

  for (const goal of goals) {
    const next = draft.goals[goal.journeyId];
    // A journey needs a goal — the backend throws on an empty one, so an
    // emptied field is dropped rather than sent and surfaced as an error the
    // user cannot act on from here. It is not a pending edit either: there is
    // nothing this panel could save, so closing loses nothing.
    if (next === undefined || next.trim().length === 0) continue;
    if (next === goal.goal) continue;
    goalEdits.push({ journeyId: goal.journeyId, goal: next });
  }

  return {
    patch,
    goalEdits,
    dirty: Object.keys(patch).length > 0 || goalEdits.length > 0,
  };
}

function journeyLabel(journey: { name?: string; goal: string }): string {
  const name = journey.name?.trim();
  if (name) return name;
  return clipLabel(journey.goal);
}

function clipLabel(text: string): string {
  const label = text.trim();
  return label.length > 48 ? `${label.slice(0, 47)}…` : label;
}

function proposedOverLimit(persona: ProposedPersona): boolean {
  // The launch skips a persona with no goals, so its text is never saved.
  if (!persona.journeys.some(({ goal }) => goal.trim())) return false;
  return (
    textLimitError(persona.name, PERSONA_TEXT_LIMITS.name) !== null ||
    textLimitError(persona.role, PERSONA_TEXT_LIMITS.role) !== null ||
    textLimitError(persona.notes ?? "", PERSONA_TEXT_LIMITS.notes) !== null ||
    persona.journeys.some(({ goal }) => textLimitError(goal, GOAL_MAX_CHARS))
  );
}

/**
 * The character just typed, found by comparing the field against what it
 * showed. `selectionStart` would say it directly, but reading it on a number
 * input throws, so the caret is inferred from where the two texts diverge.
 * Null when the text did not grow by exactly one character.
 */
function insertedCharacter(shown: string, typed: string): string | null {
  if (typed.length !== shown.length + 1) return null;
  let index = 0;
  while (index < shown.length && shown[index] === typed[index]) index++;
  return typed[index];
}

/**
 * Iterations for one persona, and what they cost.
 *
 * Sits on the collapsed card next to the persona it sizes, the way Remove
 * does. One swarm-wide number could not describe this slate: the generator
 * hands every persona the same goals, but the user edits it before launching,
 * so one persona ends up carrying three goals and its neighbour five.
 *
 * The subtotal is PER ENVIRONMENT. Environments multiply the swarm once, in
 * the total below the list, rather than on every card.
 */
function PersonaIterationsRow({
  goalCount,
  iterations,
  personaName,
  onChange,
  disabled,
}: {
  goalCount: number;
  iterations: number;
  personaName: string;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  const id = useId();
  // What the user is part-way through typing, before it is a count. Committing
  // every keystroke through the clamp turned the "1" already in the field plus
  // a typed "2" into 12, which landed straight on the maximum.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (value: number) => {
    setDraft(null);
    onChange(value);
  };
  const conversations = goalCount * iterations;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="text-sm text-muted-foreground">
          Conversations per goal
        </label>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-7"
          aria-label={`Fewer conversations per goal for ${personaName}`}
          disabled={disabled || iterations <= MIN_SWARM_ITERATIONS}
          onClick={() => commit(iterations - 1)}
        >
          <Minus className="size-3.5" />
        </Button>
        <Input
          id={id}
          type="number"
          min={MIN_SWARM_ITERATIONS}
          max={MAX_SWARM_ITERATIONS}
          step={1}
          value={draft ?? iterations}
          disabled={disabled}
          data-testid="new-swarm-persona-iterations"
          onFocus={(event) => event.target.select()}
          onChange={(event) => {
            const typed = event.target.value;
            const shown = String(draft ?? iterations);
            const grew = typed.length > shown.length;
            // A digit pressed beside the one already there reads as 12, not 2.
            // The range ends below ten, so a digit added to a field that
            // already holds one is the count meant and the rest is stale.
            const entered = grew ? insertedCharacter(shown, typed) : typed;
            const count = entered === null ? Number.NaN : Number(entered);
            if (
              entered !== null &&
              entered !== "" &&
              Number.isInteger(count) &&
              count >= MIN_SWARM_ITERATIONS &&
              count <= MAX_SWARM_ITERATIONS
            ) {
              commit(count);
              return;
            }
            // Only a shrinking field holds text that is not a count: an empty
            // box on the way to one. Anything else is a keystroke the control
            // cannot take, and showing it would display a forbidden value.
            setDraft(typed.length < shown.length ? typed : shown);
          }}
          onBlur={() => {
            if (draft === null) return;
            // Number("") is 0, which the parent clamp lifts to the minimum.
            commit(Number(draft));
          }}
          className="h-7 w-14 text-center font-mono [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-7"
          aria-label={`More conversations per goal for ${personaName}`}
          disabled={disabled || iterations >= MAX_SWARM_ITERATIONS}
          onClick={() => commit(iterations + 1)}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>
      <p
        className="text-sm text-muted-foreground"
        data-testid="new-swarm-persona-subtotal"
      >
        <strong className="font-semibold tabular-nums text-foreground">
          {goalCount}
        </strong>{" "}
        {goalCount === 1 ? "goal" : "goals"} ×{" "}
        <strong className="font-semibold tabular-nums text-foreground">
          {iterations}
        </strong>{" "}
        ={" "}
        <strong className="font-semibold tabular-nums text-foreground">
          {conversations}
        </strong>{" "}
        {conversations === 1 ? "conversation" : "conversations"}
      </p>
    </div>
  );
}

/**
 * Expanded persona card — every field editable in place.
 *
 * The header carries Save changes and nothing else: Remove belongs to the
 * collapsed card, which is the list row, while this is the editor.
 *
 * That one button always shows and means "done here": it collapses the panel.
 * A header with no button reads as broken, and a disabled one leaves the panel
 * with no visible way out; Escape still works but nobody guesses it. So it is
 * disabled only during a save, or while text is past its limit, when the
 * message beside that field says what to change.
 *
 * Focus moves into the panel on mount, which is what makes Escape reachable at
 * all: the Edit button that opened it unmounts on the same commit, so focus
 * would otherwise fall to `<body>` and the keydown handler would never see it.
 * The container takes focus rather than the first field — landing in a text
 * input announces the field instead of the editor.
 *
 * What it does before collapsing differs, because the two kinds of persona are
 * not the same thing.
 * A proposed persona only exists in memory: its edits already landed as they
 * were typed, so Save just closes. A reused persona is a database row shared
 * with every other swarm that pulled it in, so its edits are held in a local
 * draft and this is what commits them — mirroring keystrokes into a shared row
 * would rewrite other people's swarms as you type. A failed save keeps the
 * panel open with the draft intact.
 *
 * The two exits therefore mean two different things for a reused persona, and
 * both are honest about it: Save commits and collapses, Escape discards and
 * collapses. Neither leaves an edit that the collapsed card doesn't show and
 * the launch wouldn't use.
 */
function PersonaDetailPanel({
  seed,
  name,
  role,
  context,
  goals,
  graded,
  loadingGoals,
  draftEditable,
  readOnly,
  onClose,
  onRemoveGoal,
  onChangeName,
  onChangeRole,
  onChangeContext,
  onChangeGoal,
  onAddGoal,
  onSave,
  saving,
  avatarShape,
  avatarPalette,
}: {
  seed: string;
  name: string;
  role: string;
  context: string;
  goals: {
    key: string;
    label: string;
  }[];
  graded?: boolean;
  loadingGoals?: boolean;
  /** In-memory row: edits apply immediately, no Save. */
  draftEditable?: boolean;
  /**
   * The persona's goals already exist, so this is a view: nothing here reaches
   * what launches, and a field that took typing would say otherwise.
   */
  readOnly?: boolean;
  /**
   * Leave the editor WITHOUT saving. Reached by Escape — the design shows no
   * close button. For a persisted persona the caller discards the draft, so
   * what the collapsed card shows is always what launches.
   */
  onClose: () => void;
  onRemoveGoal?: (goalKey: string) => void;
  onChangeName?: (name: string) => void;
  onChangeRole?: (role: string) => void;
  onChangeContext?: (notes: string) => void;
  onChangeGoal?: (goalKey: string, goal: string) => void;
  onAddGoal?: () => void;
  /**
   * "Done here". Always offered: it commits a persisted row's draft (a no-op
   * for an unchanged one) and collapses the panel either way.
   */
  onSave: () => void;
  saving?: boolean;
  avatarShape?: number;
  avatarPalette?: number;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const id = useId();
  // A read-only panel has nothing to shorten and must still close.
  const limitError = (text: string, max: number) =>
    readOnly ? null : textLimitError(text, max);
  const nameError = limitError(name, PERSONA_TEXT_LIMITS.name);
  const roleError = limitError(role, PERSONA_TEXT_LIMITS.role);
  const contextError = limitError(context, PERSONA_TEXT_LIMITS.notes);
  const goalRows = goals.map((goal) => ({
    ...goal,
    error: limitError(goal.label, GOAL_MAX_CHARS),
  }));
  const overLimit =
    [nameError, roleError, contextError].some(Boolean) ||
    goalRows.some(({ error }) => error);
  // An `useEffect`, not an inline ref callback: an inline callback is a new
  // function every render, so React would re-run it on each keystroke and yank
  // focus out of the field being typed in.
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      className="outline-none"
      data-testid="new-swarm-persona-detail"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-4">
        <PersonaPixelAvatar
          seed={seed}
          shapeIndex={avatarShape}
          paletteIndex={avatarPalette}
          size="lg"
        />
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 bg-background px-3 text-[13px]"
            disabled={saving || overLimit}
            data-testid="new-swarm-persona-save"
            onClick={onSave}
          >
            {saving ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                Saving…
              </>
            ) : readOnly ? (
              "Done"
            ) : (
              "Save changes"
            )}
          </Button>
        </div>
      </div>

      <div className="space-y-4 px-4 pb-4 pt-3">
        <div className="space-y-1.5">
          <SectionLabel>Name</SectionLabel>
          <Input
            value={name}
            readOnly={readOnly}
            onChange={(event) => onChangeName?.(event.target.value)}
            placeholder="Name"
            aria-label="Persona name"
            aria-invalid={nameError !== null}
            aria-describedby={nameError ? `${id}-name-error` : undefined}
            className="h-9 bg-background"
          />
          <FieldError id={`${id}-name-error`}>{nameError}</FieldError>
        </div>

        <div className="space-y-1.5">
          <SectionLabel>Role</SectionLabel>
          <Input
            value={role}
            readOnly={readOnly}
            onChange={(event) => onChangeRole?.(event.target.value)}
            placeholder="Role"
            aria-label="Persona role"
            aria-invalid={roleError !== null}
            aria-describedby={roleError ? `${id}-role-error` : undefined}
            className="h-9 bg-background"
          />
          <FieldError id={`${id}-role-error`}>{roleError}</FieldError>
        </div>

        <div className="space-y-1.5">
          <SectionLabel>Use cases &amp; context</SectionLabel>
          <textarea
            value={context}
            readOnly={readOnly}
            onChange={(event) => onChangeContext?.(event.target.value)}
            placeholder="Who they are and how they show up…"
            aria-label="Use cases and context"
            aria-invalid={contextError !== null}
            aria-describedby={contextError ? `${id}-context-error` : undefined}
            rows={4}
            className="w-full resize-none rounded-lg border border-input bg-background px-3 py-2.5 text-sm leading-relaxed text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 aria-invalid:border-destructive"
          />
          <FieldError id={`${id}-context-error`}>{contextError}</FieldError>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <SectionLabel>Goals</SectionLabel>
            {onAddGoal ? (
              <button
                type="button"
                onClick={onAddGoal}
                data-testid="new-swarm-add-goal"
                className="text-xs font-medium text-primary hover:text-primary/80"
              >
                + Add goal
              </button>
            ) : null}
          </div>
          {loadingGoals ? (
            <p className="text-sm text-muted-foreground">Loading goals…</p>
          ) : goals.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border/60 px-3 py-2.5 text-sm text-muted-foreground">
              No goals yet for this persona.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {goalRows.map((goal) => (
                <li key={goal.key} className="space-y-1.5">
                  <div className="flex items-center gap-2.5 rounded-lg border border-input bg-background px-3 py-2">
                    <span
                      className="size-2 shrink-0 rounded-full bg-primary"
                      aria-hidden
                    />
                    {onChangeGoal ? (
                      <Input
                        value={goal.label}
                        onChange={(event) =>
                          onChangeGoal(goal.key, event.target.value)
                        }
                        placeholder="What should they try to do?"
                        aria-label="Goal"
                        aria-invalid={goal.error !== null}
                        aria-describedby={
                          goal.error ? `${id}-${goal.key}-error` : undefined
                        }
                        className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                      />
                    ) : (
                      <span className="min-w-0 flex-1 text-sm leading-snug text-foreground">
                        {goal.label}
                      </span>
                    )}
                    {onRemoveGoal ? (
                      <button
                        type="button"
                        aria-label={`Remove goal ${goal.label}`}
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                        onClick={() => onRemoveGoal(goal.key)}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                  <FieldError id={`${id}-${goal.key}-error`}>
                    {goal.error}
                  </FieldError>
                </li>
              ))}
            </ul>
          )}
          {graded ? (
            <p className="text-xs text-muted-foreground">
              Has its own grading.
            </p>
          ) : null}
          {draftEditable ? null : (
            <p className="text-xs text-muted-foreground">
              This persona is saved in your project. Edits here update it
              everywhere it is reused.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Keeps journeys for one reused persona subscribed and reports them upward.
 * Mounted for every reused row so expand/collapse never drops the query.
 */
function ReusedPersonaJourneyLoader({
  persona,
  onResolved,
}: {
  persona: ReusedPersona;
  onResolved: (personaId: string, data: ReusedResolved) => void;
}) {
  const journeys = useQuery(
    SWARM_QUERIES.listJourneysByPersona as any,
    { personaRefId: persona._id } as any
  ) as
    | {
        _id: string;
        name?: string;
        goal: string;
        rubric?: JourneyCriterion[] | null;
        judgeConfig?: GoalJudgeConfig;
        environmentIds?: string[] | null;
        hostIds?: string[] | null;
        serverAttachmentId?: string | null;
        config?: { sessionsPerTarget?: number; maxTurns?: number } | null;
      }[]
    | undefined;

  const resolved = useMemo((): ReusedResolved => {
    if (journeys === undefined) {
      return { targets: null, goals: [], graded: false };
    }
    return {
      targets: journeys.map((journey) => ({
        journeyId: journey._id,
        label: `${persona.name} · ${journeyLabel(journey)}`,
        goalLabel: journey.name?.trim() || journey.goal.trim(),
        personaId: persona._id,
        personaName: persona.name,
        personaRole: persona.role,
        environmentIds: journey.environmentIds ?? null,
        hostIds: journey.hostIds ?? [],
        legacyServerAttachmentId: journey.serverAttachmentId ?? null,
        sessionsPerTarget: journey.config?.sessionsPerTarget ?? null,
        ...(journey.judgeConfig ? { judgeConfig: journey.judgeConfig } : {}),
        ...(persona.avatarShape !== undefined
          ? { avatarShape: persona.avatarShape }
          : {}),
        ...(persona.avatarPalette !== undefined
          ? { avatarPalette: persona.avatarPalette }
          : {}),
      })),
      goals: journeys.map((journey) => ({
        journeyId: journey._id,
        goal: journey.goal,
      })),
      graded: journeys.some(
        (journey) =>
          (journey.rubric && journey.rubric.length > 0) || journey.judgeConfig
      ),
    };
  }, [
    journeys,
    persona._id,
    persona.name,
    persona.role,
    persona.avatarShape,
    persona.avatarPalette,
  ]);

  useEffect(() => {
    onResolved(persona._id, resolved);
  }, [onResolved, persona._id, resolved]);

  return null;
}

/**
 * Compact selectable row for an existing persona folded into this swarm.
 */
export function NewSwarmConfirmStep({
  organizationId,
  proposed,
  onProposedChange,
  reusedPersonas,
  onRemoveReused,
  iterationsByPersona,
  onIterationsChange,
  environmentCount,
  environmentIds,
  environmentRowsById,
  hostNameById,
  launching,
  errorMessage,
  onBack,
  onLaunch,
  header,
  availablePersonas,
  onAddReused,
  onSaveReusedPersona,
  onSaveReusedGoal,
  projectId,
  judgeConfig,
  onJudgeConfigChange,
  createdTargets = null,
  fundingRefreshKey = 0,
  fundingNotice = null,
  mcpTraffic = null,
  onMcpTrafficChange,
}: {
  proposed: ProposedPersona[];
  onProposedChange: (next: ProposedPersona[]) => void;
  reusedPersonas: ReusedPersona[];
  onRemoveReused: (personaId: string) => void;
  /** Iterations per goal, keyed by proposed persona key. */
  iterationsByPersona: Record<string, number>;
  onIterationsChange: (personaKey: string, value: number) => void;
  environmentCount: number;
  /**
   * The environments this launch will fan out across. The move notice
   * compares ids — two environments can share a display name, which is half
   * of why a reused goal ends up somewhere nobody chose.
   */
  environmentIds: string[];
  /** Every environment this project can name, for the move notice. */
  environmentRowsById: ReadonlyMap<string, EnvironmentMoveRow>;
  /** Client names, so a legacy goal's origin can be named rather than counted. */
  hostNameById: (hostId: string) => string;
  launching: boolean;
  errorMessage: string | null;
  onBack: () => void;
  onLaunch: (payload: ConfirmLaunchPayload) => void;
  mcpTraffic?: SwarmMcpTrafficDraft | null;
  onMcpTrafficChange?: (value: SwarmMcpTrafficDraft | null) => void;
  /** Leave the create flow and open Personas for an existing persona. */
  /** Back link + stepper, built by the flow so both steps show the same one. */
  header?: ReactNode;
  /** Every persona in the project, for "Add existing personas". */
  availablePersonas: readonly ReusedPersona[];
  onAddReused: (personaRefId: string) => void;
  /**
   * Persist an edit to an existing persona. Called from the explicit Save —
   * the row is shared, so keystrokes must not reach it.
   */
  onSaveReusedPersona: (
    personaRefId: string,
    patch: { name?: string; role?: string; notes?: string }
  ) => Promise<void>;
  /** Persist an edit to an existing journey's goal text. */
  onSaveReusedGoal: (journeyRefId: string, goal: string) => Promise<void>;
  /** The project the launch runs in; the sponsored split is read against it. */
  projectId?: string | null;
  organizationId?: string;
  /**
   * The judge every created goal is born with. Held by the flow so a trip
   * back to Describe keeps the pick; undefined means the managed default.
   */
  judgeConfig: GoalJudgeConfig | undefined;
  onJudgeConfigChange: (next: GoalJudgeConfig | undefined) => void;
  /**
   * Goals a previous launch attempt already created, in launch order. Once they
   * exist every run has an id, so the sponsored split can be shown for the
   * whole launch instead of just the existing goals.
   */
  createdTargets?: LaunchTarget[] | null;
  /** Bump to re-read the sponsored split of an unchanged plan. */
  fundingRefreshKey?: number;
  /** Why the last launch stopped for review, when it did. */
  fundingNotice?: string | null;
}) {
  const [selected, setSelected] = useState<SelectedPersona | null>(null);
  const [focusedPersona, setFocusedPersona] = useState<SelectedPersona | null>(null);
  const [pendingPersona, setPendingPersona] = useState<SelectedPersona | null>(
    null,
  );
  const personaSwitchTrigger = useRef<HTMLButtonElement | null>(null);
  const [reusedResolved, setReusedResolved] = useState<
    Record<string, ReusedResolved>
  >({});

  const handleReusedResolved = useCallback(
    (personaId: string, data: ReusedResolved) => {
      setReusedResolved((current) => {
        const previous = current[personaId];
        const prevTargets = previous?.targets;
        const nextTargets = data.targets;
        const targetsMatch =
          prevTargets === nextTargets ||
          (prevTargets != null &&
            nextTargets != null &&
            prevTargets.length === nextTargets.length &&
            prevTargets.every(
              (entry, index) =>
                entry.journeyId === nextTargets[index]?.journeyId &&
                // The stored sessions ride the target and drive the estimate,
                // so an id-only comparison would keep quoting a stale number
                // after someone edits that goal's sessions mid-flow.
                entry.sessionsPerTarget ===
                  nextTargets[index]?.sessionsPerTarget
            ));
        const goalsMatch =
          previous != null &&
          previous.goals.length === data.goals.length &&
          previous.goals.every(
            (goal, index) =>
              goal.journeyId === data.goals[index]?.journeyId &&
              goal.goal === data.goals[index]?.goal
          );
        if (
          previous &&
          previous.graded === data.graded &&
          targetsMatch &&
          goalsMatch
        ) {
          return current;
        }
        return { ...current, [personaId]: data };
      });
    },
    []
  );

  const newLocalKey = (prefix: string) =>
    `${prefix}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;

  const patchProposed = (
    key: string,
    patch: (persona: ProposedPersona) => ProposedPersona
  ) => {
    onProposedChange(
      proposed.map((persona) => (persona.key === key ? patch(persona) : persona))
    );
  };

  const removePersona = (key: string) => {
    onProposedChange(proposed.filter((persona) => persona.key !== key));
    setSelected((current) =>
      current?.kind === "proposed" && current.key === key ? null : current
    );
  };
  const removeJourney = (personaKey: string, journeyKey: string) => {
    // Keep an empty draft persona on the board — the user may still be
    // authoring goals. Launch simply skips personas with no journeys.
    patchProposed(personaKey, (persona) => ({
      ...persona,
      journeys: persona.journeys.filter((journey) => journey.key !== journeyKey),
    }));
  };
  const addPersona = () => {
    const key = newLocalKey("persona");
    const next: ProposedPersona = {
      key,
      name: "New persona",
      role: "Role",
      ...mintPersonaAvatarLook(),
      journeys: [
        {
          key: newLocalKey("journey"),
          goal: "",
        },
      ],
    };
    onProposedChange([...proposed, next]);
    setFocusedPersona({ kind: "proposed", key });
    setSelected({ kind: "proposed", key });
  };
  const addGoal = (personaKey: string) => {
    patchProposed(personaKey, (persona) => ({
      ...persona,
      journeys: [
        ...persona.journeys,
        { key: newLocalKey("journey"), goal: "" },
      ],
    }));
  };
  const removeReused = (personaId: string) => {
    onRemoveReused(personaId);
    setSelected((current) =>
      current?.kind === "reused" && current.id === personaId ? null : current
    );
  };

  const reusedPending = reusedPersonas.some(
    (persona) => (reusedResolved[persona._id]?.targets ?? null) === null
  );
  // A reused persona starts at what its goals already carry rather than at
  // the default, so leaving the control alone launches the same size it
  // always did.
  const reusedIterationsFor = (personaId: string) =>
    iterationsByPersona[personaId] ??
    reusedIterationsSeed(
      (reusedResolved[personaId]?.targets ?? []).map(
        (target) => target.sessionsPerTarget ?? null,
      ),
    );
  const activeReusedTargets = reusedPersonas.flatMap((persona) =>
    (reusedResolved[persona._id]?.targets ?? []).map((target) => ({
      ...target,
      sessionsPerTarget: reusedIterationsFor(persona._id),
      iterationsKey: persona._id,
    }))
  );
  const hasReusedEnvironmentMove = reusedPersonas.some((persona) => {
    const targets = reusedResolved[persona._id]?.targets;
    if (!targets) return false;
    return (
      describeReusedEnvironmentMove({
        goals: targets.map((target) => ({
          environmentIds: target.environmentIds,
          hostIds: target.hostIds,
          serverAttachmentId: target.legacyServerAttachmentId,
        })),
        selection: environmentIds,
        rowsById: environmentRowsById,
        hostName: hostNameById,
      }) !== null
    );
  });

  const iterationsFor = (personaKey: string) =>
    iterationsByPersona[personaKey] ?? DEFAULT_SWARM_ITERATIONS;
  // Empty draft goals stay visible for authoring but never launch, so they
  // count toward neither launch readiness nor a subtotal — Create & launch
  // only persists trimmed goals.
  const authoredPersonas = proposed.map((persona) => ({
    goalCount: persona.journeys.filter((journey) => journey.goal.trim()).length,
    iterations: iterationsFor(persona.key),
  }));
  const newJourneyCount = authoredPersonas.reduce(
    (sum, persona) => sum + persona.goalCount,
    0
  );
  const journeyCount = newJourneyCount + activeReusedTargets.length;
  // Every journey this launch fans out, not just the newly authored ones —
  // a reuse-heavy swarm was under-reporting its own session count. Reused
  // journeys are counted at the iterations chosen for THIS run, which is
  // what launch sends as an override, so the quote and the run agree.
  const launchSessionEstimate = estimateLaunchSessions({
    personas: authoredPersonas,
    reusedSessionsPerTarget: activeReusedTargets.map(
      (target) => target.sessionsPerTarget ?? null,
    ),
    environmentCount,
  });
  const personaTotal = proposed.length + reusedPersonas.length;
  const canLaunch = journeyCount > 0 && !launching && !reusedPending;

  // The sponsored split. Every run it can be asked about has a goal id: the
  // reused goals always, and all of them once a previous attempt created the
  // new ones. Goals that do not exist yet are the "pending" remainder the
  // summary says so about.
  //
  // Once a launch attempt made the goals, who is in the swarm is settled: a
  // retry, or the launch that follows a review stop, runs THOSE goals. A persona
  // removed here would still launch (spending allowance, or credits once it ran
  // out) while the list and the estimate said it was gone, and one added here
  // would be counted and never created. So neither can be done. The counters
  // stay live: they reach the preview and the launch as per-run overrides.
  const structureLocked = createdTargets != null;
  const legacyIterationsLocked =
    createdTargets?.some((target) => target.iterationsKey === undefined) ?? false;
  // The created goals are frozen once a launch attempt made them, but the
  // iterations beside them are not: ask about the runs as they will now launch,
  // or lowering a counter to fit the allowance would change the estimate and
  // nothing else.
  const previewTargets = createdTargets
    ? withChosenIterations(createdTargets, iterationsByPersona)
    : activeReusedTargets;
  // Not memoized: `previewTargets` is a fresh array each render, and the hook
  // keys on the serialized runs, so identity does not matter here.
  const previewRuns =
    previewTargets.length > 0
      ? fundingPreviewRuns(
          previewTargets,
          environmentIds.length > 0 ? environmentIds : null,
        )
      : null;
  const fundingState = useSwarmFundingPreview({
    projectId,
    runs: previewRuns,
    refreshKey: fundingRefreshKey,
  });
  const pendingGoals = createdTargets ? 0 : newJourneyCount;
  const shownSplit =
    fundingState.status === "ready" && previewRuns
      ? fundingSplitOf(fundingState.preview, previewRuns.length)
      : null;
  // After a launch attempt, a counter changed and the split is being re-read.
  // `shownSplit` is null until it lands, so a click now would send nothing to
  // compare against. Before any goal exists the launch's own check covers
  // this, and a preview that never settles must not stop a first launch.
  const previewSettling = structureLocked && fundingState.status === "loading";
  // Out of credits, a launch with no sponsored conversation could only be
  // refused, so Continue says so before the click.
  const creditOrganizationId = useCreditOrganizationId(organizationId);
  const outOfCreditsReason = useOutOfCreditsReason(creditOrganizationId);
  const sponsorshipAllowance = useSwarmSponsorshipAllowance(
    outOfCreditsReason !== null,
  );
  // Goals a launch attempt already created are saved, so only unsaved text
  // can still be cut.
  const overLimitPersona = structureLocked
    ? undefined
    : proposed.find(proposedOverLimit);
  const launchBlockedReason = overLimitPersona
    ? `Shorten the text in ${clipLabel(overLimitPersona.name) || "Untitled persona"} to start.`
    : launchOutOfCreditsReason({
        outOfCreditsReason,
        split: shownSplit,
        pendingGoals,
        allowanceRemaining: sponsorshipAllowance?.remaining,
      });

  const selectedProposed =
    selected?.kind === "proposed"
      ? proposed.find((persona) => persona.key === selected.key) ?? null
      : null;
  const selectedReused =
    selected?.kind === "reused"
      ? reusedPersonas.find((persona) => persona._id === selected.id) ?? null
      : null;

  /**
   * Uncommitted edits to EXISTING personas, keyed by persona id.
   *
   * Held locally instead of written through because the row is shared: typing
   * in this panel must not rewrite another swarm's persona until the user says
   * so. Cleared on a successful save, so the panel falls back to the live query
   * and cannot show a stale "saved" value.
   */
  const [reusedDrafts, setReusedDrafts] = useState<
    Record<string, ReusedPersonaDraft>
  >({});
  const [savingReusedId, setSavingReusedId] = useState<string | null>(null);
  const [addPersonaOpen, setAddPersonaOpen] = useState(false);

  const patchReusedDraft = useCallback(
    (
      persona: ReusedPersona,
      goals: ReusedGoal[],
      patch: Partial<{ name: string; role: string; notes: string }> & {
        goal?: { journeyId: string; text: string };
      }
    ) => {
      setReusedDrafts((drafts) => {
        const current =
          drafts[persona._id] ??
          {
            name: persona.name,
            role: persona.role,
            notes: persona.notes ?? "",
            goals: Object.fromEntries(
              goals.map((goal) => [goal.journeyId, goal.goal])
            ),
          };
        const next = {
          ...current,
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.role === undefined ? {} : { role: patch.role }),
          ...(patch.notes === undefined ? {} : { notes: patch.notes }),
          goals: patch.goal
            ? { ...current.goals, [patch.goal.journeyId]: patch.goal.text }
            : current.goals,
        };
        return { ...drafts, [persona._id]: next };
      });
    },
    []
  );

  const saveReused = useCallback(
    async (persona: ReusedPersona, goals: ReusedGoal[]) => {
      const draft = reusedDrafts[persona._id];
      // Nothing typed: Save still means "done", so just collapse.
      if (!draft) {
        setSelected(null);
        return;
      }
      setSavingReusedId(persona._id);
      try {
        // Only what actually moved. A no-op patch would still bump the row's
        // `updatedAt` for every other swarm reusing it.
        const { patch, goalEdits } = diffReusedDraft(draft, persona, goals);
        if (Object.keys(patch).length > 0) {
          await onSaveReusedPersona(persona._id, patch);
        }
        for (const edit of goalEdits) {
          await onSaveReusedGoal(edit.journeyId, edit.goal);
        }
        setReusedDrafts((drafts) => {
          const { [persona._id]: _saved, ...rest } = drafts;
          return rest;
        });
        // Only on the way out of a clean save — a throw leaves the panel open
        // with the draft still in it, so the edit is not silently lost.
        setSelected(null);
      } catch (error) {
        // The call site invokes this with `void`, so without this the rejection
        // was an unhandled promise and the user saw nothing at all. The draft
        // and the open panel are deliberately left alone: the edit is still on
        // screen to retry, which is the whole reason it is held locally.
        toast.error(
          convexErrMessage(
            error,
            "Couldn't save this persona. Your changes are still here.",
          ),
        );
      } finally {
        setSavingReusedId(null);
      }
    },
    [onSaveReusedGoal, onSaveReusedPersona, reusedDrafts]
  );

  /**
   * Close WITHOUT saving — the Escape route out of a reused persona's editor.
   *
   * It discards, rather than keeping the draft around: this row is never
   * launched from the draft, so a kept-but-uncommitted edit is one the collapsed
   * card doesn't show and the launch doesn't use, and the user only finds out
   * their typing did nothing after the swarm has run. Whatever the collapsed
   * card shows is what launches, on both exits.
   *
   * A toast, and only when something was actually lost: silently dropping text
   * somebody typed is the other half of the same problem.
   */
  const discardReused = useCallback(
    (persona: ReusedPersona, goals: ReusedGoal[]) => {
      const { dirty } = diffReusedDraft(reusedDrafts[persona._id], persona, goals);
      if (reusedDrafts[persona._id]) {
        setReusedDrafts((drafts) => {
          const { [persona._id]: _discarded, ...rest } = drafts;
          return rest;
        });
      }
      if (dirty) {
        toast.info(`Discarded unsaved changes to ${persona.name}.`);
      }
      setSelected(null);
    },
    [reusedDrafts]
  );

  const personasAvailableToAdd = useMemo(
    () =>
      availablePersonas.filter(
        (persona) =>
          !reusedPersonas.some((chosen) => chosen._id === persona._id)
      ),
    [availablePersonas, reusedPersonas]
  );

  function selectPersona(persona: SelectedPersona, trigger: HTMLButtonElement) {
    if (selectedReused) {
      if (persona.kind === "reused" && persona.id === selectedReused._id) return;
      const goals = reusedResolved[selectedReused._id]?.goals ?? [];
      const draft = reusedDrafts[selectedReused._id];
      if (diffReusedDraft(draft, selectedReused, goals).dirty) {
        personaSwitchTrigger.current = trigger;
        setPendingPersona(persona);
        return;
      }
      discardReused(selectedReused, goals);
    } else {
      setSelected(null);
    }
    setFocusedPersona(persona);
  }

  const focusedProposed =
    focusedPersona?.kind === "proposed"
      ? proposed.find((persona) => persona.key === focusedPersona.key)
      : undefined;
  const focusedReused =
    focusedPersona?.kind === "reused"
      ? reusedPersonas.find((persona) => persona._id === focusedPersona.id)
      : undefined;
  const activeProposed = selectedProposed ?? focusedProposed ??
    (selectedReused || focusedReused ? undefined : proposed[0]);
  const activeReused = activeProposed
    ? undefined
    : selectedReused ?? focusedReused ?? reusedPersonas[0];

  let details: ReactNode = (
    <p className="p-4 text-sm text-muted-foreground">Add a persona to review its goals.</p>
  );
  let conversations: ReactNode;
  if (activeProposed) {
    const persona = activeProposed;
    const identity = {
      seed: persona.key,
      name: persona.name,
      role: persona.role,
      avatarShape: persona.avatarShape,
      avatarPalette: persona.avatarPalette,
    };
    const goals = persona.journeys.map(({ key, goal }) => ({ key, label: goal }));
    details = selectedProposed ? (
      <PersonaDetailPanel
        key={persona.key}
        {...identity}
        context={persona.notes ?? ""}
        goals={goals}
        draftEditable
        readOnly={structureLocked}
        onClose={() => setSelected(null)}
        onRemoveGoal={structureLocked ? undefined : (goalKey) => removeJourney(persona.key, goalKey)}
        onChangeName={(name) => patchProposed(persona.key, (current) => ({ ...current, name }))}
        onChangeRole={(role) => patchProposed(persona.key, (current) => ({ ...current, role }))}
        onChangeContext={(notes) => patchProposed(persona.key, (current) => ({ ...current, notes }))}
        onChangeGoal={
          structureLocked
            ? undefined
            : (goalKey, goal) => patchProposed(persona.key, (current) => ({
                ...current,
                journeys: current.journeys.map((journey) =>
                  journey.key === goalKey ? { ...journey, goal } : journey,
                ),
              }))
        }
        onAddGoal={structureLocked ? undefined : () => addGoal(persona.key)}
        onSave={() => setSelected(null)}
      />
    ) : (
      <PersonaReviewSummary
        {...identity}
        context={persona.notes}
        goals={goals}
        readOnly={structureLocked}
        editLabel={`${structureLocked ? "View" : "Edit"} persona ${persona.name}`}
        onEdit={() => setSelected({ kind: "proposed", key: persona.key })}
        removeLabel={`Remove persona ${persona.name}`}
        onRemove={structureLocked ? undefined : () => removePersona(persona.key)}
      />
    );
    conversations = (
      <PersonaIterationsRow
        key={persona.key}
        goalCount={goals.filter(({ label }) => label.trim()).length}
        iterations={iterationsFor(persona.key)}
        personaName={persona.name}
        disabled={launching || legacyIterationsLocked}
        onChange={(value) => onIterationsChange(persona.key, value)}
      />
    );
  } else if (activeReused) {
    const persona = activeReused;
    const resolved = reusedResolved[persona._id];
    const goals = resolved?.goals ?? [];
    const draft = reusedDrafts[persona._id];
    const identity = {
      seed: persona._id,
      name: persona.name,
      role: persona.role,
      avatarShape: persona.avatarShape,
      avatarPalette: persona.avatarPalette,
    };
    const goalRows = goals.map((goal) => ({ key: goal.journeyId, label: goal.goal }));
    const loadingGoals = resolved?.targets == null;
    details = selectedReused ? (
      <PersonaDetailPanel
        key={persona._id}
        {...identity}
        name={draft?.name ?? persona.name}
        role={draft?.role ?? persona.role}
        context={draft?.notes ?? persona.notes ?? ""}
        goals={goalRows.map((goal) => ({ ...goal, label: draft?.goals[goal.key] ?? goal.label }))}
        graded={resolved?.graded}
        loadingGoals={loadingGoals}
        onClose={() => discardReused(persona, goals)}
        onChangeName={(name) => patchReusedDraft(persona, goals, { name })}
        onChangeRole={(role) => patchReusedDraft(persona, goals, { role })}
        onChangeContext={(notes) => patchReusedDraft(persona, goals, { notes })}
        onChangeGoal={(journeyId, text) =>
          patchReusedDraft(persona, goals, { goal: { journeyId, text } })
        }
        onSave={() => void saveReused(persona, goals)}
        saving={savingReusedId === persona._id}
      />
    ) : (
      <PersonaReviewSummary
        {...identity}
        context={persona.notes}
        goals={goalRows}
        graded={resolved?.graded}
        loadingGoals={loadingGoals}
        editLabel={`Edit ${persona.name}`}
        onEdit={() => setSelected({ kind: "reused", id: persona._id })}
        removeLabel={`Remove ${persona.name} from this swarm`}
        onRemove={structureLocked ? undefined : () => removeReused(persona._id)}
      />
    );
    if (resolved?.targets) {
      conversations = (
        <PersonaIterationsRow
          key={persona._id}
          goalCount={resolved.targets.length}
          iterations={reusedIterationsFor(persona._id)}
          personaName={persona.name}
          disabled={launching || legacyIterationsLocked}
          onChange={(value) => onIterationsChange(persona._id, value)}
        />
      );
    }
  }

  // Drop stale selection if the persona was removed elsewhere.
  useEffect(() => {
    if (selected?.kind === "proposed" && !selectedProposed) {
      setSelected(null);
    }
    if (selected?.kind === "reused" && !selectedReused) {
      setSelected(null);
    }
  }, [selected, selectedProposed, selectedReused]);

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-y-auto"
      data-testid="new-swarm-confirm-step"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-8">
        {header}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-2xl font-medium tracking-[-0.02em] text-card-foreground">
              Review personas and goals
            </h2>
            {!structureLocked ? (
              <PersonaPickerPopover
                personas={personasAvailableToAdd}
                open={addPersonaOpen}
                onOpenChange={setAddPersonaOpen}
                groupLabel="Saved personas"
                triggerLabel="Add persona"
                triggerSize="sm"
                triggerVariant="outline"
                triggerTestId="new-swarm-add-persona-menu"
                mode={{ kind: "add", onAdd: onAddReused, onCreate: addPersona }}
              />
            ) : null}
          </div>
          {structureLocked ? (
            <p
              className="text-sm leading-relaxed text-foreground"
              data-testid="new-swarm-confirm-locked"
            >
              This swarm&rsquo;s goals are already set, so personas and goals
              can&rsquo;t be added or removed here.{" "}
              {legacyIterationsLocked
                ? "This older draft keeps its original conversation counts."
                : "You can still change conversations per goal."}{" "}
              To start a different mix, leave this swarm; goals it
              created stay in Goals.
            </p>
          ) : null}
          <p className="sr-only" data-testid="new-swarm-launch-session-estimate">
            This launch will run {launchSessionEstimate}{" "}
            {launchSessionEstimate === 1 ? "conversation" : "conversations"}{" "}
            total across {journeyCount} {journeyCount === 1 ? "goal" : "goals"}.
          </p>
          {hasReusedEnvironmentMove ? (
            <Alert
              className="border-warning/30 bg-warning/10 text-warning-foreground"
              data-testid="new-swarm-confirm-env-move-warning"
            >
              <AlertTriangle aria-hidden="true" />
              <AlertDescription className="text-warning-foreground">
                Some existing goals were written for a different setup and will
                run against the one selected for this swarm.
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        {reusedPersonas.map((persona) => (
          <ReusedPersonaJourneyLoader
            key={persona._id}
            persona={persona}
            onResolved={handleReusedResolved}
          />
        ))}
        <PersonaReviewWorkspace
          choices={
            <>
              {proposed.length > 0 ? (
                <ul className="space-y-1" data-testid="new-swarm-proposed-personas">
                  {proposed.map((persona) => (
                    <PersonaReviewChoice
                      key={persona.key}
                      seed={persona.key}
                      name={persona.name}
                      role={persona.role}
                      avatarShape={persona.avatarShape}
                      avatarPalette={persona.avatarPalette}
                      active={persona.key === activeProposed?.key}
                      disabled={savingReusedId !== null}
                      onSelect={(trigger) =>
                        selectPersona({ kind: "proposed", key: persona.key }, trigger)
                      }
                    />
                  ))}
                </ul>
              ) : null}
              {reusedPersonas.length > 0 ? (
                <ul className="space-y-1" data-testid="new-swarm-reused-personas">
                  {reusedPersonas.map((persona) => (
                    <PersonaReviewChoice
                      key={persona._id}
                      seed={persona._id}
                      name={persona.name}
                      role={persona.role}
                      avatarShape={persona.avatarShape}
                      avatarPalette={persona.avatarPalette}
                      active={persona._id === activeReused?._id}
                      disabled={savingReusedId !== null}
                      onSelect={(trigger) =>
                        selectPersona({ kind: "reused", id: persona._id }, trigger)
                      }
                    />
                  ))}
                </ul>
              ) : null}
            </>
          }
          details={details}
          conversations={conversations}
        />

        <AlertDialog
          open={pendingPersona !== null}
          onOpenChange={(open) => {
            if (!open) setPendingPersona(null);
          }}
        >
          <AlertDialogContent
            onCloseAutoFocus={(event) => {
              const trigger = personaSwitchTrigger.current;
              personaSwitchTrigger.current = null;
              if (trigger?.isConnected) {
                event.preventDefault();
                trigger.focus();
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Discard persona changes?</AlertDialogTitle>
              <AlertDialogDescription>
                Switching personas will discard your unsaved changes.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (!pendingPersona || !selectedReused) return;
                  discardReused(
                    selectedReused,
                    reusedResolved[selectedReused._id]?.goals ?? [],
                  );
                  setFocusedPersona(pendingPersona);
                }}
              >
                Discard changes
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <NewSwarmConfirmFooter
          personaTotal={personaTotal}
          conversationCount={launchSessionEstimate}
          judge={
            <NewSwarmJudgeRow
              projectId={projectId}
              value={judgeConfig}
              onChange={onJudgeConfigChange}
              embedded
            />
          }
          sponsoredConversations={shownSplit?.sponsored ?? 0}
          requestLimits={
            onMcpTrafficChange ? (
              <SwarmMcpTrafficSettings
                value={mcpTraffic}
                onChange={onMcpTrafficChange}
                disabled={launching}
              />
            ) : undefined
          }
          fundingNotice={fundingNotice}
          errorMessage={errorMessage}
          launching={launching}
          launchBlockedReason={launchBlockedReason}
          organizationId={creditOrganizationId}
          launchDisabled={
            !canLaunch ||
            previewSettling ||
            (mcpTraffic !== null && !validSwarmRequestRate(mcpTraffic.rate))
          }
          onBack={onBack}
          onContinue={() =>
            onLaunch({
              rubric: [],
              // Only when picked: an absent judge leaves a reused goal's
              // own judge alone and lets a new goal take the defaults.
              ...(judgeConfig ? { judgeConfig } : {}),
              reusedTargets: activeReusedTargets,
              reusedGrading: [],
              funding: { shownSponsored: shownSplit?.sponsored ?? null },
            })
          }
        />
      </div>
    </div>
  );
}
