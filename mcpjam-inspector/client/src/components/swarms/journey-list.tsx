import type { GoalJudgePolicy } from "@/shared/judge-defaults";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import { SharedSettingsGate } from "@/components/billing/SharedSettingsGate";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Check, ChevronDown, Layers } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import {
  JUDGE_CREDITS_COST_NOTE,
  JUDGE_ORG_PROVIDER_COST_NOTE,
  JudgesSection,
} from "@/components/evals/judges-section";
import { areAllChecksValid } from "@/components/evals/checks-section";
import { JourneyRubricEditor } from "@/components/swarms/journey-rubric-editor";
import { useAvailableModels } from "@/hooks/use-available-models";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import {
  serializeRubricForWire,
  type JourneyCriterion,
} from "@/shared/journey-rubric";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import {
  buildClearToLegacyPayload,
  buildEnvJourneyPayload,
  MAX_ENVIRONMENTS_PER_JOURNEY,
} from "./journey-environments";

// Structural view of the SwarmsTab `Journey` / `HostItem` shapes — kept local so
// this module stays decoupled from the surface component (no import cycle).
export type JourneyListJourney = {
  createdByUserId?: string;
  projectId?: string;
  _id: string;
  personaRefId: string;
  name?: string;
  goal: string;
  hostIds: string[];
  serverAttachmentId?: string | null;
  /** Env-based fan-out (Project Environments). Non-empty ⇒ env-based; the
   * legacy `hostIds` are kept as inactive compat data. */
  environmentIds?: string[] | null;
  config: { sessionsPerTarget: number; maxTurns: number };
  /** Per-journey judge config. Already on the wire from `listJourneysByPersona`;
   * the grading editor reads and edits it. */
  judgeConfig?: GoalJudgeConfig;
  judgePolicy?: GoalJudgePolicy;
  /** Deterministic criteria. `null` from the wire when the journey has none. */
  rubric?: JourneyCriterion[] | null;
};

/**
 * Post-create grading editor: the rubric + judge a journey was created with,
 * editable afterwards.
 *
 * Without this a rubric is write-once — the create forms are the only place it
 * can be authored, so a journey that shipped without criteria could never gain
 * them. Edits apply to FUTURE runs only: every run pins its own
 * `snapshot.rubric` at launch and the runner reads that, never the journey.
 *
 * This surface owns both fields, so it always sends explicit values —
 * `null` to clear, never `[]` (which would persist "graded against nothing").
 */
