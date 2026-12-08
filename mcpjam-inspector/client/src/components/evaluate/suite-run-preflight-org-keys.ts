/**
 * The run sheet's checks while the organization requires its own provider
 * keys ("Use your keys for all AI features"): which required AI dependencies
 * of a launch can't run on the organization's providers. The backend refuses
 * the same launch; this lets the sheet say so before Start.
 *
 * Also, with or without the policy: an Azure OpenAI model saved without a
 * deployment, which no attempt can run.
 *
 * Kept apart from `suite-run-preflight.tsx`, which composes these problems
 * with the server and environment checks.
 */
import type { OrgModelProvider } from "@/hooks/use-org-model-config";
import type { OrgVisibleConfig } from "@/components/chat-v2/shared/model-helpers";
import { isUsableOrgConnection } from "@/components/chat-v2/shared/org-ai-policy";
import { MANAGED_DEFAULT_JUDGE_MODEL } from "@/components/shared/session-quality/judge-config";
import { GOAL_COMPLETION_DEFAULTS } from "@/shared/judge-defaults";
import {
  deriveExpectedToolCalls,
  deriveQuery,
  isModelFree,
  normalizeSteps,
} from "@/shared/steps";
import { caseStepsForRun } from "@/lib/evals/case-run-steps";
import { CHOOSE_ORG_JUDGE_MODEL } from "@/components/evals/judge-model-picker";
import { ORG_KEYS_MODEL_REASON } from "@/lib/org-keys-refusal";
import {
  classifyModelIdProvider,
  isRuntimeAccountModel,
} from "@/shared/model-provider";
import { claudeWebOrgKeysRefusal } from "@/shared/claude-web-models";
import { isMCPJamProvidedModel } from "@/shared/types";
import { orgRequiresOwnKeys } from "@/shared/org-ai-key-policy";
import {
  AZURE_PROVIDER_KEY,
  azureDeploymentMissingReason,
  azureDeploymentName,
  hasAzureConnection,
} from "@/shared/azure-deployment";
import {
  harnessDisplayName,
  harnessNoRunnableModelReason,
} from "@/shared/harness-model-support";
import {
  harnessRunsOnConnection,
  harnessTakesOrgKeys,
} from "@/shared/harness-connection-api";
import {
  gatewayHarnessModel,
  gatewayModelFor,
  gatewayModelName,
  type HarnessGatewayConnection,
} from "@/shared/harness-gateway-model";
import {
  ORG_KEY_MISSING_MESSAGE,
  orgKeyHarnessName,
} from "@/shared/org-key-surfaces";
import type { EvalCase, EvalSuite } from "../evals/types";
import type { OrgHarnessKeys } from "./use-org-harness-keys";

export type PreflightModel = {
  model: string;
  provider: string;
  /** The saved selection beside a case model, when it has one. */
  selection?: PreflightSelection | null;
  /** False only for an inherited client selection the browser cannot resolve. */
  selectionKnown?: boolean;
  /**
   * The harness the cell's client runs (`claude-code`, `codex`), when it
   * runs one. Absent: an emulated client, or a model with no client.
   */
  harness?: string | null;
};

export type PreflightSelection = {
  modelId?: string;
  source?: string;
  connectionRef?: { kind?: string; id?: string } | null;
  nativeModelId?: string;
};

export type PreflightHost = {
  hostId: string;
  modelId?: string | null;
  modelSelection?: PreflightSelection | null;
  selectionKnown?: boolean;
  harness?: string | null;
  agentLoop?: string | null;
};

/** Unknown client selections are left to the backend's launch checks. */
export function hostsForPreflight(
  hosts: readonly PreflightHost[],
  resolvedSelections?: Readonly<Record<string, PreflightSelection>>,
): PreflightHost[] {
  return hosts.map((host) => {
    const selection = resolvedSelections?.[host.hostId] ?? host.modelSelection;
    const selectionKnown =
      Boolean(host.modelId) && selection?.modelId === host.modelId;
    return {
      ...host,
      ...(selectionKnown ? { modelSelection: selection } : {}),
      selectionKnown,
    };
  });
}

