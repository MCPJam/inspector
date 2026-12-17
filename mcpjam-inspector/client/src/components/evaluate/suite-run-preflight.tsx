import { effectiveHarnessId } from "@/shared/harness-descriptors";
import { useMemo } from "react";
import { useConvexAuth, useQueries } from "convex/react";
import { useOptionalSharedAppState } from "@/state/app-state-context";
import { findProjectByAnyId } from "@/state/app-types";
import { useServerActionsOptional } from "@/state/server-actions-context";
import { shouldQueryProjectId, useProjectServers } from "@/hooks/useProjects";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { useHostList } from "@/hooks/useClients";
import { useAvailableModels } from "@/hooks/use-available-models";
import { orgSelectionTarget, selectableOrgEvalModelRows } from "@/lib/org-keys-model-target";
import {
  loadedOrgModelConfig,
  useHostedOrgModelConfig,
} from "@/hooks/use-hosted-org-model-config";
import { orgRequiresOwnKeys } from "@/shared/org-ai-key-policy";
import {
  CHOOSE_ORG_JUDGE_MODEL,
  ORG_JUDGE_PROVIDER_SETUP_REQUIRED,
  ORG_PROVIDER_SETUP_REQUIRED,
  orgConfigProblemsOf,
  hostsForPreflight,
  type OrgConfigProblem,
  type PreflightHost,
  preflightJudgeOf,
  type PreflightJudge,
  type PreflightModel,
  type PreflightOrgConfig,
  type PreflightSelection,
} from "./suite-run-preflight-org-keys";
import { useOrgHarnessKeys } from "./use-org-harness-keys";
import { caseJudgeInput } from "@/lib/evals/case-judge-input";
import { caseStepsForRun } from "@/lib/evals/case-run-steps";
import {
  runServerNames,
  useSuiteAccountPreflight,
  type AccountPreflight,
} from "./suite-run-account-preflight";
import { useOrgModelsHandoff } from "@/hooks/use-org-models-handoff";
import { convexErrMessage } from "@/lib/convex-error";
import { getMcpServerDisplayName } from "@/lib/mcp-server-display-name";
import {
  classifyModelIdProvider,
  isVendorAccountModel,
} from "@/shared/model-provider";
import { isMCPJamProvidedModel } from "@/shared/types";
import {
  allModelsOutOfCredits,
  judgeModelOptions,
  OUT_OF_CREDITS_MODEL_REASON,
} from "@/components/chat-v2/shared/available-models";
import { getEffectiveSuiteServers } from "../evals/helpers";
import { normalizeSuiteServerRefs } from "../evals/use-eval-handlers";
import type { EvalCase, EvalSuite } from "../evals/types";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import type { EnsureServersReadyResult } from "@/hooks/use-server-state";
import { onlyModelFreeCases } from "@/lib/evals/case-run-steps";

export type RunPreflight = {
  /** Servers the browser has not connected: Start still tries to connect them. */
  disconnected: string[];
  /** Servers the project no longer has: the run cannot start. */
  removed: string[];
  /** The backend's own launch refusals (`ENV_*`): the run cannot start. */
  refused: string[];
  /** Each refusal by the environment that answered it. */
  refusalByEnvironment?: Readonly<Record<string, string>>;
  /** Org provider keys a run model needs that the org has not enabled. */
  disabledProviders: string[];
  /**
   * While the organization requires its own provider keys: each required AI
   * dependency that cannot run on its providers (an MCPJam-provided or
   * personal target model, a hosted judge, a judge nobody chose, a harness
   * client's model that is not an organization model on the harness's own
   * vendor, a Cursor client without a ready org key). With or without the
   * policy, an Azure model saved without a deployment. The run cannot start;
   * the backend refuses the same launch.
   * Absent when there are none.
   */
  orgConfigProblems?: OrgConfigProblem[];
  orgModelsLoading?: boolean;
} & AccountPreflight;

export type RunPreflightState = RunPreflight & {
  judgeRequirement?: {
    input: NonNullable<ReturnType<typeof caseJudgeInput>>;
    caseTitle: string;
    skipsCaseGrading?: boolean;
  };
  /** Every model the launch runs is out of MCPJam credits: why it cannot start. */
  outOfCreditsReason?: string | null;
  /** The same answer for only the environments picked in the sheet. */
  outOfCreditsReasonForEnvironments?: (
    environmentIds: readonly string[],
  ) => string | null;
  /** Organization-key problems for only the environments picked in the sheet. */
  orgConfigProblemsForEnvironments?: (
    environmentIds: readonly string[],
  ) => OrgConfigProblem[];
  serverName: (ref: string) => string;
  serverConnection?: (name: string) => {
    connected: boolean;
    serverId?: string;
  } | undefined;
  connect?: (ref: string, options?: { reconnect: boolean }) => Promise<string | null>;
  manageModels?: () => void;
};

