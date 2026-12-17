import { useState, type ComponentProps } from "react";
import { SwarmRunDetail } from "./swarm-run-detail";
import { backendErrorMessage } from "./swarm-target-materialize";
import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { ModelSelection } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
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
import { useComposerResolver } from "@/components/environment-composer/use-composer-resolver";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useAvailableModels } from "@/hooks/use-available-models";
import { ModelSelector } from "@/components/chat-v2/chat-input/model-selector";
import {
  findModelForStoredChoice,
  storedModelChoice,
} from "@/components/chat-v2/shared/model-selection";
import { NewSwarmJudgeRow } from "./new-swarm-judge-row";
import type { GoalJudgeConfig } from "@/components/shared/session-quality/judge-config";
import type { PlannedGoal } from "@/shared/swarm-launch";
import type { SwarmRerunRequest } from "./swarm-run-detail";

/** A goal whose models need replacing, saved against its run. */
export type RerunGoal = {
  runId: string;
  journeyRefId: string;
  name: string;
  updatedAt: number;
  hostIds: string[];
  serverAttachmentId?: string;
  environmentIds?: string[];
  config: { personaModel?: string };
  judgeConfig?: GoalJudgeConfig;
  problems: Array<{ dependency: string; label: string; reason: string }>;
};

/** A goal of the launch plan, with the config fields the dialog reads. */
type PlannedRerunGoal = Omit<PlannedGoal, "config" | "judgeConfig"> & {
  config: { personaModel?: string };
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

const firstRepairable = (goals: PlannedRerunGoal[]) =>
  goals.map(repairable).find((goal) => goal !== null) ?? null;

export function useSwarmRerunRepair(projectId: string | null) {
  const convex = useConvex();
  const [pending, setPending] = useState<{
    goal: RerunGoal;
    finish: (saved: boolean) => void;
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
    let blocked = firstRepairable(goals);
    while (blocked) {
      const goal = blocked;
      const saved = await new Promise<boolean>((finish) =>
        setPending({ goal, finish }),
      );
      setPending(null);
      if (!saved) return null;
      goals = await plan();
      blocked = firstRepairable(goals);
    }
    return goals.map((goal) => goal.goalId);
  };
  return {
    prepare,
    dialog:
      pending && projectId ? (
        <SwarmRerunRepairDialog
          key={pending.goal.journeyRefId}
          projectId={projectId}
          goal={pending.goal}
          onDone={pending.finish}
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
  onDone,
}: {
  projectId: string;
  goal: RerunGoal;
  onDone: (saved: boolean) => void;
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
  const [judgeConfig, setJudgeConfig] = useState(goal.judgeConfig);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targetBlocked = goal.problems.some(
    (p) => p.dependency === "target" || p.dependency === "runtime",
  );
  const personaBlocked = goal.problems.some((p) => p.dependency === "persona");
  const judgeBlocked = goal.problems.some((p) => p.dependency === "judge");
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
      if (resolved?.skipped.length)
        throw new Error(
          "Some targets cannot use that model. Choose a model supported by every selected client.",
        );
      const environmentIds = resolved?.environmentIds;
      await convex.mutation(saveRef, {
        runId: goal.runId,
        journeyRefId: goal.journeyRefId,
        updatedAt: goal.updatedAt,
        ...(environmentIds ? { environmentIds } : {}),
        ...(personaSelection ? { personaSelection } : {}),
        ...(judgeBlocked && judgeConfig ? { judgeConfig } : {}),
      });
      onDone(true);
    } catch (cause) {
      setError(
        backendErrorMessage(cause) ??
          "Could not save replacements. Try again.",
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
        <p className="text-sm font-medium">{goal.name}</p>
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
        {personaBlocked && models.availableModels.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm">
              Simulated user model
              {goal.config.personaModel ? ` · ${goal.config.personaModel}` : ""}
            </p>
            <ModelSelector
              inModal
              onAddProvider={models.onAddProvider}
              requireOrgKeys={models.requireOrgKeys}
              onManageOrgProviders={models.onManageOrgProviders}
              availableModels={models.availableModels}
              // The simulated user's model runs outside the client.
              harnessScope="not-client-run"
              currentModel={
                findModelForStoredChoice(
                  {
                    modelId: personaSelection?.modelId ?? "",
                    selection: personaSelection,
                  },
                  models.availableModels,
                  undefined,
                  { exactSelection: true },
                ) ?? models.availableModels[0]
              }
              onModelChange={(model) =>
                setPersonaSelection(
                  storedModelChoice(model, undefined, "persona").selection,
                )
              }
              disabled={busy}
            />
          </div>
        ) : null}
        {personaBlocked && models.availableModels.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No organization models are available. Ask an organization admin to
            add a provider.
          </p>
        ) : null}
        {judgeBlocked ? (
          <NewSwarmJudgeRow
            inModal
            projectId={projectId}
            value={judgeConfig}
            onChange={setJudgeConfig}
          />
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
          <Button
            disabled={
              busy ||
              (targetBlocked && !target) ||
              (personaBlocked && !personaSelection)
            }
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save replacements"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