export type PreflightOrgConfig = {
  providers: Array<
    Pick<OrgModelProvider, "providerKey" | "enabled"> &
      Partial<
        Pick<
          OrgModelProvider,
          | "id"
          | "hasSecret"
          | "policyEligibility"
          | "apis"
          | "models"
          | "runtimeLocation"
        >
      >
  >;
  aiKeyPolicy?: OrgVisibleConfig["aiKeyPolicy"];
  aiReadiness?: OrgVisibleConfig["aiReadiness"];
  /** The org's key readiness for each harness that runs on one (Cursor). */
  harnessKeys?: OrgHarnessKeys;
};

/**
 * The judge a launch requires: `default` grades on the platform default (none
 * while the organization requires its own keys: a judge must be chosen);
 * `explicit` names a saved model.
 */
export type PreflightJudge =
  | { kind: "default" }
  | {
      kind: "explicit";
      modelId: string;
      selection?: PreflightSelection | null;
    };

/**
 * The problem for a required judge nobody chose, under the policy: the same
 * sentence as the judge picker's unset trigger and the backend's refusal.
 */
export { CHOOSE_ORG_JUDGE_MODEL };

/**
 * Whether a connection matching `predicate` is usable under the policy:
 * enabled, with a saved key where its provider needs one, and one the backend
 * calls eligible (`policyEligibility`). The sheet only reads the verdict; a
 * connection without one (an older backend) is not eligible.
 */
function eligibleConnection(
  orgConfig: PreflightOrgConfig,
  predicate: (provider: PreflightOrgConfig["providers"][number]) => boolean,
): boolean {
  return orgConfig.providers.some(
    (provider) => predicate(provider) && isUsableOrgConnection(provider, true),
  );
}

/**
 * Whether a saved model can run while the organization requires its own
 * keys: only an org selection on an eligible connection can. Hosted and
 * personal-key models never can, and neither can a legacy id (a model saved
 * with no selection): the backend reads it as `{ source: "legacy" }` and
 * refuses it (`org_keys_required`), even when an eligible connection serves
 * its provider. That case gets its own sentence, since the model itself is
 * one the organization offers.
 */
function orgKeyModelProblem(
  orgConfig: PreflightOrgConfig,
  model: PreflightModel,
  label: string,
): string | null {
  if (model.selectionKnown === false) return null;
  const source = model.selection?.source;
  if (source === "org") {
    const id = model.selection?.connectionRef?.id;
    return id && eligibleConnection(orgConfig, (provider) => provider.id === id)
      ? null
      : `${label} uses an organization provider connection that can't run it while the organization requires its own keys. ${ORG_KEYS_MODEL_REASON}`;
  }
  if (
    source === "hosted" ||
    (!source && isMCPJamProvidedModel(model.model, model.provider))
  ) {
    return `${label} is an MCPJam-provided model, which this organization doesn't allow. ${ORG_KEYS_MODEL_REASON}`;
  }
  if (
    source === "legacy" ||
    (!source &&
      eligibleConnection(
        orgConfig,
        (provider) => provider.providerKey === model.provider,
      ))
  ) {
    return `${label} isn't saved with an organization provider connection, which this organization requires. ${ORG_KEYS_MODEL_REASON}`;
  }
  return `${label} runs on a personal or local key, which this organization doesn't allow. ${ORG_KEYS_MODEL_REASON}`;
}

/**
 * The organization connection a model runs on (the org config's row, with a
 * gateway's APIs and models), or undefined when it is not an organization
 * model (MCPJam-provided, personal or local). A legacy id with no selection
 * reads as the provider it names; whether it can run is
 * `orgKeyModelProblem`'s to say.
 */
