import { applyWorkloadCapabilityLocks } from "@/components/chat-v2/shared/available-models";
import { findModelForStoredChoice } from "@/components/chat-v2/shared/model-selection";
import type { ModelSelection } from "@/components/environment-composer/environment-stack";
import { useHostDetails } from "@/hooks/use-host-harness-targets";
import type { HostDetail } from "@/hooks/useClients";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { harnessTargetOfHost } from "@/lib/harness-model-locks";
import { dedupeModelTargets, modelTargetKey, type ModelTarget } from "@/lib/model-target";
import { evalModelRows, orgSelectionTarget } from "@/lib/org-keys-model-target";
import { isVendorAccountModel } from "@/shared/model-provider";
import { isMCPJamProvidedModel, type ModelDefinition } from "@/shared/types";
import { isLegacySelection } from "@mcpjam/sdk/browser";
import type { EvalModelEdit } from "./eval-model-choices";

export type RunClientDefault = {
  current?: ModelDefinition;
  override?: Required<ModelTarget>;
};

export type RunModelSelection = ModelSelection & {
  /** The explicit run model replacing the inherited setups on this client. */
  inheritedReplacementKey?: string;
};

export function replaceRunModelSelection(
  previous: RunModelSelection,
  next: ModelSelection,
  edit?: EvalModelEdit,
): RunModelSelection {
  if (next.includeClientDefaults) return next;
  const previousKey = previous.inheritedReplacementKey;
  const inheritedKey = previous.includeClientDefaults ? null : previousKey;
  const replacement =
    edit && edit.previousKey === inheritedKey
      ? edit.target && modelTargetKey(edit.target)
      : previousKey;
  return replacement &&
    next.explicitTargets.some((target) => modelTargetKey(target) === replacement)
    ? { ...next, inheritedReplacementKey: replacement }
    : next;
}

export function useRunClientDefaults(
  selections: Record<string, RunModelSelection>,
  models: ModelDefinition[],
  { enabled, canOverride }: { enabled: boolean; canOverride: boolean },
) {
  const ids = enabled
    ? Object.keys(selections).filter((id) => selections[id].includeClientDefaults)
    : [];
  const hosts = useHostDetails(ids);
  const defaults = Object.fromEntries(ids.map((id) => {
    const host = hosts[id];
    return [id, host ? runClientDefault(host, models, canOverride) : null];
  }));
  return {
    loading: ids.some((id) => hosts[id] === undefined),
    rows: Object.fromEntries(ids.map((id) => [id, defaults[id]?.current ?? null])),
    overrides: Object.fromEntries(ids.map((id) => [id, defaults[id]?.override])),
    hostSelections: Object.fromEntries(ids.flatMap((id) => {
      const config = hosts[id]?.config;
      return config?.modelId ? [[id, config.modelSelection ?? {
        modelId: config.modelId,
        source: isMCPJamProvidedModel(config.modelId) ? "hosted" : "legacy",
      }]] : [];
    })),
  };
}

/** Replace only the model on the source environment, including its revision check. */
export function deriveInheritedEnvironment(
  environment: Pick<ProjectEnvironmentView, "environmentId" | "hostId"> &
    Partial<Pick<ProjectEnvironmentView, "revision">>,
  target: Required<ModelTarget>,
) {
  const stack = {
    hostId: environment.hostId,
    modelId: target.modelId,
    modelSelection: target.selection,
  };
  if (environment.revision === undefined) {
    return {
      stack,
      blocked: "Reload the suite to get the latest environment settings.",
    };
  }
  return {
    stack,
    derive: {
      sourceEnvironmentId: environment.environmentId,
      expectedRevision: environment.revision,
      overrides: stack,
    },
    templateEnvironmentId: environment.environmentId,
  };
}

/** Resolve a run's inherited choice without saving an override on its client. */
export function runClientDefault(
  host: Pick<HostDetail, "runtime"> & {
    config: Pick<HostDetail["config"], "modelId" | "modelSelection" | "harness" | "agentLoop">;
  },
  models: ModelDefinition[],
  canOverride: boolean,
): RunClientDefault {
  const { modelId = "", modelSelection } = host.config;
  const rows = applyWorkloadCapabilityLocks(
    evalModelRows(models, [harnessTargetOfHost(host)], true),
    "evalTarget",
  ).filter((row) => !row.disabled);
  const current = isVendorAccountModel(modelId)
    ? rows.find((row) => row.id === modelId)
    : findModelForStoredChoice(
        { modelId, selection: modelSelection },
        rows,
        undefined,
        { exactSelection: true },
      );
  if (current) return { current };
  // A saved organization or personal connection needs an explicit repair.
  // A legacy id qualifies only when it is a known MCPJam-hosted model.
  const inheritedHosted =
    modelSelection?.source === "hosted" ||
    ((!modelSelection || isLegacySelection(modelSelection)) &&
      isMCPJamProvidedModel(modelId));
  if (!canOverride || !inheritedHosted) return {};
  const candidates = rows.flatMap((row) => {
    const target = orgSelectionTarget(row, "evalTarget");
    return target ? [target] : [];
  });
  const [target, second] = dedupeModelTargets(candidates);
  if (!target?.selection || second) return {};
  const override = { ...target, selection: target.selection };
  return {
    override,
    current: findModelForStoredChoice(override, rows, undefined, {
      exactSelection: true,
    }),
  };
}
