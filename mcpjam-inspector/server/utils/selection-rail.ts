import { isRuntimeAccountModel } from "@/shared/model-provider";
import { inheritedSelectionOrigin } from "./runtime-model-choice.js";
/**
 * Which rail a turn runs on — and so who pays for it — decided from the turn's
 * SAVED SELECTION.
 *
 * The rule (PLB-162 Decisions 5 and 8):
 *
 *   | what the row / request carries        | rail       | pays            |
 *   |---------------------------------------|------------|-----------------|
 *   | no selection (unlabelled old row)     | TODAY'S    | hosted-list     |
 *   | `source: "hosted"`                    | `hosted`   | MCPJam credits  |
 *   | `source: "org"`                       | `org`      | the org's key   |
 *   | `source: "local"`                     | `local`    | a local key     |
 *   | stored `source: "legacy"`             | `own-key`  | an own key only |
 *   | `source: "account"`                   | `own-key`  | the runtime's   |
 *   |                                       |            | vendor account  |
 *
 * "Today's" path is the hosted-list check (`isHostedModelDefinition`): a row
 * with no selection keeps running exactly where it ran before selections
 * existed, until the old-data script has labelled every row. The guard test
 * (`__tests__/selection-rail.test.ts`) pins that byte-for-byte.
 *
 * A STORED legacy selection is different from no selection: it was written
 * (by a save that found the id outside the hosted catalog, or by the
 * backfill) to mean "own key only". It never reaches the hosted rail, however
 * the id looks — the conversion can move a call off MCPJam credits, never
 * onto them.
 *
 * Pure apart from the warm hosted-catalog cache the no-selection branch reads.
 */
import {
  assertModelSelection,
  type ModelSelection,
  type RequestedModelSelection,
} from "@mcpjam/sdk";
import { getCanonicalModelId } from "@/shared/types";
import { isHostedModelDefinition } from "../services/hosted-model-catalog.js";
import {
  readRoutingSelection,
  readSelectionOrigin,
  readStoredLegacySelection,
  type ModelSelectionOrigin,
  backendModelSelection,
  wireModelIdForSelection,
} from "./model-resolution-local.js";
import {
  orgHarnessSelection,
  runsHarness,
  type OrgHarnessSelection,
} from "./harness/harness-availability.js";
import { harnessUsesExternalAccount } from "./harness/registry.js";

export { readRoutingSelection, readSelectionOrigin, readStoredLegacySelection };
export type { ModelSelectionOrigin };

/**
 * The rail a turn's model call runs on.
 *
 * - `hosted`  — MCPJam's hosted `/stream`, on MCPJam credits.
 * - `org`     — the organization connection the selection names (the backend
 *               `/stream/org`, or the org's local runtime).
 * - `local`   — a provider key on this machine / in this request.
 * - `own-key` — any of the caller's own keys (the org connection for the
 *               model's provider, else a request key) and NEVER MCPJam
 *               credits. Today's non-hosted path, and a stored legacy
 *               selection's only path.
 */
export type TurnRail = "hosted" | "org" | "local" | "own-key";

/** Anything the hosted-list check can classify. */
export type RailModel = {
  id: string | { toString(): string };
  provider?: string;
  hosted?: boolean;
  nativeModelId?: string;
  customProviderName?: string;
  orgProvider?: { id?: string; providerKey: string };
};

/**
 * The selection, only if it is for the model this turn runs. A saved
 * selection belongs to ONE model; a turn on a different model takes today's
 * path for that model instead. Match raw, canonical or explicit native ids;
 * a native alias must also agree with the row's provider and connection.
 */
export function routingSelectionForModel(
  selection: RequestedModelSelection | undefined,
  model: RailModel,
): RequestedModelSelection | undefined {
  if (!selection) return undefined;
  const id = String(model.id).trim();
  if (!id) return undefined;
  const connection =
    selection.source === "legacy" ? undefined : selection.connectionRef;
  if (
    connection?.kind === "localProvider" && model.provider &&
    connection.providerKey !== model.provider
  ) return undefined;
  if (
    connection?.kind === "localProvider" && model.customProviderName &&
    connection.customProviderName !== model.customProviderName
  ) return undefined;
  if (
    connection?.kind === "orgProvider" && model.orgProvider?.id &&
    connection.id !== model.orgProvider.id
  ) return undefined;
  if (
    selection.source !== "legacy" && selection.nativeModelId && model.nativeModelId &&
    selection.nativeModelId !== model.nativeModelId
  ) return undefined;
  const canonical = getCanonicalModelId(id, model.provider);
  if (selection.modelId === id || selection.modelId === canonical) return selection;
  if (
    selection.source === "legacy" || selection.source === "hosted" ||
    selection.nativeModelId !== id
  ) return undefined;
  // A native id cannot override a known canonical identity or provider.
  if (
    canonical !== id || id.startsWith(`${model.provider}/`) || (model.provider &&
      !selection.modelId.startsWith(`${model.provider}/`) &&
      connection?.kind !== "localProvider" && !model.orgProvider?.id)
  ) return undefined;
  return selection;
}

