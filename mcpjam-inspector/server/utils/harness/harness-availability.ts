import { harnessToolApprovalRefusalReason } from "./harness-tool-approval";
export { harnessToolApprovalRefusalReason } from "./harness-tool-approval";
/**
 * Cheap, synchronous pre-flight for a harness-typed host (Claude Code | Codex).
 *
 * `runHarnessTurn` already fails closed deep in the stream when a prerequisite
 * is missing, but by then the UI has opened a turn and the error surfaces as a
 * raw mid-stream message. The chat-v2 routes call this BEFORE streaming so a
 * harness-typed host with an unavailable runtime gets one clear, friendly error
 * instead — and we never silently fall back to the emulated engine (that would
 * mislead the user into thinking they observed the real harness).
 *
 * Rules are driven by the adapter's declared CAPABILITIES (requiresComputer,
 * approval surfaces, MCP support), not hardcoded per-harness — so a new harness
 * gets the right gates for free. Only the cheap synchronous checks live here —
 * including the inspector-side BROKER DELIVERY kill switch (an env read). Broker
 * delivery is the only credential path, and this switch is the only emergency
 * stop for brokered runs: the backend has no broker or proxy flag (see
 * mcpjam-backend `docs/harness-broker-rollout.md`). Expensive runtime failures
 * (computer wake, E2B connect) stay in-turn fail-closed backstops.
 */