function orgModelConnection(
  orgConfig: PreflightOrgConfig,
  model: PreflightModel,
): HarnessGatewayConnection | undefined {
  const source = model.selection?.source;
  if (source === "org") {
    const id = model.selection?.connectionRef?.id;
    const connection = id
      ? orgConfig.providers.find((provider) => provider.id === id)
      : undefined;
    return connection ?? { providerKey: model.provider };
  }
  if (source === "legacy") return { providerKey: model.provider };
  if (source) return undefined;
  return isMCPJamProvidedModel(model.model, model.provider)
    ? undefined
    : { providerKey: model.provider };
}

/**
 * A harness on the organization's own vendor key (Cursor, on the customer's
 * own Cursor account) runs every model on that key, Cursor Auto included: the
 * key is the organization's own key for it. Its one problem is a key that
 * isn't ready, in the launch refusal's words (`cursor_key_missing`). A
 * readiness not read yet is left to the launch.
 */
function orgVendorKeyProblem(
  orgConfig: PreflightOrgConfig,
  harnessId: string,
): string | null {
  const readiness = orgConfig.harnessKeys?.[harnessId];
  return readiness && readiness !== "ready" ? ORG_KEY_MISSING_MESSAGE : null;
}

/**
 * A harness with no organization-key path at all (OpenCode, platform-funded
 * only) can't run while the organization requires its own keys, whatever its
 * model: the backend refuses every such runtime (`org_runtime_unsupported`).
 * One sentence per harness, however many of its cells the launch has.
 */
function orgKeyRuntimeProblem(model: PreflightModel): string | null {
  const harnessId = model.harness;
  if (!harnessId || harnessTakesOrgKeys(harnessId)) return null;
  return `${harnessDisplayName(harnessId)} can't run on an organization's providers, so it is unavailable while the organization requires its own keys. Choose another client for this run.`;
}

/**
 * A harness that runs on an organization's key runs under the policy only on
 * an organization connection that serves its API: its vendor's own, or a
 * gateway that serves it, on a gateway model mapped to one the harness runs
 * (`gatewayHarnessModel`). A model on such a client that is not one gets this
 * problem, which names what the harness needs. A matching organization model
 * gets none here: whether its connection can run is `orgKeyModelProblem`'s to
 * say. An emulated client never gets one, and a harness on its own vendor
 * key (Cursor) gets `orgVendorKeyProblem`'s.
 */
function orgKeyHarnessProblem(
  orgConfig: PreflightOrgConfig,
  model: PreflightModel,
  label: string,
): string | null {
  if (model.selectionKnown === false) return null;
  const harnessId = model.harness;
  if (!harnessId || !harnessTakesOrgKeys(harnessId)) return null;
  const connection = orgModelConnection(orgConfig, model);
  const prefix = `${label} can't run on ${harnessDisplayName(harnessId)}.`;
  if (
    model.selection?.source === "org" &&
    connection?.providerKey.startsWith("custom:")
  ) {
    const name = gatewayModelName(connection.providerKey, {
      modelId: model.selection?.modelId ?? model.model,
      nativeModelId: model.selection?.nativeModelId,
    });
    const gateway = gatewayHarnessModel(
      harnessId,
      gatewayModelFor(connection, name),
    );
    return "refusal" in gateway ? `${prefix} ${gateway.refusal}` : null;
  }
  if (connection && harnessRunsOnConnection(harnessId, connection)) {
    return null;
  }
  const reason = harnessNoRunnableModelReason(harnessId, {
    requireOrgKeys: true,
  });
  return `${prefix} ${reason}`;
}

/** An explicit judge, read as the model it grades with. */
function judgePreflightModel(
  judge: Extract<PreflightJudge, { kind: "explicit" }>,
): PreflightModel {
  return {
    model: judge.modelId,
    provider:
      classifyModelIdProvider(judge.modelId)?.provider ??
      judge.modelId.split("/")[0] ??
      "",
    selection: judge.selection ?? { source: "hosted" },
  };
}

