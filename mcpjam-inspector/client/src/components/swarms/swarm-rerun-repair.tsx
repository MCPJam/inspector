import { useState, type ComponentProps } from "react";
import { ChevronDown } from "lucide-react";
import { SwarmRunDetail } from "./swarm-run-detail";
import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  selectionKey,
  type ModelSelection,
  type RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { Label } from "@mcpjam/design-system/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@mcpjam/design-system/dialog";
import {
  EnvironmentComposer,
  SWARM_COMPOSER_SLOTS,
} from "@/components/environment-composer/environment-composer";
import {
  emptyComposerState,
  stackFromEnvironment,
  type EnvironmentComposerState,
} from "@/components/environment-composer/environment-stack";
import { ComposerResolveError } from "@/components/environment-composer/resolve-stacks";
import { useComposerResolver } from "@/components/environment-composer/use-composer-resolver";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useAvailableModels } from "@/hooks/use-available-models";
import { ModelSelector } from "@/components/chat-v2/chat-input/model-selector";
import { ProviderLogo } from "@/components/chat-v2/chat-input/model/provider-logo";
import { compactModelLabel } from "@/components/chat-v2/shared/model-helpers";
import {
  findModelForStoredChoice,
  storedModelChoice,
} from "@/components/chat-v2/shared/model-selection";
import {
  reasoningEffortOptions,
  reasoningEffortRouteForRow,
} from "@/lib/reasoning-effort-options";
import {
  selectionReasoningEffort,
  withReasoningEffort,
} from "@/lib/reasoning-effort-selection";
import { NewSwarmJudgeRow } from "./new-swarm-judge-row";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import type { PlannedGoal } from "@/shared/swarm-launch";
import type { ModelDefinition } from "@/shared/types";
import type { SwarmRerunRequest } from "./swarm-run-detail";

const CHOOSE_SIMULATED_USER_MODEL = "Choose a simulated user model";
const PERSONA_MODEL_ID = "swarm-rerun-persona-model";
const APPLY_ALL_CHECKBOX_ID = "swarm-rerun-apply-all";

/** Stands in for "no simulated user model chosen" so clicking index 0 is never a no-op. */
const NO_PERSONA_MODEL: ModelDefinition = {
  id: "",
  name: CHOOSE_SIMULATED_USER_MODEL,
  provider: "custom",
  hosted: false,
};

/** A goal whose models need replacing, saved against its run. */
export type RerunGoal = {
  runId: string;
  journeyRefId: string;
  name: string;
  updatedAt: number;
  hostIds: string[];
  serverAttachmentId?: string;
  environmentIds?: string[];
  config: {
    personaModel?: string;
    personaSelection?: RequestedModelSelection;
  };
  judgeConfig?: GoalJudgeConfig;
  problems: Array<{ dependency: string; label: string; reason: string }>;
};

/** A goal of the launch plan, with the config fields the dialog reads. */
type PlannedRerunGoal = Omit<PlannedGoal, "config" | "judgeConfig"> & {
  config: {
    personaModel?: string;
    personaSelection?: RequestedModelSelection;
  };
  judgeConfig?: GoalJudgeConfig;
};

/** The plan Run again launches, so the dialog checks what will launch. */
const planRef = makeFunctionReference<
  "query",
  { projectId: string; source: { kind: "swarmRun"; swarmRunId: string } },
  { goals: PlannedRerunGoal[] }
>("swarmRuns:planSwarmLaunch");
const saveRef = makeFunctionReference<
  "mutation",
  {
    runId: string;
    journeyRefId: string;
    updatedAt: number;
    environmentIds?: string[];
    personaSelection?: ModelSelection;
    judgeConfig?: GoalJudgeConfig;
  },
  string
>("swarmReruns:save");

/**
 * A blocked goal the dialog can repair: a replacement is saved against the
 * goal's run in the swarm run. A goal that never got a run is left to the
 * launch, which refuses it with the reason.
 */
function repairable(goal: PlannedRerunGoal): RerunGoal | null {
  if (goal.modelProblems.length === 0 || !goal.sourceRunId) return null;
  return {
    runId: goal.sourceRunId,
    journeyRefId: goal.goalId,
    name: goal.name,
    updatedAt: goal.updatedAt,
    hostIds: goal.hostIds,
    ...(goal.serverAttachmentId
      ? { serverAttachmentId: goal.serverAttachmentId }
      : {}),
    environmentIds: goal.environmentIds,
    config: goal.config,
    ...(goal.judgeConfig ? { judgeConfig: goal.judgeConfig } : {}),
    problems: goal.modelProblems,
  };
}