// The policy's checks live in `./suite-run-preflight-org-keys`; these stay
// importable from here.
export { CHOOSE_ORG_JUDGE_MODEL, preflightJudgeOf };
export type { PreflightJudge };

/** What a run would fail on, judged only from what the browser already knows. */
export function runPreflight(input: {
  serverRefs: readonly string[];
  servers: Readonly<Record<string, { connectionStatus?: string }>>;
  /** Absent while loading or outside a project: nothing reads as removed. */
  projectServers?: readonly { _id: string; name: string }[];
  models: readonly PreflightModel[];
  availableModelIds?: readonly string[];
  /** The loaded model picker offers no selectable organization model. */
  noOrgModels?: boolean;
  modelPickerCanReplace?: boolean;
  judgePickerCanReplace?: boolean;
  /** Absent while loading: no provider reads as disabled. */
  orgConfig?: PreflightOrgConfig;
  /** The suite's judge, when grading is required for this launch. */
  judge?: PreflightJudge;
  refused?: readonly string[];
  refusalByEnvironment?: Readonly<Record<string, string>>;
  /**
   * Skip a server neither the browser nor the project lists. An environment's
   * resolution includes its pinned plugins' servers, which the project's list
   * leaves out; the backend already refuses a server that is really gone.
   */
  knownOnly?: boolean;
}): RunPreflight {
  const disconnected: string[] = [];
  const removed: string[] = [];
  for (const ref of new Set(input.serverRefs)) {
    if (input.servers[ref]?.connectionStatus === "connected") continue;
    const known =
      Boolean(input.servers[ref]) ||
      Boolean(
        input.projectServers?.some(
          (server) => server._id === ref || server.name === ref,
        ),
      );
    if (!known && input.knownOnly) continue;
    const gone = !known && input.projectServers !== undefined;
    (gone ? removed : disconnected).push(ref);
  }
  const orgConfig = input.orgConfig;
  if (orgConfig && orgRequiresOwnKeys(orgConfig)) {
    // Under the policy the organization's own connections are the only
    // source; "is the provider enabled" is subsumed by these problems.
    const problems = orgConfigProblemsOf(
      orgConfig,
      input.models,
      input.judge,
      input,
    );
    return {
      disconnected,
      removed,
      refused: [...(input.refused ?? [])],
      ...(input.refusalByEnvironment
        ? { refusalByEnvironment: input.refusalByEnvironment }
        : {}),
      disabledProviders: [],
      ...(problems.length > 0 ? { orgConfigProblems: problems } : {}),
    };
  }
  const disabledProviders = new Set<string>();
  for (const { model, provider } of input.orgConfig ? input.models : []) {
    if (
      !provider ||
      provider === "none" ||
      isVendorAccountModel(model) ||
      isMCPJamProvidedModel(model, provider) ||
      input.availableModelIds?.includes(model)
    )
      continue;
    if (
      !input.orgConfig!.providers.some(
        (row) => row.providerKey === provider && row.enabled,
      )
    )
      disabledProviders.add(provider);
  }
  const problems = orgConfigProblemsOf(orgConfig, input.models, input.judge);
  return {
    disconnected,
    removed,
    refused: [...(input.refused ?? [])],
    ...(input.refusalByEnvironment
      ? { refusalByEnvironment: input.refusalByEnvironment }
      : {}),
    disabledProviders: [...disabledProviders],
    ...(problems.length > 0 ? { orgConfigProblems: problems } : {}),
  };
}

type PreflightEnvironment = Pick<
  ProjectEnvironmentView,
  "environmentId" | "hostId" | "modelId"
> & {
  /** The saved selection behind the environment's model override. */
  modelSelection?: PreflightSelection | null;
};

type PreflightTarget = {
  hostId: string;
  modelId?: string;
  /** The saved selection behind `modelId` (an org pick names its connection). */
  modelSelection?: PreflightSelection | null;
};

/**
 * `selection` when it was saved for `model` (or names no model), else
 * `undefined`: a selection is never carried onto another model.
 */
