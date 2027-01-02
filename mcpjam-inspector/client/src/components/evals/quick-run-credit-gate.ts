import type { ModelSelection } from "@mcpjam/sdk/browser";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { useEnvironmentResolutions } from "../evaluate/suite-run-preflight";
import type { PreflightSelection } from "../evaluate/suite-run-preflight-org-keys";
import {
  environmentRunSelection,
  plannedTargetSelections,
  quickRunClientIds,
  type QuickRunTargetPlan,
} from "./environment-quick-run";

/**
 * Each client's saved model selection, for the suite environments that
 * inherit it. The client list lacks it, and only that selection tells an
 * organization model from MCPJam's of the same id. The suite preflight
 * resolves it the same way.
 */
export function useClientModelSelections(
  projectId: string | null,
  environmentIds: readonly string[] | undefined,
  enabled: boolean,
) {
  const isUserReady = useDbUserReady();
  return useEnvironmentResolutions(
    projectId ?? "",
    environmentIds ?? [],
    enabled && isUserReady && shouldQueryProjectId(projectId),
  ).hostModelSelections;
}

/** A model a launch would run, as `allModelsOutOfCredits` reads it. */
interface RunModel {
  provider: string;
  model: string;
  selection?: ModelSelection | PreflightSelection;
  selectionKnown?: boolean;
}

/** The models Quick Run and Retry would launch, for their credit gates. */
export function quickRunCreditModels({
  attached,
  clientSelections,
  clientId,
  planTargets,
  parseModelValue,
  savedCaseEntries,
}: {
  /** The suite's environments; absent when it does not run on any. */
  attached: readonly ProjectEnvironmentView[] | null | undefined;
  clientSelections?: Readonly<Record<string, PreflightSelection>>;
  /** The client picked for Quick Run; the suite's first when none is. */
  clientId: string | null | undefined;
  /** The environments Quick Run would launch. */
  planTargets: (
    attached: readonly ProjectEnvironmentView[],
    clientId: string,
    values: readonly string[],
  ) => QuickRunTargetPlan[];
  parseModelValue: (value: string) => { provider: string; model: string };
  savedCaseEntries: (value: string) => RunModel[];
}) {
  // A planned environment's model, with its selection or (null) a client's that
  // is still unresolved, which no gate can judge.
  const plannedEntry = (
    value: string,
    selection: ModelSelection | PreflightSelection | null,
  ): RunModel => ({
    ...parseModelValue(value),
    ...(selection ? { selection } : { selectionKnown: false }),
  });
  const named = (entries: RunModel[]) =>
    entries.filter((entry) => Boolean(entry.provider) && Boolean(entry.model));

  /**
   * The saved entries a pick launches, selections included: an organization
   * entry saved under the hosted model's canonical id reads back as the hosted
   * row's value, and only its selection says it spends no credits. An
   * environment suite runs the selection of the environment it plans, so that
   * selection wins over the case's when the plan knows it.
   */
  const forRun = (values: readonly string[]): RunModel[] => {
    const client = attached && (clientId ?? quickRunClientIds(attached)[0]);
    const planned =
      attached && client
        ? plannedTargetSelections(
            planTargets(attached, client, values),
            attached,
            clientSelections,
          )
        : undefined;
    return named(
      values.flatMap((value) => {
        const selection = planned?.get(value);
        return selection !== undefined
          ? [plannedEntry(value, selection)]
          : savedCaseEntries(value);
      }),
    );
  };

  /**
   * A retry reruns its historical environment, so its gate reads that
   * environment's selection (its client's, when it inherits the client's
   * model) instead of planning against the current picks.
   */
  const forRetry = (
    value: string,
    environmentId: string | null,
  ): RunModel[] => {
    if (!environmentId) return forRun([value]);
    const environment = attached?.find(
      (candidate) => candidate.environmentId === environmentId,
    );
    const selection = environment
      ? environmentRunSelection(environment, clientSelections)
      : undefined;
    if (selection !== undefined) return [plannedEntry(value, selection)];
    // An environment's bare model id without a selection is resolved by the
    // backend's legacy model lookup, which can fund it as hosted whatever
    // connection the case saved.
    if (environment?.modelId) {
      return [{ ...parseModelValue(value), model: environment.modelId }];
    }
    return named(savedCaseEntries(value));
  };

  return { forRun, forRetry };
}