function blockedDependencies(goal: RerunGoal) {
  return {
    targetBlocked: goal.problems.some(
      (p) => p.dependency === "target" || p.dependency === "runtime",
    ),
    personaBlocked: goal.problems.some((p) => p.dependency === "persona"),
    judgeBlocked: goal.problems.some((p) => p.dependency === "judge"),
  };
}

function sameSortedIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((id, index) => id === right[index]);
}

/**
 * Identity of a goal's stored model choice for bulk-replacement matching.
 * Uses the selection's source and connection reference when present so two
 * organization connections with the same model id do not collide, while
 * keeping the bare-id fallback for legacy goals with no stored selection.
 */
function blockedModelIdentity(
  modelId: string | undefined,
  selection: RequestedModelSelection | undefined,
): string | null {
  if (selection) {
    if (selection.source === "legacy") {
      return `legacy:${selection.modelId}`;
    }
    return selectionKey(selection);
  }
  return modelId ? `legacy:${modelId}` : null;
}

/**
 * Two goals can share a bulk replacement only when they have the same blocked
 * models, and when targets are blocked, the same prior clients and servers.
 */
export function canShareRerunReplacement(
  source: RerunGoal,
  candidate: RerunGoal,
): boolean {
  const sourceDeps = blockedDependencies(source);
  const candidateDeps = blockedDependencies(candidate);
  if (
    sourceDeps.targetBlocked !== candidateDeps.targetBlocked ||
    sourceDeps.personaBlocked !== candidateDeps.personaBlocked ||
    sourceDeps.judgeBlocked !== candidateDeps.judgeBlocked
  ) {
    return false;
  }
  if (
    sourceDeps.personaBlocked &&
    blockedModelIdentity(
      source.config.personaModel,
      source.config.personaSelection,
    ) !==
      blockedModelIdentity(
        candidate.config.personaModel,
        candidate.config.personaSelection,
      )
  ) {
    return false;
  }
  if (
    sourceDeps.judgeBlocked &&
    blockedModelIdentity(
      source.judgeConfig?.goalCompletion?.judgeModel,
      source.judgeConfig?.goalCompletion?.judgeSelection,
    ) !==
      blockedModelIdentity(
        candidate.judgeConfig?.goalCompletion?.judgeModel,
        candidate.judgeConfig?.goalCompletion?.judgeSelection,
      )
  ) {
    return false;
  }
  if (sourceDeps.targetBlocked) {
    if (!sameSortedIds(source.hostIds, candidate.hostIds)) return false;
    if (
      (source.serverAttachmentId ?? null) !==
      (candidate.serverAttachmentId ?? null)
    ) {
      return false;
    }
    if (
      !sameSortedIds(source.environmentIds ?? [], candidate.environmentIds ?? [])
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Copy only the picked judge model onto a goal so its other judge settings
 * — including its own reasoning effort when the new judge supports it —
 * stay intact instead of inheriting another goal's effort.
 */
export function mergeJudgeModelPick(
  targetJudgeConfig: GoalJudgeConfig | undefined,
  pickedJudgeConfig: GoalJudgeConfig,
  availableModels: readonly ModelDefinition[] = [],
): GoalJudgeConfig {
  const {
    judgeModel: _previousModel,
    judgeSelection: previousSelection,
    ...preservedGoalCompletion
  } = targetJudgeConfig?.goalCompletion ?? {};
  const pickedGoalCompletion = pickedJudgeConfig.goalCompletion;
  const pickedSelection = pickedGoalCompletion?.judgeSelection;
  let nextSelection = pickedSelection;
  if (pickedSelection) {
    const targetEffort = selectionReasoningEffort(previousSelection);
    const pickedRow = findModelForStoredChoice(
      {
        modelId: pickedGoalCompletion?.judgeModel ?? pickedSelection.modelId,
        selection: pickedSelection,
      },
      availableModels,
      undefined,
    );
    const keepsTargetEffort =
      targetEffort !== undefined &&
      pickedRow !== undefined &&
      reasoningEffortOptions(
        pickedRow,
        reasoningEffortRouteForRow(pickedRow),
      ).includes(targetEffort);
    nextSelection = withReasoningEffort(
      pickedSelection,
      keepsTargetEffort ? targetEffort : undefined,
    );
  }
  return {
    ...targetJudgeConfig,
    goalCompletion: {
      ...preservedGoalCompletion,
      ...(pickedGoalCompletion?.judgeModel !== undefined
        ? { judgeModel: pickedGoalCompletion.judgeModel }
        : {}),
      ...(nextSelection !== undefined ? { judgeSelection: nextSelection } : {}),
    },
  };
}

const SAVE_FAILURE_FALLBACK = "Couldn't save replacements. Try again.";

/** Read only a structured message the backend sent in `err.data`, never raw `err.message`. */
function structuredBackendErrorMessage(err: unknown): string | undefined {
  const data = (err as { data?: unknown } | null)?.data;
  if (typeof data === "string" && data) return data;
  if (data && typeof data === "object") {
    const message = (data as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return undefined;
}

function formatGoalFailures(
  failures: Array<{ goalName: string; reason?: string }>,
): string {
  if (failures.length === 1) {
    const { goalName, reason } = failures[0];
    return reason
      ? `Couldn't save ${goalName}. Try saving it again. ${reason}`
      : `Couldn't save ${goalName}. Try saving it again.`;
  }
  const details = failures
    .map(
      (failure) =>
        `${failure.goalName}: ${failure.reason ?? SAVE_FAILURE_FALLBACK}`,
    )
    .join(" ");
  return `Couldn't save ${failures.length} goals. Try saving them again. ${details}`;
}

function formatPartialFailureNotice(
  savedCount: number,
  failures: Array<{ goalName: string; reason?: string }>,
): string {
  const savedLabel = savedCount === 1 ? "1 goal" : `${savedCount} goals`;
  return `Saved ${savedLabel}. ${formatGoalFailures(failures)}`;
}

const repairableGoals = (goals: PlannedRerunGoal[]): RerunGoal[] =>
  goals.map(repairable).filter((goal): goal is RerunGoal => goal !== null);

export function useSwarmRerunRepair(projectId: string | null) {
  const convex = useConvex();
  const [pending, setPending] = useState<{
    goal: RerunGoal;
    matchingGoals: RerunGoal[];
    progress: { current: number; total: number };
    initialNotice: string | null;
    attempt: number;
    finish: (result: { saved: boolean; notice?: string }) => void;
  } | null>(null);
  const prepare = async ({
    swarmRunId,
    journeyRefIds,
  }: Pick<SwarmRerunRequest, "swarmRunId" | "journeyRefIds">): Promise<
    string[] | null
  > => {
    if (!projectId) throw new Error("Choose a project before running again.");
    // A swarm run from before swarm run ids has no runs a plan can name; its
    // launch is planned on the server, which refuses a blocked goal.
    if (!swarmRunId) return journeyRefIds;
    const plan = async () =>
      (
        await convex.query(planRef, {
          projectId,
          source: { kind: "swarmRun", swarmRunId },
        })
      ).goals;
    let goals = await plan();
    let remaining = repairableGoals(goals);
    let totalBlocked = remaining.length;
    let notice: string | null = null;
    let attempt = 0;
    while (remaining.length > 0) {
      const goal = remaining[0];
      const matchingGoals = remaining.filter((candidate) =>
        canShareRerunReplacement(goal, candidate),
      );
      totalBlocked = Math.max(totalBlocked, remaining.length);
      const completedCount = Math.max(0, totalBlocked - remaining.length);
      const current = Math.min(totalBlocked, completedCount + 1);
      attempt += 1;
      const currentAttempt = attempt;
      const currentNotice = notice;
      const result = await new Promise<{ saved: boolean; notice?: string }>(
        (finish) =>
          setPending({
            goal,
            matchingGoals,
            progress: { current, total: totalBlocked },
            initialNotice: currentNotice,
            attempt: currentAttempt,
            finish,
          }),
      );
      setPending(null);
      if (!result.saved) return null;
      notice = result.notice ?? null;
      goals = await plan();
      remaining = repairableGoals(goals);
    }
    return goals.map((goal) => goal.goalId);
  };
  return {
    prepare,
    dialog:
      pending && projectId ? (
        <SwarmRerunRepairDialog
          key={`${pending.goal.journeyRefId}:${pending.attempt}`}
          projectId={projectId}
          goal={pending.goal}
          matchingGoals={pending.matchingGoals}
          progress={pending.progress}
          initialNotice={pending.initialNotice}
          onDone={(saved, notice) => pending.finish({ saved, notice })}
        />
      ) : null,
  };
}

/** Keep the rerun subscription and repair state on the run detail surface. */
export function RepairableSwarmRunDetail(
  props: ComponentProps<typeof SwarmRunDetail>,
) {
  const repair = useSwarmRerunRepair(props.projectId);
  return (
    <>
      {repair.dialog}
      <SwarmRunDetail
        {...props}
        onRunAgain={async (rerun) => {
          const approved = await repair.prepare(rerun);
          if (!approved) return { cancelled: true };
          return props.onRunAgain({ ...rerun, journeyRefIds: approved });
        }}
      />
    </>
  );
}

export function SwarmRerunRepairDialog({
  projectId,
  goal,
  matchingGoals = [goal],
  progress,
  initialNotice = null,
  onDone,
}: {
  projectId: string;
  goal: RerunGoal;
  matchingGoals?: RerunGoal[];
  progress?: { current: number; total: number };
  initialNotice?: string | null;
  onDone: (saved: boolean, notice?: string) => void;
}) {
  const convex = useConvex();
  const environments = useProjectEnvironments(projectId, {
    includeAdhoc: true,
  });
  const resolve = useComposerResolver(projectId, {
    requireServerAttachment: true,
    allowEmptyServerSelection: false,
  });
  const models = useAvailableModels({ projectId });
  const [target, setTarget] = useState<EnvironmentComposerState | null>(null);
  const [personaSelection, setPersonaSelection] = useState<ModelSelection>();
  const [judgeReplacement, setJudgeReplacement] = useState<GoalJudgeConfig>();
  const [applyToMatching, setApplyToMatching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialNotice);
  const { targetBlocked, personaBlocked, judgeBlocked } =
    blockedDependencies(goal);
  const noModelsAvailable =
    models.availableModels.length === 0 && (personaBlocked || judgeBlocked);
  const missingReplacement =
    (targetBlocked && !target) ||
    (personaBlocked && !personaSelection) ||
    (judgeBlocked && !judgeReplacement);
  const selectedPersonaModel = personaSelection
    ? findModelForStoredChoice(
        {
          modelId: personaSelection.modelId,
          selection: personaSelection,
        },
        models.availableModels,
        undefined,
        { exactSelection: true },
      )
    : undefined;
  const personaCurrentModel = selectedPersonaModel ?? NO_PERSONA_MODEL;
  const selectedEnvironment = environments?.find(
    (env) => env.environmentId === goal.environmentIds?.[0],
  );
  const initialTarget: EnvironmentComposerState = {
    ...emptyComposerState(),
    environmentIds: goal.environmentIds ?? [],
    stack: selectedEnvironment
      ? stackFromEnvironment(selectedEnvironment)
      : {
          ...emptyComposerState().stack,
          hostIds: goal.hostIds,
          serverAttachmentId: goal.serverAttachmentId ?? null,
        },
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const resolved =
        targetBlocked && target
          ? await resolve({
              state: target,
              liveEnvironments: environments ?? [],
              max: 10,
            })
          : undefined;
      if (resolved?.skipped.length) {
        setError(
          "Some targets cannot use that model. Choose a model supported by every selected client.",
        );
        return;
      }
      const environmentIds = resolved?.environmentIds;
      const targetsToSave = applyToMatching ? matchingGoals : [goal];
      let savedCount = 0;
      const failures: Array<{ goalName: string; reason?: string }> = [];
      for (const item of targetsToSave) {
        try {
          await convex.mutation(saveRef, {
            runId: item.runId,
            journeyRefId: item.journeyRefId,
            updatedAt: item.updatedAt,
            ...(environmentIds ? { environmentIds } : {}),
            ...(personaBlocked && personaSelection ? { personaSelection } : {}),
            ...(judgeBlocked && judgeReplacement
              ? {
                  judgeConfig: mergeJudgeModelPick(
                    item.judgeConfig,
                    judgeReplacement,
                    models.availableModels,
                  ),
                }
              : {}),
          });
          savedCount += 1;
        } catch (cause) {
          failures.push({
            goalName: item.name,
            reason: structuredBackendErrorMessage(cause),
          });
        }
      }
      if (failures.length === 0) {
        onDone(true);
      } else if (savedCount === 0) {
        setError(
          failures.length === 1
            ? (failures[0].reason ?? SAVE_FAILURE_FALLBACK)
            : formatGoalFailures(failures),
        );
      } else {
        onDone(true, formatPartialFailureNotice(savedCount, failures));
      }
    } catch (cause) {
      setError(
        cause instanceof ComposerResolveError
          ? cause.message
          : (structuredBackendErrorMessage(cause) ?? SAVE_FAILURE_FALLBACK),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onDone(false);
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Choose approved models to run again</DialogTitle>
          <DialogDescription>
            Save replacements for this swarm. Past results and other swarms keep
            their models.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium">{goal.name}</p>
          {progress && progress.total > 1 ? (
            <p className="shrink-0 text-xs text-muted-foreground">
              Goal {progress.current} of {progress.total}
            </p>
          ) : null}
        </div>
        <ul className="space-y-2 text-sm text-muted-foreground">
          {goal.problems.map((problem, index) => (
            <li key={index}>
              <strong>{problem.label}</strong>: {problem.reason}
            </li>
          ))}
        </ul>
        {targetBlocked ? (
          <EnvironmentComposer
            projectId={projectId}
            environments={environments ?? []}
            value={target ?? initialTarget}
            onChange={setTarget}
            slots={SWARM_COMPOSER_SLOTS}
            maxTargets={10}
            disabled={busy || environments === undefined}
            inModal
          />
        ) : null}
        {noModelsAvailable ? (
          models.onManageOrgProviders ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-4 py-3 text-sm">
              <p className="text-muted-foreground">
                No organization models are available. Add a provider in
                Organization AI providers, then run again.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={models.onManageOrgProviders}
              >
                Open organization AI providers
              </Button>
            </div>
          ) : (
            <p className="rounded-lg border border-border bg-muted/20 px-4 py-3 text-sm text-muted-foreground">
              No organization models are available. Ask an organization admin to
              add a provider, then run again.
            </p>
          )
        ) : null}
        {personaBlocked && !noModelsAvailable ? (
          <div className="space-y-2">
            <Label htmlFor={PERSONA_MODEL_ID} className="text-sm font-normal">
              Simulated user model
              {goal.config.personaModel ? ` · ${goal.config.personaModel}` : ""}
            </Label>
            <ModelSelector
              inModal
              onAddProvider={models.onAddProvider}
              requireOrgKeys={models.requireOrgKeys}
              onManageOrgProviders={models.onManageOrgProviders}
              availableModels={models.availableModels}
              // The simulated user's model runs outside the client.
              harnessScope="not-client-run"
              currentModel={personaCurrentModel}
              onModelChange={(model) =>
                setPersonaSelection(
                  storedModelChoice(model, undefined, "persona").selection,
                )
              }
              disabled={busy}
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  id={PERSONA_MODEL_ID}
                  disabled={busy}
                  data-testid={`${PERSONA_MODEL_ID}-trigger`}
                  className="h-8 justify-between gap-2 px-3 text-sm font-normal"
                >
                  {personaCurrentModel === NO_PERSONA_MODEL ? (
                    <span className="min-w-0 truncate text-muted-foreground">
                      {CHOOSE_SIMULATED_USER_MODEL}
                    </span>
                  ) : (
                    <>
                      <ProviderLogo
                        provider={personaCurrentModel.provider}
                        customProviderName={
                          personaCurrentModel.customProviderName
                        }
                      />
                      <span className="min-w-0 truncate">
                        {compactModelLabel(personaCurrentModel.name)}
                      </span>
                    </>
                  )}
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </Button>
              }
            />
          </div>
        ) : null}
        {judgeBlocked && !noModelsAvailable ? (
          <NewSwarmJudgeRow
            inModal
            projectId={projectId}
            value={judgeReplacement ?? goal.judgeConfig}
            onChange={setJudgeReplacement}
          />
        ) : null}
        {matchingGoals.length > 1 && !noModelsAvailable ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id={APPLY_ALL_CHECKBOX_ID}
              checked={applyToMatching}
              disabled={busy}
              onCheckedChange={(checked) => setApplyToMatching(checked === true)}
            />
            <Label
              htmlFor={APPLY_ALL_CHECKBOX_ID}
              className="text-sm font-normal text-foreground"
            >
              Apply these choices to all {matchingGoals.length} goals with the
              same blocked models
            </Label>
          </div>
        ) : null}
        {!noModelsAvailable && missingReplacement ? (
          <p className="text-xs text-muted-foreground">
            Choose a replacement for each blocked model to continue.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onDone(false)}
          >
            Cancel
          </Button>
          <Button disabled={busy || missingReplacement} onClick={() => void save()}>
            {busy ? "Saving…" : "Save replacements"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