function selectionForModel(
  selection: PreflightSelection | null | undefined,
  model: string,
): PreflightSelection | undefined {
  if (!selection) return undefined;
  return !selection.modelId || selection.modelId === model
    ? selection
    : undefined;
}

/** The servers and models a launch of this suite would need. */
export function preflightTargets({
  suite,
  cases,
  environments,
  hosts,
  environmentServerRefs,
  targets,
  serverRefs,
}: {
  suite: EvalSuite;
  cases: readonly EvalCase[];
  environments: readonly PreflightEnvironment[];
  /** A client's model, resolved selection and harness. */
  hosts: readonly PreflightHost[];
  environmentServerRefs: readonly string[];
  /** The client/model cells the run will launch; else the attached ones. */
  targets?: readonly PreflightTarget[];
  /** The servers those cells run on, when the sheet picks them (a group). */
  serverRefs?: readonly string[];
}): { serverRefs: string[]; models: PreflightModel[] } {
  const environmentIds = suite.environmentIds ?? [];
  const modelFree = onlyModelFreeCases(cases);
  // Without planned cells, a suite without environments keeps its own launch:
  // an SDK suite's servers and models are what its CI ran, a legacy suite's
  // are its own.
  if (!targets && !environmentIds.length && suite.source === "sdk")
    return { serverRefs: [], models: [] };
  if (!targets && !environmentIds.length)
    return {
      serverRefs: normalizeSuiteServerRefs(getEffectiveSuiteServers(suite)),
      models: modelFree ? [] : cases.flatMap((item) => item.models ?? []),
    };
  const resolvedServerRefs = [...(serverRefs ?? environmentServerRefs)];
  if (modelFree) return { serverRefs: resolvedServerRefs, models: [] };
  // A cell runs its own model, else its client's, each with the selection
  // saved for it: an organization model and MCPJam's model of the same id are
  // told apart only by that selection.
  const cells: readonly PreflightTarget[] =
    targets ??
    environmentIds.flatMap((id) => {
      const environment = environments.find(
        (item) => item.environmentId === id,
      );
      return environment
        ? [
            {
              hostId: environment.hostId,
              modelId: environment.modelId,
              ...(environment.modelSelection
                ? { modelSelection: environment.modelSelection }
                : {}),
            },
          ]
        : [];
    });
  const models = cells.flatMap((cell): PreflightModel[] => {
    const client = hosts.find((item) => item.hostId === cell.hostId);
    const host = cell.modelId ? undefined : client;
    const model = cell.modelId || host?.modelId;
    const provider = model ? classifyModelIdProvider(model) : null;
    if (!model || !provider) return [];
    const selection = selectionForModel(
      cell.modelId ? cell.modelSelection : host?.modelSelection,
      model,
    );
    const harness = effectiveHarnessId(client);
    return [
      {
        model,
        provider: provider.provider,
        ...(selection ? { selection } : {}),
        ...(host?.selectionKnown === false ? { selectionKnown: false } : {}),
        ...(harness ? { harness } : {}),
      },
    ];
  });
  return { serverRefs: resolvedServerRefs, models };
}

/**
 * Refusals that depend on where the run executes. The run route picks a local
 * or hosted venue server-side, and the browser resolves as hosted, so these
 * may not apply to the real launch.
 */
const VENUE_DEPENDENT_REFUSALS = new Set([
  "ENV_LOCAL_SERVERS_REQUIRED",
  "ENV_PLUGIN_COMPONENT_UNSUPPORTED",
]);

/**
 * About an environment's own client and model. A new cell that only copies an
 * environment's setup brings its own, so these don't apply to it.
 */
const CLIENT_AND_MODEL_REFUSALS = new Set([
  "ENV_HOST_MISSING",
  "ENV_MODEL_REQUIRED",
]);

/**
 * Each environment's launch resolution: the servers its run would connect,
 * and the `ENV_*` refusals the launch itself would answer with. Any other
 * failure is left to the run route to report.
 */