import { isComputersDataPlaneConfigured } from "../computers/control-plane-client.js";
import { HOSTED_MODE } from "../../config.js";
import { cloudExecutionContact } from "./harness-box.js";
import {
  getCanonicalModelId,
  hostedProviderFromCanonicalId,
} from "@/shared/types";
import { isRuntimeAccountModel } from "@/shared/model-provider";
import { isHostedModelDefinition } from "../../services/hosted-model-catalog.js";
import { harnessBrokerDeliveryEnabled } from "./harness-flags.js";
import {
  MODEL_REASONING_EFFORTS,
  type ModelReasoningEffort,
} from "@mcpjam/sdk/browser";
import {
  harnessOrgProviderUnsupportedReason,
  type HarnessModelPurpose,
  type HarnessKeyPolicy,
} from "@/shared/harness-model-support";
import {
  harnessRunsOnConnection,
  harnessTakesOrgKeys,
  harnessWireApi,
} from "@/shared/harness-connection-api";
import { isGatewayModelId } from "@/shared/harness-gateway-model";
import {
  HARNESS_DESCRIPTORS,
  harnessSurfaceRefusal,
  type HarnessSurface,
} from "@/shared/harness-descriptors";
import type {
  ModelConnectionRef,
  ModelSelection,
  RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import {
  getHarnessAdapter,
  type HarnessId,
  type HarnessRuntimeAdapter,
} from "./registry.js";

/**
 * Is this harness+model combination eligible to run on the REAL runtime?
 *
 * The one answer the DISPATCH sites must share — `assistant-turn`'s `useHarness`
 * and `web-chat-turn`'s MCPJam-free branch. They had it hand-written, and the
 * copies stopped being equivalent the moment a harness ran a model MCPJam does
 * not host: the preflight would approve a Cursor turn while the dispatch beside
 * it silently ran the EMULATED engine, so the product would report "Cursor CLI"
 * over a turn Cursor never touched. That is the worst failure this feature can
 * have — not an error, a wrong answer attributed to the wrong runtime — so the
 * decision lives here once.
 *
 * `checkHarnessRuntimeAvailable` below still spells the same two conditions out
 * separately, because it has to report WHICH one failed as a typed refusal
 * kind. A test asserts the two agree for every registered adapter.
 *
 * Two independent conditions, and an external-account harness is exempt from
 * BOTH because neither is about it:
 *
 *  - "MCPJam provides this model" — for a brokered harness the credential is
 *    MCPJam's, so a model MCPJam does not host cannot be paid for. An
 *    external-account harness pays on the customer's own account, and its host
 *    carries a sentinel (`cursor/auto`) that is deliberately NOT hosted.
 *  - "the runtime can run this model" — guards the silent substitution where a
 *    runtime falls back to its own default. An external-account adapter passes
 *    NO model at all, so there is nothing to substitute and nothing to check.
 *
 * What replaces them is ONE condition of its own, {@link
 * externalAccountHostModelRefusalReason}: the host's model must BE the
 * sentinel. An external-account host carrying an ordinary id is not a leniency
 * case, it is the same wrong answer from the other direction — the runtime
 * ignores the id and picks its own model while the session, the trace and the
 * eval metadata all record the id as the model that ran.
 *
 * A `false` here is a refusal on BOTH arms. There is no fallback to the
 * emulated engine: a turn asked to run a harness either runs that harness or
 * fails with the pre-flight's reason (`assistant-turn` throws it, via
 * {@link harnessModelRefusal}). Running a different engine under the harness's
 * name is the mis-attribution this rule exists to stop, whichever arm it
 * arrives through.
 */
export function harnessModelEligibleForRuntime(args: {
  adapter: HarnessRuntimeAdapter;
  /** The host's model id as configured (bare or provider-prefixed). */
  modelId: string;
  /** REQUIRED for a bare id to canonicalize; see the note on the preflight. */
  provider?: string;
  /** The picker's own-provider stamp; see `isHostedModelDefinition`. */
  hosted?: boolean;
  /** What the turn is for — decides whether an `unknown` (unverified) pair
   *  runs. Defaults to the strict reading (`eval`). */
  purpose?: HarnessModelPurpose;
}): boolean {
  return (
    harnessModelRefusal({
      adapter: args.adapter,
      model: { id: args.modelId, provider: args.provider, hosted: args.hosted },
      purpose: args.purpose ?? "eval",
    }).refusal === undefined
  );
}

/**
 * The harness-model purpose a turn's `sourceType` implies. Only Playground
 * chat (`direct`) may run an unverified harness × model pair; swarms, evals and
 * scenarios — and anything unlabelled — take the strict reading.
 */
export function harnessModelPurposeForSourceType(
  sourceType: string | undefined,
): HarnessModelPurpose {
  if (sourceType === "direct") return "chat";
  if (sourceType === "swarm") return "swarm";
  // An MCP Events trigger run is unattended and its results are reviewed
  // later, so it takes the strict (eval) reading, like anything unlabelled.
  if (sourceType === "event") return "eval";
  return "eval";
}

/**
 * The MODEL rules of the pre-flight, as a value both the pre-flight and the
 * dispatch read — so the refusal a turn throws is word-for-word the refusal the
 * pre-flight reports.
 *
 *  - external-account harness: the host must carry the runtime's sentinel
 *    ({@link externalAccountHostModelRefusalReason}); nothing else applies.
 *  - brokered harness: the model must be MCPJam-provided (`model-not-hosted`)
 *    OR the turn's saved selection names an org connection that serves the
 *    API this harness speaks (Claude Code and OpenCode: Anthropic Messages,
 *    Codex and Copilot CLI: OpenAI Responses), which runs on the
 *    organization's own key. Any other org connection is
 *    `model-provider-unsupported`; a local provider stays `model-not-hosted`.
 *    Then the harness-model evidence table at the adapter's pinned runtime
 *    version must admit the CANONICAL id for `purpose`: `unsupported` is
 *    refused (`model-unsupported`); `unknown` is refused for evals and swarms
 *    (`model-unverified`, "not verified for <harness> <version>") and allowed
 *    in Playground chat, where the same sentence comes back as `warning`.
 *  - a gateway selection (`custom:*`) skips the table here: the catalog model
 *    its entry maps to, and the APIs the gateway serves, are on the
 *    connection, which lease start reads and refuses with the backend's code
 *    and reason (on a box, `/reserve` does before anything is installed).
 */
export function harnessModelRefusal(args: {
  keyPolicy?: HarnessKeyPolicy;
  adapter: HarnessRuntimeAdapter;
  model: { id: string; provider?: string; hosted?: boolean };
  /** See `hostModelId` on {@link checkHarnessRuntimeAvailable}. */
  hostModelId?: string;
  purpose: HarnessModelPurpose;
  /** See `selection` on {@link checkHarnessRuntimeAvailable}. */
  selection?: RequestedModelSelection | null;
}): {
  refusal?: { kind: HarnessUnavailableKind; reason: string };
  warning?: string;
} {
  const { adapter } = args;
  if (adapter.webAccount) {
    // The vendor's app picks the model on the account; the host's model only
    // has to be the vendor's own, so a run is never recorded under another's.
    const verdict = adapter.modelSupport(
      getCanonicalModelId(args.hostModelId ?? args.model.id, args.model.provider),
    );
    return verdict.status === "supported"
      ? {}
      : { refusal: { kind: "model-unsupported", reason: verdict.reason } };
  }
  if (adapter.modelAccess === "external-account") {
    const reason = externalAccountHostModelRefusalReason({
      harnessId: adapter.id,
      modelId: args.hostModelId ?? args.model.id,
    });
    return reason ? { refusal: { kind: "model-unsupported", reason } } : {};
  }
  const orgSelection = orgHarnessSelection(args.selection);
  if (orgSelection) {
    // The backend resolves the connection id itself at lease start and
    // refuses a mismatch; this only spares the turn a doomed start.
    if (!orgSelectionServesHarness(adapter.id, args.model, orgSelection)) {
      return {
        refusal: {
          kind: "model-provider-unsupported",
          reason: harnessOrgProviderUnsupportedReason(adapter.id, args.keyPolicy ?? null),
        },
      };
    }
  } else if (!isHostedModelDefinition(args.model)) {
    return {
      refusal: {
        kind: "model-not-hosted",
        reason: harnessOrgProviderUnsupportedReason(adapter.id, args.keyPolicy ?? null),
      },
    };
  }
  if (orgSelection && isGatewayModelId(orgSelection.modelId)) return {};
  // Evidence is read on the CANONICAL id: an org row's own id is the native
  // one (`claude-sonnet-4-5`), which the table does not know.
  const verdict = adapter.modelSupport(
    orgSelection
      ? orgSelection.modelId
      : getCanonicalModelId(args.model.id, args.model.provider),
  );
  if (verdict.status === "supported") return {};
  if (verdict.status === "unsupported") {
    return { refusal: { kind: "model-unsupported", reason: verdict.reason } };
  }
  if (args.purpose === "chat") return { warning: verdict.reason };
  return { refusal: { kind: "model-unverified", reason: verdict.reason } };
}

/**
 * The saved selection when it names an organization connection, else
 * undefined. A local or hosted selection never runs on an org key.
 */
export type OrgHarnessSelection = ModelSelection & {
  source: "org";
  connectionRef: Extract<ModelConnectionRef, { kind: "orgProvider" }>;
};

export function orgHarnessSelection(
  selection: RequestedModelSelection | null | undefined,
): OrgHarnessSelection | undefined {
  return selection?.source === "org" &&
    selection.connectionRef?.kind === "orgProvider"
    ? (selection as OrgHarnessSelection)
    : undefined;
}

/**
 * Whether an org turn's connection serves the API `harnessId` speaks. The
 * connection is the resolved row's provider, or, for a caller that carries
 * only the selection, the provider the canonical id names
 * (`anthropic/claude-sonnet-4.5` → `anthropic`). When the row names one, the
 * provider the id names must serve that API too: otherwise the saved
 * selection is inconsistent with its row, and the turn is refused here rather
 * than at lease start.
 *
 * A gateway selection's id names the gateway, never the vendor of the model
 * behind it, so no creator prefix decides it: the gateway's APIs do. This
 * server does not hold them, so it admits any harness that takes organization
 * keys and speaks an API, and lease start judges the gateway.
 */
function orgSelectionServesHarness(
  harnessId: string,
  model: { provider?: string },
  selection: OrgHarnessSelection,
): boolean {
  if (isGatewayModelId(selection.modelId)) {
    return harnessTakesOrgKeys(harnessId) && harnessWireApi(harnessId) !== null;
  }
  const named = selection.modelId.includes("/")
    ? hostedProviderFromCanonicalId(selection.modelId)
    : undefined;
  const providerKey = model.provider ?? named;
  if (
    providerKey === undefined ||
    !harnessRunsOnConnection(harnessId, { providerKey })
  ) {
    return false;
  }
  return (
    !model.provider ||
    !named ||
    harnessRunsOnConnection(harnessId, { providerKey: named })
  );
}

/**
 * Will this turn run a BROKERED harness's real runtime? One predicate for the
 * chat routing (free path vs org BYOK path) and the persisted `modelSource`
 * (`harnessTurnRail`), so they cannot disagree about it. The emulated
 * cloud-skill tools read it for an org selection only: their hosted check also
 * covers an external-account harness, which this predicate excludes.
 *
 * True when a brokered harness is requested and the model either is
 * MCPJam-provided (the hosted rail) or comes from an org connection that
 * serves the harness's API. A turn on any other rail never runs the
 * harness; the preflight refuses it before it starts.
 */
export function runsHarness(args: {
  harness: string | undefined;
  model: { id: string; provider?: string; hosted?: boolean };
  selection?: RequestedModelSelection | null;
}): boolean {
  if (!args.harness) return false;
  const adapter = getHarnessAdapter(args.harness);
  if (adapter.modelAccess === "external-account") return false;
  const orgSelection = orgHarnessSelection(args.selection);
  return orgSelection
    ? orgSelectionServesHarness(adapter.id, args.model, orgSelection)
    : isHostedModelDefinition(args.model);
}

/**
 * The model rule that applies to an EXTERNAL-ACCOUNT harness, as a value the
 * pre-flight and the dispatch both read — returns the refusal copy, or
 * `undefined` when the combination is sound.
 *
 * The rule: the model must be the runtime's own sentinel. Cursor's adapter
 * passes NO model (`toNativeModel: () => undefined`) and Cursor Auto picks one
 * on the customer's account, so a host carrying `anthropic/claude-sonnet-4.5`
 * would run Cursor Auto while the session row, the trace and the eval metadata
 * all named Sonnet as the model that ran. Refused rather than silently
 * rewritten: the host configuration is wrong and only its owner can say what
 * they meant by it.
 *
 * WHICH id to pass is the whole subtlety, and it is a HOST question, not a turn
 * question — see `hostModelId` on the pre-flight. Nothing consumes the turn's
 * model on this arm, so validating the model a REQUEST supplied lets a caller
 * satisfy the rule by sending the sentinel in the body while the host itself
 * carries an ordinary id.
 *
 * Shared rather than spelled out twice because the two readers act on it
 * differently — one returns a typed refusal, the other throws — and two copies
 * of a condition drift. Same reasoning as
 * {@link harnessToolApprovalRefusalReason} below.
 */
export function externalAccountHostModelRefusalReason(args: {
  /** Taken by ID so a caller holding only the host's `harness` can ask too —
   *  the chat routes decide this BEFORE they have resolved any adapter. */
  harnessId: HarnessId;
  /** The model id to hold to the rule. See the note above on which one. */
  modelId: string;
  requestedModelId?: string;
}): string | undefined {
  const adapter = getHarnessAdapter(args.harnessId);
  if (adapter.modelAccess !== "external-account" || adapter.webAccount) return undefined;
  const modelId = isRuntimeAccountModel(args.modelId) ? args.requestedModelId : args.modelId;
  if (modelId === undefined || isRuntimeAccountModel(modelId)) return undefined;
  return (
    `The ${adapter.displayName} client cannot use "${modelId}". ` +
    "Choose a model from your organization's Cursor account."
  );
}

/**
 * Read a reasoning effort off an untyped value (a request field, a stored
 * setting). Anything that is not one of the SDK's known levels reads as absent:
 * an unknown string is not a request this gate can reason about, and the
 * closed validators upstream have already refused it where it matters.
 */
export function readReasoningEffort(
  value: unknown,
): ModelReasoningEffort | undefined {
  return typeof value === "string" &&
    (MODEL_REASONING_EFFORTS as readonly string[]).includes(value)
    ? (value as ModelReasoningEffort)
    : undefined;
}

/** The effort a saved `ModelSelection` carries (`settings.reasoningEffort`). */
export function selectionReasoningEffort(
  selection: unknown,
): ModelReasoningEffort | undefined {
  if (!selection || typeof selection !== "object") return undefined;
  const settings = (selection as { settings?: unknown }).settings;
  if (!settings || typeof settings !== "object") return undefined;
  return readReasoningEffort(
    (settings as { reasoningEffort?: unknown }).reasoningEffort,
  );
}

/**
 * The effort a turn asked for, from every place it can ride: the typed field,
 * else the top-level `extraBodyFields.reasoningEffort` (where
 * `resolveTurnRuntime`'s hosted branch puts a turn's own effort, and which
 * `/stream` prefers), else the saved selection forwarded with the turn
 * (`extraBodyFields.modelSelection`), else a typed `account` selection. One
 * reader for every harness check so a turn-level effort cannot be dropped by
 * one and refused by another.
 */
export function turnReasoningEffortOf(args: {
  reasoningEffort?: ModelReasoningEffort;
  extraBodyFields?: Record<string, unknown>;
  modelSelection?: { source?: unknown; settings?: unknown } | null;
}): ModelReasoningEffort | undefined {
  return (
    args.reasoningEffort ??
    readReasoningEffort(args.extraBodyFields?.reasoningEffort) ??
    selectionReasoningEffort(args.extraBodyFields?.modelSelection) ??
    // Never forwarded to the backend, an `account` selection rides typed.
    (args.modelSelection?.source === "account"
      ? selectionReasoningEffort(args.modelSelection) : undefined)
  );
}

/**
 * Why a harness turn must not run at this reasoning effort, or `undefined` when
 * it may.
 *
 * "Refuse, never drop": every harness turn used to build its runtime from the
 * model and credential alone, so a saved effort was silently ignored while the
 * record claimed it. The adapter now declares the efforts it is verified to
 * apply (`supportedReasoningEfforts`, empty until verified); anything else is
 * refused BEFORE any spend. One helper, called from the pre-flight gate, the
 * dispatch backstop and `runHarnessTurn`, so the three can never disagree.
 */
export function harnessReasoningEffortRefusalReason(args: {
  adapter: HarnessRuntimeAdapter;
  reasoningEffort?: ModelReasoningEffort;
  /**
   * The levels the turn's MODEL lists, when the caller has them (the catalog's
   * `supportedReasoningEfforts`). The adapter applying a level does not mean the
   * model accepts it (`xhigh` on `gpt-5-nano`), and that otherwise fails late at
   * the lease mint, after the sandbox is reserved. Absent ⇒ not checked here.
   */
  modelEfforts?: readonly string[];
}): string | undefined {
  const { adapter, reasoningEffort, modelEfforts } = args;
  if (reasoningEffort === undefined) return undefined;
  if (adapter.supportedReasoningEfforts.includes(reasoningEffort)) {
    if (modelEfforts && !modelEfforts.includes(reasoningEffort)) {
      return (
        `This model does not support the "${reasoningEffort}" reasoning effort.` +
        (modelEfforts.length > 0
          ? ` Choose ${modelEfforts.map((level) => `"${level}"`).join(" or ")}.`
          : " Remove the reasoning effort from this model.")
      );
    }
    return undefined;
  }
  const name = adapter.displayName;
  return adapter.supportedReasoningEfforts.length === 0
    ? `The ${name} client does not support the "${reasoningEffort}" reasoning effort. ` +
        "Remove the reasoning effort from this model or choose another client."
    : `The ${name} client does not support the "${reasoningEffort}" reasoning ` +
        `effort. Choose ${adapter.supportedReasoningEfforts.map((level) => `"${level}"`).join(" or ")}.`;
}

/**
 * Why a harness turn must not run with this system prompt, or `undefined`
 * when it may. A web client's app runs on its own instructions, and typed
 * into the user's message a prompt would change the chat being measured, so
 * it is refused rather than dropped. Called from the pre-flight gate and the
 * web turn itself, so the two can never disagree.
 */
export function harnessSystemPromptRefusalReason(args: {
  adapter: HarnessRuntimeAdapter;
  systemPrompt?: string;
}): string | undefined {
  const { adapter, systemPrompt } = args;
  if (!adapter.webAccount || !systemPrompt?.trim()) return undefined;
  return `${adapter.displayName} uses ${HARNESS_DESCRIPTORS[adapter.id].runtimeName}'s own instructions, so it can't take a system prompt. Clear this client's system prompt or choose another client.`;
}

/**
 * The approval half of this pre-flight, as a value both gate sites share.
 *
 * `runHarnessTurn` has to re-assert exactly these rules, because the eval,
 * synthetic and unified paths never call {@link checkHarnessRuntimeAvailable} —
 * and an approval rule that holds on the chat route but not on an eval run is
 * the silent bypass. Two hand-copied conditions would drift on the next
 * capability added, so the conditions live HERE and the turn calls this.
 *
 * Returns the refusal copy, or `undefined` when the combination is sound.
 *
 * Note the MCP arm is gated on the surface the adapter's MCP tools ACTUALLY run
 * on: `native` delivery runs them in-sandbox (`supportsMcpToolApproval`),
 * `host-executed` runs them on MCPJam's server as ordinary host tools
 * (`supportsHostExecutedToolApproval`). Reading the wrong one is the bypass this
 * function exists to make unrepresentable — Codex's MCP tools are host-executed,
 * so `supportsMcpToolApproval` says nothing about them.
 *
 * Who answers is not decided here. A run nobody can answer (an eval, a swarm,
 * an API turn) reaches this with the switch as its approval policy applies it
 * (`appliedToolApproval`), and MCPJam denies each request the runtime pauses
 * on, so the same capability rules hold for it.
 */

/**
 * Why a harness was refused, as a value rather than a sentence.
 *
 * `reason` is the human copy and changes freely with the wording; `kind` is
 * what code branches on. Callers need the distinction: eval admission runs
 * this gate twice — once from the host config alone, before the run's per-case
 * models are known — and has to tell a MODEL refusal (re-decide it later, with
 * the real models) from a host-level one (final either way). Matching that on
 * the message text made a copy edit silently change admission behaviour.
 */
export type HarnessUnavailableKind =
  /** The runtime's descriptor declares it does not run on this surface. */
  | "surface-unsupported"
  | "broker-disabled"
  | "enterprise-policy"
  | "computers-unconfigured"
  | "tool-approval"
  | "model-not-hosted"
  /** An organization connection that does not serve this harness's API (an
   *  OpenAI connection on Claude Code, say). */
  | "model-provider-unsupported"
  | "model-unsupported"
  /** The evidence table has not verified this model on the harness's runtime
   *  version. Refused for evals and swarms; chat runs it with a warning. */
  | "model-unverified"
  /** A saved setting (today: reasoning effort) the harness adapter has not
   *  verified it can apply. A property of the HOST's selection, not of the
   *  model, so it is final at the first admission pass. */
  | "setting-unsupported";

/**
 * The HTTP status a chat route answers an unavailable harness with.
 *
 * 422 when the turn itself is the problem — its host's settings, its model,
 * its approval gate: the request is well-formed and retrying it changes
 * nothing. 503 for the two OPERATOR states — broker delivery switched off, or
 * this server not configured as a computers data plane: the request is fine,
 * the server is not ready for it, and it will work once an operator fixes that.
 */
export function harnessUnavailableHttpStatus(
  kind: HarnessUnavailableKind,
): 422 | 503 {
  return kind === "broker-disabled" || kind === "computers-unconfigured"
    ? 503
    : 422;
}

export type HarnessAvailability =
  /** `warning`: the turn may run, but the reader should be told something —
   *  today only an unverified harness × model pair in Playground chat. */
  | { ok: true; warning?: string }
  | { ok: false; kind: HarnessUnavailableKind; reason: string };

export function checkHarnessRuntimeAvailable(args: {
  mcpClient?: "mcpjam" | "harness";
  /** The harness this host runs — selects the capability set. */
  harnessId: HarnessId;
  /** Where the turn runs. Guests are decided by the backend's capability map,
   *  and `local` comes from `localExecution`. */
  surface: Exclude<HarnessSurface, "guests" | "local">;
  /** The host's switch as the surface's approval policy applies it
   *  (`appliedToolApproval`): off for evals and the API. With it on, a runtime
   *  that cannot pause where its tools run is refused (capability-driven). */
  requireToolApproval: boolean;
  /** Whether the host has any selected MCP servers. No longer a refusal on its
   *  own — every harness delivers them — but it still selects which approval
   *  capability has to hold. */
  hasSelectedMcpServers: boolean;
  /**
   * The host's RESOLVED model — id plus provider, exactly as the turn resolved
   * it (`ModelDefinition`).
   *
   * Both model rules are derived HERE, from this one input, rather than taken
   * as pre-computed booleans. That is deliberate and was learned twice: with
   * `modelEligible` and a canonical `modelId` as separate parameters, every
   * call site had to independently remember to pass the provider to
   * `isHostedCatalogModel` AND to canonicalize before `supportsModel` — and a
   * caller that forgot either one failed in a DIFFERENT direction (omit the
   * provider and a bare hosted id like `gpt-5-nano` reads as non-hosted and is
   * wrongly refused; skip eligibility entirely and a BYOK model is wrongly
   * admitted and then silently runs emulated). Deriving both from the resolved
   * definition makes the two answers consistent by construction.
   */
  model: {
    id: string;
    provider?: string;
    hosted?: boolean;
    /** The model's own effort levels (catalog), when known. */
    supportedReasoningEfforts?: readonly string[];
  };
  /**
   * The host's CONFIGURED model id, before any body or per-case override.
   *
   * Read ONLY by the external-account rule, because that rule asks a question
   * about the HOST rather than about the turn: does this host carry the
   * runtime's sentinel? Every other rule here is about the model that will
   * actually run, which is what `model` above is.
   *
   * The distinction is load-bearing on the interactive rails, where a request
   * body supplies its own model. Holding the external-account rule to `model`
   * let a caller satisfy it by POSTing `cursor/auto` while the host itself
   * carried an ordinary id — the mis-configured host the rule exists to refuse,
   * entered from the other side.
   *
   * ABSENT ⇒ the host pinned no model and `model.id` is held to the rule
   * instead. That is the honest fallback, not a bypass: with nothing pinned,
   * the turn's own model is the only thing this host can be said to run, so a
   * sentinel body is a true description and an ordinary one is still refused.
   */
  hostModelId?: string;
  /**
   * Whether the host's enterprise-managed authorization policy is on. The
   * harness reaches MCP servers through the signed-proxy route
   * (`routes/web/harness-mcp.ts`), whose Convex-minted token carries only
   * `{projectId, serverId}` — no host — so that route CANNOT resolve or
   * enforce the policy, and an unregistered `auto` server would silently
   * take the discover/OAuth path instead of failing closed. Rather than let
   * a harness turn bypass enforcement, reject the combination here. Lifting
   * this requires threading the policy through the harness proxy token
   * claims (a hand-mirrored Convex↔inspector contract — separate PR).
   */
  xaaEnterprisePolicyOn?: boolean;
  /**
   * The turn will run the harness on the USER'S OWN MACHINE.
   *
   * When true, the computers-data-plane check below does not apply: that check
   * asks whether this server can reserve and wake an E2B box, and a local turn
   * never does either. Everything else — the model rules, the approval
   * capability, the enterprise-policy refusal — applies unchanged, because
   * those are properties of the harness and the host, not of where it runs.
   *
   * Whether the LOCAL target is itself usable is a separate and much longer
   * question (kill switch, actor, platform, runtime digest, workspace grant,
   * consent), answered by `resolveLocalHarnessAvailability` — the single
   * chokepoint — rather than duplicated here.
   */
  localExecution?: boolean;
  /**
   * What the turn is for. Decides what an `unknown` harness × model verdict
   * means: refused for `eval` / `swarm` (results someone will compare), run
   * with a `warning` for Playground `chat`. Defaults to `eval` — the strict
   * reading — so a caller that forgets to say is never the lenient one.
   */
  purpose?: HarnessModelPurpose;
  /**
   * The reasoning effort this turn will run at (the request's, else the
   * host's saved selection). Refused with `setting-unsupported` when the
   * adapter has not verified it, rather than silently not applied.
   */
  reasoningEffort?: ModelReasoningEffort;
  /**
   * The host's system prompt, when the caller has it. Refused with
   * `setting-unsupported` for a runtime that can't take one. Absent ⇒ not
   * checked here; the turn still refuses it.
   */
  systemPrompt?: string;
  /**
   * The turn's saved model selection, when it has one. A `source: 'org'`
   * selection naming a connection that serves this harness's API is
   * admitted on the organization's own key instead of `model-not-hosted`;
   * the backend resolves the connection id authoritatively at lease start.
   */
  selection?: RequestedModelSelection | null;
}): HarnessAvailability {
  // The SAME arm the turn will run: local Codex is always the app-server
  // adapter, so asking the hosted default here would refuse an approval-gated
  // local Codex turn the turn itself can serve.
  const adapter = getHarnessAdapter(args.harnessId);
  const name = adapter.displayName;

  // Whether the runtime runs here at all comes first: every other rule is
  // about a turn this surface could run.
  const surfaceRefusal =
    harnessSurfaceRefusal(args.harnessId, args.surface) ??
    (args.localExecution === true
      ? harnessSurfaceRefusal(args.harnessId, "local")
      : undefined);
  if (surfaceRefusal) {
    return { ok: false, kind: "surface-unsupported", reason: surfaceRefusal };
  }

  // Does MCPJam supply this runtime's model credential, or does the runtime
  // authenticate on the CUSTOMER's own provider account? Three checks below
  // apply only to the former, and each would be actively wrong for the latter
  // (see `HarnessModelAccess`): the broker kill switch, "MCPJam-provided models
  // only", and per-runtime model support.
  const brokered = adapter.modelAccess !== "external-account";

  // Broker delivery is the ONLY credential path for a BROKERED harness
  // (COMP-23) — with the kill switch off, no such turn can obtain model access,
  // so fail here with one clear pre-stream error instead of a raw mid-turn
  // throw. An external-account harness has no broker to disable: refusing it
  // for this would be switching off a path it never uses.
  if (brokered && !harnessBrokerDeliveryEnabled()) {
    return {
      ok: false,
      kind: "broker-disabled",
      reason:
        `${name} can’t access the credentials needed to use this model. ${cloudExecutionContact()}${HOSTED_MODE ? "" : " to check the model credentials"}. You can also switch clients.`,
    };
  }

  if (args.xaaEnterprisePolicyOn) {
    return {
      ok: false,
      kind: "enterprise-policy",
      reason:
        `The ${name} client does not support your organization's authorization policy. ` +
        "Choose a client that supports this policy or contact your organization admin.",
    };
  }

  if (
    adapter.requiresComputer &&
    args.localExecution !== true &&
    !isComputersDataPlaneConfigured()
  ) {
    return {
      ok: false,
      kind: "computers-unconfigured",
      reason:
        `The ${name} client needs a cloud computer, which is unavailable right now. ` +
        `${cloudExecutionContact()} to enable cloud execution.`,
    };
  }

  // Approval is gated against the surfaces the host actually uses, by the same
  // helper `runHarnessTurn`'s backstop calls — so the pre-flight and the turn
  // can never disagree about which combinations are sound.
  const approvalRefusal = harnessToolApprovalRefusalReason({
    adapter,
    mcpClient: args.mcpClient,
    requireToolApproval: args.requireToolApproval,
    hasSelectedMcpServers: args.hasSelectedMcpServers,
  });
  if (approvalRefusal) {
    return { ok: false, kind: "tool-approval", reason: approvalRefusal };
  }

  const effortRefusal = harnessReasoningEffortRefusalReason({
    adapter,
    ...(args.reasoningEffort !== undefined
      ? { reasoningEffort: args.reasoningEffort }
      : {}),
    ...(args.model.supportedReasoningEfforts
      ? { modelEfforts: args.model.supportedReasoningEfforts }
      : {}),
  });
  if (effortRefusal) {
    return { ok: false, kind: "setting-unsupported", reason: effortRefusal };
  }
  const promptRefusal = harnessSystemPromptRefusalReason({
    adapter,
    systemPrompt: args.systemPrompt,
  });
  if (promptRefusal) {
    return { ok: false, kind: "setting-unsupported", reason: promptRefusal };
  }

  // There is no MCP gate. Every adapter delivers the host's selected servers
  // one way or the other (`HarnessMcpDelivery`: `native` config in the sandbox,
  // or `host-executed` tools MCPJam runs itself), so "this harness can't do MCP
  // at all" is no longer a representable state — the refusal it produced (kind
  // `mcp-servers`, which blocked every Codex host with a server attached, and
  // therefore every Codex eval) is gone with it.

  // Model eligibility: harness runtimes authenticate via the MCPJam gateway
  // credential or, for an org selection on the harness's own vendor, the
  // organization's key — never a local key. A non-eligible model can't run
  // the real runtime,
  // so fail closed here rather than degrade to emulated and mislead the user.
  // Derived, not passed: `isHostedCatalogModel` canonicalizes internally but
  // needs the PROVIDER to do it, and `supportsModel` needs the canonical form.
  // One resolution, used for both.
  //
  // BOTH are skipped for an external-account harness, and not as a leniency:
  // the model MCPJam knows about is not the model that runs. Cursor's adapter
  // passes no model at all and Cursor Auto picks one on the customer's own
  // account, so "is this an MCPJam-hosted model?" and "can the runtime run it?"
  // are questions about a value nothing consumes. Answering them would refuse
  // every Cursor host — its own catalog model is the `cursor/auto` sentinel,
  // which is deliberately not an MCPJam-hosted model. They are replaced by one
  // rule of their own rather than by nothing: the model must be the runtime's
  // own sentinel, held to the HOST's configured id (falling back to the turn's
  // model only when the host pinned none — nothing consumes the turn's model on
  // this arm, so validating it would let a request satisfy the rule by sending
  // `cursor/auto` in the body while the host carried an ordinary id).
  //
  // The brokered rules: MCPJam-provided (the harness authenticates with the
  // MCPJam gateway credential, not org BYOK), then the harness-model evidence
  // table at the adapter's pinned runtime version — so a model the runtime
  // would silently swap for its own default, or run without tools, is refused
  // rather than degraded to emulated. All of it lives in `harnessModelRefusal`
  // because the DISPATCH (`assistant-turn`) must reach the identical verdict.
  const modelVerdict = harnessModelRefusal({
    adapter,
    model: args.model,
    ...(args.hostModelId !== undefined ? { hostModelId: args.hostModelId } : {}),
    purpose: args.purpose ?? "eval",
    ...(args.selection ? { selection: args.selection } : {}),
  });
  if (modelVerdict.refusal) {
    return { ok: false, ...modelVerdict.refusal };
  }
  if (modelVerdict.warning) {
    return { ok: true, warning: modelVerdict.warning };
  }

  return { ok: true };
}