function JourneyGradingEditor({
  journey,
  projectId,
}: {
  journey: JourneyListJourney;
  projectId: string;
}) {
  const updateJourney = useMutation("journeys:updateJourney" as any);
  const {
    availableModels,
    modelSelectionsSupported,
    requireOrgKeys,
    onManageOrgProviders,
    onAddProvider,
  } = useAvailableModels({ projectId });
  const [open, setOpen] = useState(false);
  const [rubric, setRubric] = useState<JourneyCriterion[]>([]);
  const [judgeConfig, setJudgeConfig] = useState<GoalJudgeConfig | undefined>(
    undefined,
  );
  const [saving, setSaving] = useState(false);

  // Seed ONLY on the closed→open transition — same reason as the environments
  // editor: `journey` is a live subscription, and reseeding mid-edit would
  // discard the user's unsaved criteria.
  const currentRef = useRef({
    rubric: journey.rubric,
    judge: journey.judgeConfig,
  });
  currentRef.current = { rubric: journey.rubric, judge: journey.judgeConfig };
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setRubric(currentRef.current.rubric ?? []);
      setJudgeConfig(currentRef.current.judge);
    }
    wasOpen.current = open;
  }, [open]);

  const criteriaCount = journey.rubric?.length ?? 0;
  const rubricValid = areAllChecksValid(rubric.map((entry) => entry.predicate));

  const save = async () => {
    setSaving(true);
    try {
      await updateJourney({
        journeyRefId: journey._id,
        // Explicit on both fields: this editor is the whole state of the
        // journey's grading, so "the user removed everything" has to reach the
        // backend as a clear, not as an omission it would ignore.
        rubric: rubric.length > 0 ? serializeRubricForWire(rubric) : null,
        judgeConfig: judgeConfig ?? null,
      } as any);
      toast.success("Grading updated — applies to future runs");
      setOpen(false);
    } catch (e) {
      toast.error(getBillingErrorMessage(e, "Failed to update grading"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="journey-grading-trigger"
          className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-px text-[11px] text-foreground/80 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Goal grading"
        >
          <span className="min-w-0 truncate">
            {criteriaCount > 0
              ? `${criteriaCount} ${criteriaCount === 1 ? "evaluator" : "evaluators"}`
              : "Grading"}
          </span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-96 p-3"
        align="start"
        sideOffset={4}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <SharedSettingsGate
          projectId={projectId}
          creatorId={journey.createdByUserId}
          resource="swarm settings"
        >
          <JudgesSection
            policy={journey.judgePolicy}
            chrome="bare"
            value={judgeConfig}
            onChange={setJudgeConfig}
            availableModels={availableModels}
            saveModelSelections={modelSelectionsSupported}
            bareAutoGradeBlurb={`Describe the goal each session should complete. ${
              requireOrgKeys
                ? JUDGE_ORG_PROVIDER_COST_NOTE
                : JUDGE_CREDITS_COST_NOTE
            }`}
            requireOrgKeys={requireOrgKeys}
            onManageOrgProviders={onManageOrgProviders}
            onAddProvider={onAddProvider}
            bareAutoGradeAriaLabel="Auto-grade every session with LLM as Judge"
          />
          <div className="mt-3 border-t border-border/40 pt-3">
            <JourneyRubricEditor value={rubric} onChange={setRubric} />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/40 pt-2">
            <p className="text-[10px] text-muted-foreground">
              Applies to future runs — finished runs keep their launch snapshot.
            </p>
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={saving || !rubricValid}
              onClick={() => void save()}
            >
              Save
            </Button>
          </div>
        </SharedSettingsGate>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Minimal env edit affordance for an ENV-BASED journey (B5): an "Environments"
 * popover with the ordered ≤10 multi-select and a confirm-gated
 * clear-back-to-legacy. Every write sends BOTH `environmentIds` AND compat
 * `hostIds` recomputed from those environments (deduped, in order) in the SAME
 * `journeys:updateJourney` call, so the legacy rollback data can never go
 * stale. Clearing is blocked when no valid compat host resolves.
 */
function JourneyEnvironmentsEditor({
  projectId,
  journey,
  environments,
}: {
  journey: JourneyListJourney;
  environments: ProjectEnvironmentView[];
  projectId: string;
}) {
  const updateJourney = useMutation("journeys:updateJourney" as any);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const current = useMemo(
    () => journey.environmentIds ?? [],
    [journey.environmentIds],
  );
  // Seed ONLY on the closed→open transition. `journey` is a live Convex
  // subscription, so `current` gets a new identity whenever anything on the
  // journey changes (a rollup landing, a new run) — reseeding on every change
  // while the popover is open would wipe the user's unsaved selection
  // mid-edit. `currentRef` keeps the seed value fresh without making the
  // effect depend on it.
  const currentRef = useRef(current);
  currentRef.current = current;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) setDraft(currentRef.current);
    wasOpen.current = open;
  }, [open]);

  // New selections are limited to LIVE environments; a draft id that no longer
  // resolves in the list (archived/retired) renders as a detach-only row so the
  // user can remove it (a saved journey can't target a retired environment).
  const liveEnvironments = useMemo(
    () => environments.filter((e) => !e.archivedAt),
    [environments],
  );
  const orphanDraftIds = useMemo(
    () =>
      draft.filter((id) => !environments.some((e) => e.environmentId === id)),
    [draft, environments],
  );

  const toggle = (environmentId: string) =>
    setDraft((prev) =>
      prev.includes(environmentId)
        ? prev.filter((id) => id !== environmentId)
        : prev.length >= MAX_ENVIRONMENTS_PER_JOURNEY
        ? prev
        : [...prev, environmentId],
    );

  const dirty =
    draft.length !== current.length || draft.some((id, i) => id !== current[i]);

  const save = async () => {
    const payload = buildEnvJourneyPayload(draft, environments);
    if (!payload) {
      toast.error(
        "Pick at least one environment that resolves to a valid client.",
      );
      return;
    }
    setSaving(true);
    try {
      await updateJourney({
        journeyRefId: journey._id,
        environmentIds: payload.environmentIds,
        hostIds: payload.hostIds,
      } as any);
      toast.success("Goal environments updated");
      setOpen(false);
    } catch (e) {
      toast.error(getBillingErrorMessage(e, "Failed to update environments"));
    } finally {
      setSaving(false);
    }
  };

  const clearToLegacy = async () => {
    const payload = buildClearToLegacyPayload(current, environments);
    if (!payload) {
      toast.error(
        "Can't switch to clients: none of this goal's environments " +
          "resolves to a valid client. Select clients manually instead.",
      );
      return;
    }
    if (
      !window.confirm(
        "Switch this goal back to clients? Environment server-group " +
          "overrides and environment skills stop applying; future runs use " +
          "those clients' own defaults.",
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      await updateJourney({
        journeyRefId: journey._id,
        environmentIds: null,
        hostIds: payload.hostIds,
      } as any);
      toast.success("Goal switched back to clients");
      setOpen(false);
    } catch (e) {
      toast.error(getBillingErrorMessage(e, "Failed to update environments"));
    } finally {
      setSaving(false);
    }
  };

  const label =
    current.length === 1
      ? (environments.find((e) => e.environmentId === current[0])?.name ??
        "1 environment")
      : `${current.length} environments`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="journey-environments-trigger"
          className="inline-flex max-w-[200px] items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 py-px text-[11px] text-foreground/80 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Goal environments"
        >
          <Layers className="size-3 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-72 p-2"
        align="start"
        sideOffset={4}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <SharedSettingsGate
          projectId={projectId}
          creatorId={journey.createdByUserId}
          resource="swarm settings"
        >
          <div className="space-y-0.5" role="group" aria-label="Environments">
            <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              Environments
            </p>
            {liveEnvironments.length === 0 && orphanDraftIds.length === 0 ? (
              <p className="px-1 py-1.5 text-xs text-muted-foreground">
                No environments in this project.
              </p>
            ) : (
              <>
                {liveEnvironments.map((env) => {
                  const selected = draft.includes(env.environmentId);
                  const ordinal = draft.indexOf(env.environmentId);
                  const disabled =
                    !selected && draft.length >= MAX_ENVIRONMENTS_PER_JOURNEY;
                  return (
                    <button
                      key={env.environmentId}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      disabled={disabled}
                      onPointerDown={(e) => e.preventDefault()}
                      onClick={() => toggle(env.environmentId)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded py-1.5 pl-2 pr-2 text-left text-sm",
                        "hover:bg-accent hover:text-accent-foreground",
                        selected && "bg-accent/50",
                        disabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <Check
                        className={cn(
                          "size-3.5 shrink-0",
                          selected ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">{env.name}</span>
                      </span>
                      {selected ? (
                        <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">
                          {ordinal + 1}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {orphanDraftIds.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="checkbox"
                    aria-checked
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => toggle(id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded bg-accent/50 py-1.5 pl-2 pr-2 text-left text-sm",
                      "hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <Check className="size-3.5 shrink-0 opacity-100" />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium">Retired environment</span>
                      <span className="ml-1 text-[10px] text-muted-foreground">
                        (unavailable — remove)
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">
                      {draft.indexOf(id) + 1}
                    </span>
                  </button>
                ))}
              </>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/40 pt-2">
            <button
              type="button"
              className="text-[11px] text-muted-foreground hover:text-destructive hover:underline"
              disabled={saving}
              onClick={() => void clearToLegacy()}
            >
              Use clients instead
            </button>
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={saving || !dirty || draft.length === 0}
              onClick={() => void save()}
            >
              Save
            </Button>
          </div>
        </SharedSettingsGate>
      </PopoverContent>
    </Popover>
  );
}