export function readEnvironmentResolutions(
  results: Readonly<Record<string, unknown>>,
  /** Environments the run only copies a setup from, never launches. */
  templateOnly: ReadonlySet<string> = new Set(),
): {
  serverRefs: string[];
  refusals: string[];
  refusalByEnvironment: Record<string, string>;
  /**
   * Each client's saved model selection, from environments that inherit the
   * client's model. Absent when none does.
   */
  hostModelSelections?: Record<string, PreflightSelection>;
} {
  const serverRefs: string[] = [];
  const refusals = new Set<string>();
  const refusalByEnvironment: Record<string, string> = {};
  const hostModelSelections: Record<string, PreflightSelection> = {};
  for (const [environmentId, resolved] of Object.entries(results)) {
    if (resolved instanceof Error) {
      const code = (resolved as { data?: { code?: unknown } }).data?.code;
      if (
        typeof code === "string" &&
        code.startsWith("ENV_") &&
        !VENUE_DEPENDENT_REFUSALS.has(code) &&
        !(
          templateOnly.has(environmentId) && CLIENT_AND_MODEL_REFUSALS.has(code)
        )
      )
        refusals.add(
          (refusalByEnvironment[environmentId] = convexErrMessage(
            resolved,
            resolved.message,
          )),
        );
      else if (typeof code !== "string" || !code.startsWith("ENV_"))
        console.warn(
          "[Set up run] Could not preflight an environment; the launch will check it.",
          resolved,
        );
      continue;
    }
    const resolution = resolved as
      | {
          servers?: unknown;
          hostId?: unknown;
          modelSource?: unknown;
          effectiveModelId?: unknown;
          effectiveModelSelection?: unknown;
        }
      | undefined;
    const servers = resolution?.servers;
    if (Array.isArray(servers))
      for (const server of servers as Array<{
        serverId: string;
        name?: string;
      }>)
        serverRefs.push(server.name?.trim() || server.serverId);
    // An environment that inherits its client's model resolves the client's
    // saved selection, which the client list does not carry.
    const selection = resolution?.effectiveModelSelection as
      PreflightSelection | null | undefined;
    if (
      resolution?.modelSource === "host" &&
      typeof resolution.hostId === "string" &&
      typeof resolution.effectiveModelId === "string" &&
      Object.hasOwn(resolution, "effectiveModelSelection")
    )
      hostModelSelections[resolution.hostId] =
        selection &&
        typeof selection === "object" &&
        selection.modelId === resolution.effectiveModelId
          ? selection
          : { modelId: resolution.effectiveModelId, source: "legacy" };
  }
  return {
    serverRefs,
    refusals: [...refusals],
    refusalByEnvironment,
    ...(Object.keys(hostModelSelections).length > 0
      ? { hostModelSelections }
      : {}),
  };
}

export function useEnvironmentResolutions(
  projectId: string,
  environmentIds: readonly string[],
  enabled = true,
  templateOnly: readonly string[] = [],
) {
  // Convex resubscribes whenever this object changes identity, and every
  // resubscribe re-renders, so it is rebuilt only when its inputs change.
  const key = environmentIds.join(",");
  const queries = useMemo(
    () =>
      Object.fromEntries(
        (enabled && key ? key.split(",") : []).map((environmentId) => [
          environmentId,
          {
            query: "projectEnvironments:resolveEnvironmentForLaunch" as any,
            // The rule the run route resolves with. Only arguments every
            // backend accepts: an unknown one fails validation, and the
            // preflight would go quiet.
            args: {
              projectId,
              environmentId,
              serverSource: "environment_only",
            },
          },
        ]),
      ),
    [projectId, key, enabled],
  );
  return readEnvironmentResolutions(useQueries(queries), new Set(templateOnly));
}