/** Strict HTTP boundary; tolerant stored reads must never erase an explicit ask. */
export function resolveChatSelection(args: {
  raw: unknown;
  inherited?: RequestedModelSelection;
  inheritedOrigin?: "backfill";
  model: RailModel;
  hostWins: boolean;
  allowLocal: boolean;
  harnessId?: string;
}):
  | { ok: true; selection?: RequestedModelSelection; requestSelection?: RequestedModelSelection; origin?: "backfill" }
  | { ok: false; error: string } {
  if (args.hostWins || args.raw === undefined || args.raw === null) {
    return {
      ok: true,
      selection: routingSelectionForModel(args.inherited, args.model),
      origin: inheritedSelectionOrigin({ selection: routingSelectionForModel(args.inherited, args.model), inheritedOrigin: args.inheritedOrigin }),
    };
  }
  const selection = readRoutingSelection(args.raw);
  if (!selection) return { ok: false, error: "Invalid modelSelection" };
  const runtimeAccountSelection = args.harnessId === "cursor" &&
    selection.source === "legacy" && isRuntimeAccountModel(selection.modelId);
  if (!args.allowLocal && !runtimeAccountSelection && (selection.source === "local" || selection.source === "legacy")) {
    return { ok: false, error: "This modelSelection requires local credentials; choose a model available in this workspace." };
  }
  if (selection.source === "account" && !(args.harnessId && harnessUsesExternalAccount(args.harnessId))) {
    return { ok: false, error: "This modelSelection runs only on a client whose runtime has its own account, such as Claude web." };
  }
  if (!routingSelectionForModel(selection, args.model)) {
    return { ok: false, error: "modelSelection does not match the requested model or connection" };
  }
  return { ok: true, selection, requestSelection: selection };
}

function streamModelMatches(selection: ModelSelection, model: RailModel): boolean {
  // The picker saves custom:<slug>/<name> but streams custom:<slug>:<name>.
  // Only qualify the generic provider when the resolved route agrees with both.
  const row =
    selection.source === "org" && model.provider &&
    (model.provider === "custom" || selection.modelId.startsWith("custom:"))
      ? /^(custom:[^:/]+):(.+)$/.exec(String(model.id))
      : null;
  if (!row) return Boolean(routingSelectionForModel(selection, model));

  const [, providerKey, name] = row;
  if (
    model.provider !== "custom" ||
    model.orgProvider?.providerKey !== providerKey ||
    selection.modelId !== `${providerKey}/${name}`
  ) {
    return false;
  }
  return Boolean(
    routingSelectionForModel(selection, { ...model, provider: providerKey }),
  );
}

/** Authoritative fields shared by every hosted tool-loop request. */
export function streamSelectionFields(
  raw: unknown,
  model: RailModel,
  endpointPath: string,
  origin?: "backfill",
) {
  if (raw === undefined || raw === null) return {};
  const selection = backendModelSelection(assertModelSelection(raw));
  if (
    !selection ||
    selection.source !== (endpointPath === "/stream/org" ? "org" : "hosted") ||
    !streamModelMatches(selection, model)
  ) {
    throw new Error("modelSelection does not match the stream model or source");
  }
  return {
    model: selection.source === "org"
      ? wireModelIdForSelection(selection)
      : selection.modelId,
    modelSelection: selection,
    modelSelectionOrigin: origin,
    // The selection is the sole deployment authority, including when absent.
    nativeModelId: undefined,
  };
}

/**
 * TODAY's rail for an unlabelled model — the hosted-list check and nothing
 * else. Kept as its own function so the guard test can compare the new
 * decision against it for every bare id.
 */
