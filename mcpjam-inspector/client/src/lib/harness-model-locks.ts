import { claudeWebOrgKeysRefusal, isClaudeWebModelId } from "@/shared/claude-web-models";
import { isRuntimeAccountModel } from "@/shared/model-provider";
/**
 * Picker-side reading of the harness × model evidence table
 * (`shared/harness-model-support.ts`) — the SAME table, at the SAME pinned
 * runtime versions, the server's pre-flight and eval admission read. A picker
 * that offered a model the server then refused would only move the failure to
 * run time; one that hid it without saying why would look like a missing model.
 * So an incompatible row stays listed, disabled, with the server's own reason.
 *
 * Whose key pays is decided first, per ROW: a harness with a qualified
 * org-key path runs an MCPJam-provided row on MCPJam's key, or a row from an
 * organization connection that serves the API the harness speaks (Claude Code
 * and OpenCode: Anthropic Messages, Codex and Copilot CLI: OpenAI Responses)
 * on the organization's key, read on the canonical id that row's saved
 * selection names. A gateway row is read on the catalog model its entry maps
 * to (`gatewayHarnessModel`), and an unmapped one is refused. Any other row
 * (a key on this machine, an org connection a harness cannot run on) is
 * refused, exactly as the server refuses it.
 *
 * While the organization requires its own provider keys (`HarnessKeyPolicy`),
 * MCPJam-provided models are off: a brokered harness runs only on an
 * organization connection that serves its API, and the copy says so.
 */
import type { ModelSelection } from "@mcpjam/sdk/browser";
import type { Harness } from "@mcpjam/sdk/host-config/internal";
import {
  effectiveHarnessId,
  HARNESS_DESCRIPTORS,
} from "@/shared/harness-descriptors";
import {
  harnessRunsOnConnection,
  harnessTakesOrgKeys,
} from "@/shared/harness-connection-api";
import {
  gatewayHarnessModel,
  isGatewayModelId,
  type HarnessGatewayModel,
} from "@/shared/harness-gateway-model";
import {
  harnessModelSupport,
  harnessModelVerdictAdmits,
  harnessNoRunnableModelReason,
  harnessOrgProviderUnsupportedReason,
  harnessPinnedVersion,
  type HarnessKeyPolicy,
  type HarnessModelPurpose,
} from "@/shared/harness-model-support";
import {
  hostedProviderFromCanonicalId,
  type ModelDefinition,
} from "@/shared/types";
import { isMCPJamProvidedModelMenuItem } from "@/components/chat-v2/shared/model-helpers";
import {
  canonicalSelectionModelId,
  modelRowKey,
  providerKeyForModelDefinition,
} from "@/components/chat-v2/shared/model-selection";
import {
  INSPECTOR_RUN_POLICY_REASON,
  ORG_KEYS_MODEL_REASON,
} from "@/lib/org-keys-refusal";

const CLAUDE_WEB_ONLY_REASON = "Choose a Claude web client to use this model.";
export type { HarnessKeyPolicy };

/** A host that runs a harness, and (optionally) the runtime version it runs.
 *  Absent version ⇒ the adapter's pinned version. */
export type HarnessModelTarget = {
  harnessId: string;
  runtimeVersion?: string | null;
};

/**
 * The harness target a saved client runs, or `null` for an emulated client.
 *
 * Read it through here, never off `config.harness`: a client paired with a
 * vendor runtime (Claude → Claude Code, ChatGPT → Codex) stores it in
 * `agentLoop` and leaves `harness` empty, so reading `harness` alone treats it
 * as emulated and its pickers lock nothing. The Playground reads
 * `effectiveHarnessId` and every other picker must agree with it
 * (`__tests__/harness-target-reads.test.ts` guards this).
 */
export function harnessTargetOfClient(
  config:
    | { agentLoop?: string | null; harness?: string | null }
    | null
    | undefined,
): HarnessModelTarget | null {
  const harnessId = effectiveHarnessId(config);
  return harnessId ? { harnessId } : null;
}

/**
 * The harness target of a client as the backend lists or returns it: its
 * resolved `runtime` field, or, from a backend older than that field, its
 * config's (or list row's) own `agentLoop` / `harness`.
 */