function orgKeyJudgeProblem(
  orgConfig: PreflightOrgConfig,
  judge: PreflightJudge,
): string | null {
  // No default judge runs on the organization's keys: a person picks one.
  if (judge.kind === "default") return CHOOSE_ORG_JUDGE_MODEL;
  return orgKeyModelProblem(orgConfig, judgePreflightModel(judge), "The judge");
}

/**
 * An Azure OpenAI model that runs on the organization's connection without a
 * deployment: Azure runs only the deployments an admin named, so every
 * attempt would be refused. A legacy or unlabelled row runs there too, and
 * its saved id is what the runner sends. With no enabled Azure connection,
 * the missing connection is the problem, as the runner reports it, so there
 * is no deployment problem to name.
 */
function azureDeploymentProblem(
  orgConfig: PreflightOrgConfig,
  model: PreflightModel,
): string | null {
  if (model.selectionKnown === false) return null;
  if (
    orgModelConnection(orgConfig, model)?.providerKey !== AZURE_PROVIDER_KEY
  ) {
    return null;
  }
  if (!hasAzureConnection(orgConfig.providers)) return null;
  const orgSelection =
    model.selection?.source === "org" ? model.selection : undefined;
  return azureDeploymentName({
    modelId: orgSelection?.modelId ?? model.model,
    nativeModelId: orgSelection?.nativeModelId,
  })
    ? null
    : azureDeploymentMissingReason(model.model);
}

/**
 * Every problem with the organization's AI configuration a launch can't
 * start with, once each: under the key policy, {@link orgKeyProblemsOf}; with
 * or without it, an Azure model or judge saved without a deployment. Like the
 * runner, the policy is checked first: a model the policy already refuses
 * gets no deployment problem, since adding a deployment wouldn't let it run.
 * No problems while the config is unknown.
 */
export function orgConfigProblemsOf(
  orgConfig: PreflightOrgConfig | undefined,
  models: readonly PreflightModel[],
  judge?: PreflightJudge,
): string[] {
  if (!orgConfig) return [];
  const policy = orgRequiresOwnKeys(orgConfig);
  const problems = new Set(
    policy ? orgKeyProblemsOf(orgConfig, models, judge) : [],
  );
  for (const model of models) {
    if (policy && orgKeyProblemsOf(orgConfig, [model]).length > 0) continue;
    const problem = azureDeploymentProblem(orgConfig, model);
    if (problem) problems.add(problem);
  }
  if (
    judge?.kind === "explicit" &&
    !(policy && orgKeyJudgeProblem(orgConfig, judge))
  ) {
    const problem = azureDeploymentProblem(
      orgConfig,
      judgePreflightModel(judge),
    );
    if (problem) problems.add(problem);
  }
  return [...problems];
}

/**
 * Every required dependency of a launch that can't run on the organization's
 * providers, once each: each model (Claude web, on a claude.ai account,
 * first; then a harness client's: its vendor key, a harness with no
 * organization-key path, else the vendor it needs), then the judge.
 */