export function useSuiteRunPreflight({
  projectId,
  suite,
  cases,
  environments = [],
  planned,
  editableModels,
  hostSelections,
}: {
  projectId: string;
  suite: EvalSuite;
  cases: readonly EvalCase[];
  environments?: readonly PreflightEnvironment[];
  editableModels?: boolean;
  hostSelections?: Readonly<Record<string, PreflightSelection>>;
  /** What the sheet will launch, when it plans cells of its own. */
  planned?: {
    environmentIds: readonly string[];
    templateOnlyIds: readonly string[];
    targets: readonly PreflightTarget[];
    /** The servers the cells run on, when the sheet picks them. */
    serverRefs?: readonly string[];
  };
}): RunPreflightState {
  const appState = useOptionalSharedAppState();
  const actions = useServerActionsOptional();
  const { isAuthenticated } = useConvexAuth();
  const isUserReady = useDbUserReady();
  const organizationId =
    findProjectByAnyId(appState?.projects ?? {}, projectId)?.organizationId ??
    null;
  const { servers: projectServers } = useProjectServers({
    projectId,
    isAuthenticated,
  });
  const { hosts } = useHostList({ isAuthenticated, projectId });
  const {
    availableModels,
    modelSelectionsSupported,
    outOfCreditsReason,
    pending: modelsPending,
  } = useAvailableModels({
    projectId,
    harnessTargets: hosts.map((host) => ({ harnessId: effectiveHarnessId(host) ?? "" })),
  });
  const orgConfig = useHostedOrgModelConfig({ projectId, organizationId });
  const harnessKeys = useOrgHarnessKeys(projectId, orgConfig, hosts);
  const accounts = useSuiteAccountPreflight({ suite, projectServers, planned });
  const manageModels = useOrgModelsHandoff(organizationId);
  const environment = useEnvironmentResolutions(
    projectId,
    planned?.environmentIds ?? suite.environmentIds ?? [],
    // The gate `useProjectServers` reads with: a signed-out browser or a
    // placeholder project id would only collect validator errors.
    isAuthenticated && isUserReady && shouldQueryProjectId(projectId),
    planned?.templateOnlyIds,
  );
  // Each client with the saved selection its environments resolved, so an
  // organization model and MCPJam's model of the same id are told apart.
  const hostsWithSelections = hostsForPreflight(
    hosts,
    { ...environment.hostModelSelections, ...hostSelections },
  );
  const targets = preflightTargets({
    suite,
    cases,
    environments,
    hosts: hostsWithSelections,
    environmentServerRefs: environment.serverRefs,
    targets: planned?.targets,
    serverRefs: planned?.serverRefs,
  });
  const loadedOrgConfig = loadedOrgModelConfig(orgConfig);
  const requiresOrgKeys = Boolean(loadedOrgConfig && orgRequiresOwnKeys(loadedOrgConfig));
  const orgModelsLoading = requiresOrgKeys && modelsPending === true;
  const visibleOrgConfig = !orgModelsLoading && loadedOrgConfig ? {
    ...loadedOrgConfig,
    harnessKeys,
  } : undefined;
  const suiteJudge = preflightJudgeOf(suite);
  let judgeRequirement: RunPreflightState["judgeRequirement"];
  if (suiteJudge) {
    for (const testCase of cases) {
      const input = caseJudgeInput(suite, testCase, caseStepsForRun(testCase));
      if (!input) continue;
      judgeRequirement = {
        input,
        caseTitle: testCase.title?.trim() || "Untitled test case",
        skipsCaseGrading:
          testCase.judgeConfigOverride?.goalCompletion?.enabled === false,
      };
      break;
    }
  }
  const judge = judgeRequirement ? suiteJudge : undefined;
  const targetAvailable = requiresOrgKeys &&
    selectableOrgEvalModelRows(availableModels).some((row) =>
      orgSelectionTarget(row, "evalTarget"),
    );
  const judgePickerCanReplace = requiresOrgKeys &&
    judgeModelOptions(availableModels, {
      currentModelId: "",
      managedDefaultModelId: "",
      requireOrgKeys: true,
      selectionsSupported: modelSelectionsSupported,
    }).models.some((row) => !row.disabled);
  const noOrgModels = requiresOrgKeys && !targetAvailable;
  const preflight = runPreflight({
    ...targets,
    refused: environment.refusals,
    refusalByEnvironment: environment.refusalByEnvironment,
    servers: appState?.servers ?? {},
    projectServers,
    knownOnly: Boolean(planned ?? suite.environmentIds?.length),
    availableModelIds: availableModels.map((model) => String(model.id)),
    noOrgModels,
    modelPickerCanReplace: editableModels === true && targetAvailable,
    judgePickerCanReplace,
    // Pending reads as loading: nothing is judged before the policy is known.
    orgConfig: visibleOrgConfig,
    judge,
  });
  // The models are locked in `availableModels` only while the org is out.
  const creditsReasonFor = (models: typeof targets.models) =>
    allModelsOutOfCredits(models, availableModels)
      ? (outOfCreditsReason ?? OUT_OF_CREDITS_MODEL_REASON)
      : null;
  const modelsForEnvironments = (environmentIds: readonly string[]) =>
    preflightTargets({
      suite: { ...suite, environmentIds: [...environmentIds] },
      cases,
      environments,
      hosts: hostsWithSelections,
      environmentServerRefs: [],
    }).models;
  // An environment run connects the servers its environments resolve, not the
  // ones its CI reported.
  const environmentServerNames =
    (planned?.environmentIds ?? suite.environmentIds ?? []).length &&
    !planned?.serverRefs
      ? { serverNames: runServerNames(environment.serverRefs, projectServers) }
      : {};
  return {
    ...preflight,
    judgeRequirement,
    orgModelsLoading,
    ...accounts,
    ...environmentServerNames,
    outOfCreditsReason: creditsReasonFor(targets.models),
    // Planned cells are already what launches; otherwise the sheet picks
    // environments, and only theirs count.
    ...(planned
      ? {}
      : {
          outOfCreditsReasonForEnvironments: (environmentIds) =>
            creditsReasonFor(modelsForEnvironments(environmentIds)),
          orgConfigProblemsForEnvironments: (environmentIds) =>
            orgConfigProblemsOf(
              visibleOrgConfig,
              modelsForEnvironments(environmentIds),
              judge,
              { noOrgModels, judgePickerCanReplace },
            ),
        }),
    serverName: (ref) =>
      getMcpServerDisplayName(ref, { remoteServers: projectServers }),
    serverConnection: (name) => {
      const saved = projectServers?.find((server) => server.name === name);
      const runtime = appState?.servers[name];
      if (!runtime && !saved) return undefined;
      return {
        connected: runtime?.connectionStatus === "connected",
        serverId: saved?._id,
      };
    },
    ...(actions
      ? {
          connect: async (ref: string, options?: { reconnect: boolean }) => {
            const name = getMcpServerDisplayName(ref, {
              remoteServers: projectServers,
            });
            if (options?.reconnect) {
              await actions.reconnectServer(name);
              return null;
            }
            return connectOutcome(
              name,
              await actions.ensureServersReady([ref], {
                allowInteractiveOAuthFlow: true,
              }),
            );
          },
        }
      : {}),
    ...(manageModels ? { manageModels } : {}),
  };
}