export function harnessTargetOfHost(host: {
  runtime?: string | null;
  config?: { agentLoop?: string | null; harness?: string | null } | null;
  agentLoop?: string | null;
  harness?: string | null;
}): HarnessModelTarget | null {
  if (host.runtime !== undefined) {
    return host.runtime ? { harnessId: host.runtime } : null;
  }
  return harnessTargetOfClient(host.config ?? host);
}

function runtimeVersionOf(target: HarnessModelTarget): string | undefined {
  return target.runtimeVersion ?? harnessPinnedVersion(target.harnessId);
}

/**
 * Why `modelId` cannot run on `target` for `purpose`, or undefined when it can.
 * `null` / undefined target = an emulated host, which runs any model.
 */
function harnessModelRefusalReason(
  modelId: string,
  target: HarnessModelTarget | null | undefined,
  purpose: HarnessModelPurpose,
): string | undefined {
  if (!target) return undefined;
  const verdict = harnessModelSupport({
    harnessId: target.harnessId,
    runtimeVersion: runtimeVersionOf(target),
    modelId,
  });
  return harnessModelVerdictAdmits(verdict, purpose)
    ? undefined
    : verdict.reason;
}

/**
 * MCPJam brokers this harness's model credentials. A local key never pays,
 * and an empty picker stays empty rather than restoring refused rows.
 * Cursor (`modelAccess: "external-account"`) is the exception: its account
 * uses its own account catalog instead of provider connections.
 */
function harnessIsBrokered(harnessId: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(HARNESS_DESCRIPTORS, harnessId) &&
    HARNESS_DESCRIPTORS[harnessId as Harness].modelAccess === "broker"
  );
}

/**
 * The id the evidence table reads for a picker ROW on `target`, or why the row
 * cannot run there at all. See the module comment for the rule.
 *
 * A harness that never takes an org key (Cursor, on the customer's own
 * Cursor account) reads the table alone.
 */
export function harnessRowModelId(
  model: ModelDefinition,
  target: HarnessModelTarget,
  policy: HarnessKeyPolicy = {},
):
  | { modelId: string; rail: "hosted" | "org" | "evidence" | "account" }
  | { refusal: string } {
  if (target.harnessId === "cursor") {
    return model.provider === "cursor" && isRuntimeAccountModel(String(model.id))
      ? { modelId: String(model.id), rail: "account" }
      : { refusal: "Choose a model from your organization's Cursor account." };
  }
  if (target.harnessId === "claude-web") {
    if (!isClaudeWebModelId(String(model.id)))
      return { refusal: "Choose one of claude.ai's models for this client." };
    const refusal = claudeWebOrgKeysRefusal({ requireOrgKeys: policy.requireOrgKeys === true, harnessId: "claude-web" });
    return refusal ? { refusal } : { modelId: String(model.id), rail: "account" };
  }
  if (!harnessTakesOrgKeys(target.harnessId)) {
    if (model.orgProvider) {
      return {
        refusal: harnessOrgProviderUnsupportedReason(
          target.harnessId,
          policy,
        ),
      };
    }
    return { modelId: String(model.id), rail: "evidence" };
  }
  if (isMCPJamProvidedModelMenuItem(model)) {
    // Under the key policy MCPJam's key is off, so the harness's only key is
    // the organization's own.
    return policy.requireOrgKeys
      ? {
          refusal: harnessOrgProviderUnsupportedReason(
            target.harnessId,
            policy,
          ),
        }
      : { modelId: String(model.id), rail: "hosted" };
  }
  if (model.orgProvider && model.gateway) {
    const gateway = gatewayHarnessModel(
      target.harnessId,
      model.gateway,
      runtimeVersionOf(target),
    );
    return "refusal" in gateway ? gateway : { ...gateway, rail: "org" };
  }
  if (
    model.orgProvider &&
    harnessRunsOnConnection(target.harnessId, {
      providerKey: providerKeyForModelDefinition(model),
    })
  ) {
    // The canonical id its saved selection names — the id the server reads
    // the table on. A row that cannot form one cannot be routed to the org
    // key, so the server would refuse it.
    const canonical = canonicalSelectionModelId(model);
    return canonical
      ? { modelId: canonical, rail: "org" }
      : {
          refusal: harnessOrgProviderUnsupportedReason(
            target.harnessId,
            policy,
          ),
        };
  }
  return {
    refusal: harnessOrgProviderUnsupportedReason(target.harnessId, policy),
  };
}

