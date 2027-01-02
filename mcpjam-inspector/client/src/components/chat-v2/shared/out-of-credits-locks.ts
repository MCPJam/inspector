import type { OutOfCreditsLock } from "@/hooks/useCreditBalance";
import { OUT_OF_CREDITS_LABEL } from "@/lib/credit-usage";
import type { ModelDefinition } from "@/shared/types";
import { isMCPJamProvidedModelMenuItem } from "./model-helpers";

export const OUT_OF_CREDITS_MODEL_REASON =
  `${OUT_OF_CREDITS_LABEL}. View your organization's credit options or wait for your allowance to renew.`;

/** Whether `model` is locked by {@link applyOutOfCreditsLocks}. */
export function isOutOfCreditsLocked(
  model: Pick<ModelDefinition, "disabledReasonCode"> | null | undefined,
): boolean {
  return model?.disabledReasonCode === "out_of_credits";
}

/**
 * Once the org/guest is out of MCPJam credits, MCPJam-provided ("free")
 * models can't run — show them locked (grayed + tooltip) instead of letting
 * the user pick one and only discover the limit on send. BYOK/custom and
 * org-configured provider models stay enabled (that's the way out). Mirrors
 * applyGuestModelLocks. Below the per-call minimum the rows carry the run
 * button's text, since "out of credits" is wrong while some remain.
 */
export function applyOutOfCreditsLocks(
  models: ModelDefinition[],
  lock: OutOfCreditsLock | null
): ModelDefinition[] {
  if (!lock) return models;
  const disabledReason = lock.belowCallMinimum
    ? lock.reason
    : OUT_OF_CREDITS_MODEL_REASON;

  return models.map((model) => {
    if (!isMCPJamProvidedModelMenuItem(model)) {
      return model;
    }
    return {
      ...model,
      disabled: true,
      disabledReason,
      disabledReasonCode: "out_of_credits",
    };
  });
}

/**
 * Whether every model a run would use is locked by {@link applyOutOfCreditsLocks},
 * so the run could only be refused. A hosted row and a BYOK row can share an
 * id, so a model counts as locked only when every row it can mean is locked
 * (narrowed to its provider when one is known). A saved own-key selection
 * (org, local, legacy) never spends credits, whatever rows share its id. An
 * unresolved client selection (`selectionKnown: false`) may be one of those,
 * so it is left to the backend's launch check. No known model, or any model
 * still usable, keeps the run available.
 */
export function allModelsOutOfCredits(
  models: readonly {
    model: string;
    provider?: string;
    selection?: { source?: string } | null;
    selectionKnown?: boolean;
  }[],
  availableModels: readonly Pick<
    ModelDefinition,
    "id" | "provider" | "disabledReasonCode"
  >[]
): boolean {
  return (
    models.length > 0 &&
    models.every(({ model, provider, selection, selectionKnown }) => {
      if (selectionKnown === false) return false;
      if (selection?.source && selection.source !== "hosted") return false;
      // An older case can name a catalog model without its provider prefix.
      const ids =
        provider && !model.startsWith(`${provider}/`)
          ? [model, `${provider}/${model}`]
          : [model];
      const rows = availableModels.filter((row) =>
        ids.includes(String(row.id))
      );
      // A named provider with no row of its own is not one of these rows, so
      // nothing here can say it is locked.
      // The lock only touches hosted rows, so for a hosted selection it decides
      // alone: a provider inferred from the id can differ from the catalog's.
      if (selection?.source === "hosted") return rows.some(isOutOfCreditsLocked);
      const candidates = provider
        ? rows.filter((row) => row.provider === provider)
        : rows;
      return candidates.length > 0 && candidates.every(isOutOfCreditsLocked);
    })
  );
}