export function todayTurnRail(model: RailModel): "hosted" | "own-key" {
  return isHostedModelDefinition({
    id: String(model.id),
    ...(model.provider !== undefined ? { provider: model.provider } : {}),
    ...(model.hosted !== undefined ? { hosted: model.hosted } : {}),
  })
    ? "hosted"
    : "own-key";
}

/**
 * THE routing decision. With a selection, its `source` decides; without one,
 * today's hosted-list check does (see the module table).
 */
export function decideTurnRail(args: {
  selection?: RequestedModelSelection;
  model: RailModel;
}): TurnRail {
  const { selection } = args;
  if (!selection) return todayTurnRail(args.model);
  switch (selection.source) {
    case "hosted":
      return "hosted";
    case "org":
      return "org";
    case "local":
      return "local";
    case "legacy":
      return "own-key";
    // The runtime's own vendor account pays; never MCPJam's credits.
    case "account":
      return "own-key";
  }
}

/**
 * The model definition every downstream check reads, made to agree with a
 * non-hosted selection: `hosted: false` is the one flag the hosted-list check
 * honours to move a model OFF MCPJam credits, so harness eligibility, skill
 * gating and the dispatch all see the same answer. A hosted selection, or no
 * selection, leaves the definition untouched.
 */
export function withSelectionRouting<T extends { hosted?: boolean }>(
  model: T,
  selection: RequestedModelSelection | undefined,
): T {
  if (!selection || selection.source === "hosted") return model;
  return model.hosted === false ? model : { ...model, hosted: false };
}

/**
 * The selection the backend may be sent as the body's `modelSelection`: a
 * `hosted` one on `/stream`, an `org` one on `/stream/org` and
 * `/stream/org/resolve`. A `local` selection names nothing the backend could
 * resolve, and a legacy one is never sent (`/stream` refuses it).
 */
export function forwardableSelection(
  selection: RequestedModelSelection | undefined,
): ModelSelection | undefined {
  if (!selection) return undefined;
  if (selection.source !== "hosted" && selection.source !== "org") {
    return undefined;
  }
  return selection;
}

/**
 * How a chat turn on a harness host runs, decided once for the web and MCP
 * chat routes so their routing, refusals and persisted spend cannot disagree.
 *
 *  - `externalAccount`: the runtime pays on the customer's own vendor account.
 *  - `orgSelection`: a brokered harness on the ORGANIZATION'S own key (its
 *    saved selection names an org connection on the harness's vendor), already
 *    narrowed: it is what the lease is minted for. Such a turn runs the REAL
 *    runtime, never the org-BYOK branch, which would run the emulated engine
 *    under the harness's name.
 *  - `orgStepUpResume`: a scope step-up resume on an org-key harness turn. A
 *    resume runs the emulated engine; on MCPJam's `/stream` it would spend
 *    MCPJam's credits past an org that requires its own keys, so it takes the
 *    org path (`/stream/org`) on the organization's key.
 *  - `usesFreePath`: the MCPJam path (an MCPJam-provided model, or a harness
 *    runtime) rather than the org-BYOK branch.
 *  - `modelSource`: whose spend the turn is.
 */
export type HarnessTurnRail = {
  externalAccount: boolean;
  orgSelection: OrgHarnessSelection | undefined;
  orgStepUpResume: boolean;
  usesFreePath: boolean;
  modelSource: "external-account" | "byok" | "mcpjam";
};

export function harnessTurnRail(args: {
  harness: string | undefined;
  model: { id: string; provider?: string; hosted?: boolean };
  selection: RequestedModelSelection | null | undefined;
  mcpjamProvided: boolean;
  stepUpResume: boolean;
}): HarnessTurnRail {
  const externalAccount =
    !!args.harness && harnessUsesExternalAccount(args.harness);
  const orgSelection =
    args.harness &&
    !externalAccount &&
    runsHarness({
      harness: args.harness,
      model: args.model,
      selection: args.selection,
    })
      ? orgHarnessSelection(args.selection)
      : undefined;
  const orgStepUpResume = !!orgSelection && args.stepUpResume;
  return {
    externalAccount,
    orgSelection,
    orgStepUpResume,
    usesFreePath:
      args.mcpjamProvided ||
      externalAccount ||
      (!!orgSelection && !orgStepUpResume),
    modelSource: externalAccount
      ? "external-account"
      : orgSelection
        ? "byok"
        : "mcpjam",
  };
}