/**
 * An environment suite's refusals, organization-key checks and credits gate, kept only for the
 * environments selected.
 */
export function scopePreflightToEnvironments<
  T extends RunPreflight &
    Pick<
      RunPreflightState,
      "outOfCreditsReasonForEnvironments" | "orgConfigProblemsForEnvironments"
    >,
>(preflight: T, selectedEnvironmentIds: readonly string[]): T {
  const credits = preflight.outOfCreditsReasonForEnvironments
    ? {
        outOfCreditsReason: preflight.outOfCreditsReasonForEnvironments(
          selectedEnvironmentIds,
        ),
      }
    : {};
  const orgConfigProblems = preflight.orgConfigProblemsForEnvironments
    ? {
        orgConfigProblems: preflight.orgConfigProblemsForEnvironments(
          selectedEnvironmentIds,
        ),
      }
    : {};
  const byEnvironment = preflight.refusalByEnvironment;
  if (!byEnvironment) return { ...preflight, ...credits, ...orgConfigProblems };
  return {
    ...preflight,
    ...credits,
    ...orgConfigProblems,
    refused: [
      ...new Set(
        selectedEnvironmentIds.flatMap((id) =>
          byEnvironment[id] ? [byEnvironment[id]] : [],
        ),
      ),
    ],
  };
}

/** A legacy suite's server problems, kept only for the clients selected. */
export function scopePreflightToHosts<T extends RunPreflight>(
  preflight: T,
  suite: EvalSuite,
  selectedHostIds: readonly string[],
): T {
  const refs = new Set(
    normalizeSuiteServerRefs(
      getEffectiveSuiteServers({
        ...suite,
        hostAttachments: suite.hostAttachments?.filter((host) =>
          selectedHostIds.includes(host.namedHostId),
        ),
      }),
    ),
  );
  return {
    ...preflight,
    disconnected: preflight.disconnected.filter((ref) => refs.has(ref)),
    removed: preflight.removed.filter((ref) => refs.has(ref)),
  };
}

/** What a Connect from the sheet came to: nothing to say once it's ready. */
export function connectOutcome(
  name: string,
  result: EnsureServersReadyResult,
): string | null {
  if (result.readyServerNames.length) return null;
  return result.reauthServerNames.length
    ? `${name} needs authorizing before it can connect.`
    : `Couldn't connect to ${name}. Check that the server is running.`;
}

export function needsOrgProvider(preflight?: RunPreflight): boolean {
  return Boolean(
    preflight?.orgConfigProblems?.some(
      (problem) =>
        problem === ORG_PROVIDER_SETUP_REQUIRED ||
        problem === ORG_JUDGE_PROVIDER_SETUP_REQUIRED,
    ),
  );
}

export function hasBlockingPreflight(preflight?: RunPreflight): boolean {
  return Boolean(
    preflight?.removed.length ||
    preflight?.orgModelsLoading ||
    preflight?.refused.length ||
    preflight?.orgConfigProblems?.length || preflight?.accountProblems?.length,
  );
}