/**
 * Why a picker ROW cannot run on `target` for `purpose`, or undefined when it
 * can. An emulated host cannot run a vendor runtime-account model.
 */
export function harnessRowRefusalReason(
  model: ModelDefinition,
  target: HarnessModelTarget | null | undefined,
  purpose: HarnessModelPurpose,
  policy: HarnessKeyPolicy = {},
): string | undefined {
  if (isRuntimeAccountModel(String(model.id)) && target?.harnessId !== "cursor")
    return "Choose a Cursor client to use this model.";
  if (isClaudeWebModelId(String(model.id)) && target?.harnessId !== "claude-web")
    return CLAUDE_WEB_ONLY_REASON;
  if (!target) return undefined;
  const row = harnessRowModelId(model, target, policy);
  if ("refusal" in row) return row.refusal;
  return harnessModelRefusalReason(row.modelId, target, purpose);
}

/**
 * Why a SAVED choice (an id and, when it has one, its selection) cannot run on
 * `target` — for a surface that holds choices rather than picker rows (the
 * composer's resolve, `expandModelChoices`). A local selection never runs on a
 * brokered harness. An org selection on a vendor runs only where the provider
 * its canonical id's prefix names serves the harness's API. An org selection
 * on a gateway is judged on its gateway model (`gateway`, which a caller that
 * holds the org config passes); without it, lease start judges it. The server
 * re-checks the connection at admission either way.
 */
export function harnessChoiceRefusalReason(
  choice: {
    modelId: string;
    selection?: Pick<ModelSelection, "source"> | null;
    gateway?: HarnessGatewayModel;
  },
  target: HarnessModelTarget | null | undefined,
  purpose: HarnessModelPurpose,
): string | undefined {
  if (isRuntimeAccountModel(choice.modelId) && target?.harnessId !== "cursor")
    return "Choose a Cursor client to use this model.";
  if (isClaudeWebModelId(choice.modelId) && target?.harnessId !== "claude-web")
    return CLAUDE_WEB_ONLY_REASON;
  if (!target) return undefined;
  const source = choice.selection?.source;
  if (source === "org" && isGatewayModelId(choice.modelId)) {
    if (!choice.gateway) {
      return harnessTakesOrgKeys(target.harnessId)
        ? undefined
        : harnessOrgProviderUnsupportedReason(target.harnessId);
    }
    const gateway = gatewayHarnessModel(
      target.harnessId,
      choice.gateway,
      runtimeVersionOf(target),
    );
    return "refusal" in gateway ? gateway.refusal : undefined;
  }
  if (source === "org") {
    const vendor = choice.modelId.includes("/")
      ? hostedProviderFromCanonicalId(choice.modelId)
      : undefined;
    if (
      !vendor ||
      !harnessRunsOnConnection(target.harnessId, { providerKey: vendor })
    ) {
      return harnessOrgProviderUnsupportedReason(target.harnessId);
    }
  }
  if (harnessIsBrokered(target.harnessId) && source === "local") {
    return harnessOrgProviderUnsupportedReason(target.harnessId);
  }
  return harnessModelRefusalReason(choice.modelId, target, purpose);
}

/**
 * The lock for a picker whose choice applies to SEVERAL hosts at once (the
 * composer's shared model axis): a row is disabled only when EVERY host
 * refuses it. When some hosts can run it, it stays pickable and the cells the
 * other hosts cannot run are skipped at resolve time (`expandModelChoices`),
 * where they are reported rather than silently dropped.
 */