export function orgKeyProblemsOf(
  orgConfig: PreflightOrgConfig,
  models: readonly PreflightModel[],
  judge?: PreflightJudge,
): string[] {
  const problems = new Set<string>();
  for (const model of models) {
    // A Claude web client, or a claude.ai model, runs on a claude.ai account,
    // never on an organization's key: the same rule the Playground reads.
    const claudeWeb = claudeWebOrgKeysRefusal({
      requireOrgKeys: true,
      modelId: model.model,
      harnessId: model.harness,
    });
    if (claudeWeb) {
      problems.add(claudeWeb);
      continue;
    }
    // Before the sentinel skip below: Cursor Auto names no model, and the
    // key decides it all the same.
    if (model.harness && orgKeyHarnessName(model.harness)) {
      const keyProblem = orgVendorKeyProblem(orgConfig, model.harness);
      if (keyProblem) problems.add(keyProblem);
      continue;
    }
    const runtimeProblem = orgKeyRuntimeProblem(model);
    if (runtimeProblem) {
      problems.add(runtimeProblem);
      continue;
    }
    if (
      !model.provider ||
      model.provider === "none" ||
      isRuntimeAccountModel(model.model)
    )
      continue;
    const problem =
      orgKeyHarnessProblem(orgConfig, model, model.model) ??
      orgKeyModelProblem(orgConfig, model, model.model);
    if (problem) problems.add(problem);
  }
  const judgeProblem = judge ? orgKeyJudgeProblem(orgConfig, judge) : null;
  if (judgeProblem) problems.add(judgeProblem);
  return [...problems];
}

/**
 * The judge a launch of this suite requires, as the backend's launch
 * preflight reads it: whenever grading is on and either automatic or
 * required. Unset fields resolve to the backend's defaults, and grading is on
 * and automatic by default, so a suite that never touched its judge settings
 * still needs one. Under the policy that judge must be chosen: there is no
 * default judge on the organization's keys.
 */
export function preflightJudgeOf(
  suite: Pick<EvalSuite, "judgeConfig">,
): PreflightJudge | undefined {
  const goal = suite.judgeConfig?.goalCompletion;
  if (!(goal?.enabled ?? GOAL_COMPLETION_DEFAULTS.enabled)) return undefined;
  // `gating` is the legacy spelling of `required`.
  const required =
    (goal?.autoRun ?? GOAL_COMPLETION_DEFAULTS.autoRun) ||
    goal?.role === "gating" ||
    goal?.role === "required";
  if (!required) return undefined;
  const selection = goal?.judgeSelection as PreflightSelection | undefined;
  // A slot saved with its selection alone grades the selection's model.
  const modelId = goal?.judgeModel?.trim() || selection?.modelId?.trim() || "";
  if (!modelId) return { kind: "default" };
  if (selection?.source === "org") {
    return { kind: "explicit", modelId, selection };
  }
  if (modelId === MANAGED_DEFAULT_JUDGE_MODEL) {
    return { kind: "default" };
  }
  return { kind: "explicit", modelId, selection: selection ?? null };
}

/** Mirrors the case eligibility check in the backend's startTestSuiteRun. */
export function suiteHasJudgeInputs(
  { judgeConfig, judgeRubric }: Pick<EvalSuite, "judgeConfig" | "judgeRubric">,
  cases: readonly EvalCase[],
): boolean {
  return cases.some((testCase) => {
    const steps = caseStepsForRun(testCase);
    if (!isModelFree(steps)) return true;
    const authoredSteps = normalizeSteps(steps);
    const query = testCase.query?.trim();
    // The label derived from a pinned tool call is not a grading objective.
    if (
      (query && query !== deriveQuery(authoredSteps)) ||
      testCase.expectedOutput?.trim() ||
      testCase.isNegativeTest ||
      (authoredSteps.length
        ? deriveExpectedToolCalls(authoredSteps).length
        : testCase.expectedToolCalls?.length) ||
      judgeRubric?.criteria?.length
    ) {
      return true;
    }

    const override = testCase.judgeConfigOverride;
    const goalEnabled =
      override?.goalCompletion?.enabled ??
      judgeConfig?.goalCompletion?.enabled ??
      GOAL_COMPLETION_DEFAULTS.enabled;
    const custom = judgeConfig?.customJudges;
    const rubric = judgeConfig?.rubricChecks;
    return (
      goalEnabled &&
      Boolean(
        (custom?.enabled !== false && custom?.judges?.length) ||
        ((override?.rubricChecks?.enabled ?? rubric?.enabled) !== false &&
          rubric?.questions?.length) ||
        judgeRubric?.instructions?.trim(),
      )
    );
  });
}