export function harnessModelLockReason(
  model: ModelDefinition,
  targets: ReadonlyArray<HarnessModelTarget | null | undefined>,
  purpose: HarnessModelPurpose,
  policy: HarnessKeyPolicy = {},
): string | undefined {
  if (targets.length === 0) return harnessRowRefusalReason(model, null, purpose, policy);
  let firstReason: string | undefined;
  for (const target of targets) {
    const reason = harnessRowRefusalReason(model, target, purpose, policy);
    if (reason === undefined) return undefined;
    firstReason ??= reason;
  }
  return firstReason;
}

/**
 * Mark every row the targets cannot run as disabled, with the reason. Rows
 * already disabled for another reason (credits, guest lock) keep theirs.
 */
export function applyHarnessModelLocks(
  models: ModelDefinition[],
  targets: ReadonlyArray<HarnessModelTarget | null | undefined>,
  purpose: HarnessModelPurpose,
  policy: HarnessKeyPolicy = {},
): ModelDefinition[] {
  if (!targets.some(Boolean) && !models.some((model) => isRuntimeAccountModel(String(model.id)))) return models;
  return models.map((model) => {
    if (model.disabled) return model;
    const reason = harnessModelLockReason(model, targets, purpose, policy);
    return reason
      ? { ...model, disabled: true, disabledReason: reason }
      : model;
  });
}

/** {@link harnessModelLockReason} for every row, keyed by `modelRowKey`. */
export function harnessModelLockReasonsByRow(
  models: readonly ModelDefinition[],
  targets: ReadonlyArray<HarnessModelTarget | null | undefined>,
  purpose: HarnessModelPurpose,
  policy: HarnessKeyPolicy = {},
): Map<string, string> {
  const byRow = new Map<string, string>();
  if (targets.length === 0) return byRow;
  for (const model of models) {
    const reason = harnessModelLockReason(model, targets, purpose, policy);
    if (reason) byRow.set(modelRowKey(model), reason);
  }
  return byRow;
}

/**
 * The rows a harness host's chat picker shows: every row, with the ones its
 * runtime can't run disabled and the server's reason on each. Unlike
 * `applyHarnessModelLocks` (a shared axis across several hosts, where a row
 * one host refuses may still suit another), the verdict here is this one
 * host's. A row the picker hid without saying why would look like a missing
 * model, and a Codex client must not be offered Claude Haiku as pickable.
 *
 * Runnable, for a brokered harness: MCPJam-provided rows, and rows from an
 * organization connection that serves the harness's API (run on the org's
 * key), that the evidence table admits for chat on their canonical id. A row
 * the table has not verified (`unknown`) stays enabled, with its reason as a
 * warning, because the server runs it in chat with the same warning; a
 * gateway row runs only on `supported`, which lease start requires of it.
 * Nothing runnable leaves every row disabled, and the caller shows the empty
 * state; the catalog is returned unlocked only for an external-account
 * harness (Cursor), whose account picks the model.
 *
 * Under the organization's key policy (`policy.requireOrgKeys`) a saved model
 * the policy no longer allows (`ORG_KEYS_MODEL_REASON`) is kept as it is: the
 * picker shows it only on its trigger, as a warning, so the saved choice is
 * never switched silently. A row from a connection whose calls come from the
 * Inspector (`INSPECTOR_RUN_POLICY_REASON`) keeps the policy's reason only
 * when the harness could otherwise run it, so the fix it names would work;
 * a connection the harness can't use gets the harness's refusal.
 */
export function harnessPickerModels(
  models: ModelDefinition[],
  target: HarnessModelTarget | null | undefined,
  policy: HarnessKeyPolicy = {},
): ModelDefinition[] {
  // A Cursor account model runs only on Cursor, and Cursor runs nothing else;
  // the same holds for claude.ai's models and Claude web.
  const general = models.filter(
    (model) =>
      !isRuntimeAccountModel(String(model.id)) &&
      !isClaudeWebModelId(String(model.id)),
  );
  if (!target) return general.length === models.length ? models : general;
  if (target.harnessId === "cursor") {
    return models.filter(
      (model) =>
        model.provider === "cursor" && isRuntimeAccountModel(String(model.id)),
    );
  }
  if (target.harnessId === "claude-web") {
    // Under the key policy every row stays listed, refused with the reason.
    const refusal = claudeWebOrgKeysRefusal({ requireOrgKeys: policy.requireOrgKeys === true, harnessId: "claude-web" });
    return models
      .filter((model) => isClaudeWebModelId(String(model.id)))
      .map((model) => (refusal ? { ...model, disabled: true, disabledReason: refusal } : model));
  }
  let runnable = 0;
  const rows = general.map((model): ModelDefinition => {
    if (
      policy.requireOrgKeys &&
      model.disabled &&
      model.disabledReason === ORG_KEYS_MODEL_REASON
    ) {
      return model;
    }
    const row = harnessRowModelId(model, target, policy);
    // The harness's refusal replaces any credit lock: a top-up cannot make
    // the row runnable here, so it must stop reading as out of credits.
    const refused = (reason: string): ModelDefinition => {
      const { disabledReasonCode: _code, ...rest } = model;
      return { ...rest, disabled: true, disabledReason: reason };
    };
    if ("refusal" in row) return refused(row.refusal);
    if (row.rail === "evidence" && !isMCPJamProvidedModelMenuItem(model)) {
      return refused(
        harnessOrgProviderUnsupportedReason(target.harnessId, policy),
      );
    }
    const verdict = harnessModelSupport({
      harnessId: target.harnessId,
      runtimeVersion: runtimeVersionOf(target),
      modelId: row.modelId,
    });
    if (!harnessModelVerdictAdmits(verdict, "chat")) {
      return refused(verdict.reason);
    }
    if (
      policy.requireOrgKeys &&
      model.disabled &&
      model.disabledReason === INSPECTOR_RUN_POLICY_REASON
    ) {
      return model;
    }
    runnable += 1;
    return verdict.status === "unknown" && !model.warningReason
      ? { ...model, warningReason: verdict.reason }
      : model;
  });
  return runnable > 0 || harnessIsBrokered(target.harnessId) ? rows : general;
}

const NO_RUNNABLE_HARNESS_MODEL_ID = "mcpjam/no-runnable-harness-model";

/**
 * Stands in for the selected model when a harness host has NO row it can run
 * (`harnessPickerModels` returned the empty list): a runtime version the
 * evidence table admits nothing on, or no hosted rows and no matching org
 * connection. Disabled, with the reason, so the picker shows the empty state
 * and the chat refuses to send rather than send an id the server refuses.
 */
export function noRunnableHarnessModel(
  harnessId: string,
  policy: HarnessKeyPolicy = {},
): ModelDefinition {
  return {
    id: NO_RUNNABLE_HARNESS_MODEL_ID,
    name: "No runnable model",
    provider: "custom",
    hosted: false,
    disabled: true,
    disabledReason: harnessNoRunnableModelReason(harnessId, policy),
  };
}

export function isNoRunnableHarnessModel(
  model: ModelDefinition | null | undefined,
): boolean {
  return model?.id === NO_RUNNABLE_HARNESS_MODEL_ID;
}

/**
 * The model a harness host starts on when nothing selected is runnable: the
 * host's own model if it is offered and enabled, else the first enabled row
 * the evidence table fully supports, else the first enabled row. Never the
 * emulated default (`getDefaultModel`), whose first choice is a Claude model.
 */
export function harnessDefaultModel(
  models: ModelDefinition[],
  target: HarnessModelTarget,
  preferredModelId?: string | null,
): ModelDefinition | undefined {
  if (target.harnessId === "cursor" && preferredModelId) {
    const saved = models.find((model) => String(model.id) === preferredModelId);
    if (saved) return saved;
  }
  const enabled = models.filter((model) => !model.disabled);
  const preferred = preferredModelId
    ? enabled.find((model) => String(model.id) === preferredModelId)
    : undefined;
  if (preferred) return preferred;
  if (target.harnessId === "cursor") return enabled.find((model) => model.id === "cursor/auto");
  const supported = enabled.find((model) => {
    const row = harnessRowModelId(model, target);
    return (
      !("refusal" in row) &&
      harnessModelSupport({
        harnessId: target.harnessId,
        runtimeVersion: runtimeVersionOf(target),
        modelId: row.modelId,
      }).status === "supported"
    );
  });
  return supported ?? enabled[0];
}
