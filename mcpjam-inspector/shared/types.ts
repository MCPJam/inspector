// Shared types between client and server
import {
  modelRejectsTemperature,
  type ModelReasoningEffort,
} from "@mcpjam/sdk/browser";

import { HOSTED_MODEL_IDS } from "./hosted-model-ids.generated";
import { MODEL_ID_PREFIX_ALIASES } from "./model-id-prefix-aliases";
import type { GatewayApi } from "./gateway-connection";

import type {
  AuthMethod,
  IdentityAssertionFormat,
  RegistrationMode,
  XaaClientAuthMethod,
} from "./xaa";

// Legacy server config (keeping for compatibility)
export interface ServerConfig {
  id: string;
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

// Chat and messaging types
export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: Date;
  attachments?: Attachment[];
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
  metadata?: MessageMetadata;
}

export interface ToolCall {
  id: string | number;
  name: string;
  parameters: Record<string, any>;
  timestamp: Date;
  status: "pending" | "executing" | "completed" | "error";
  result?: any;
  error?: string;
}

export interface Attachment {
  id: string;
  name: string;
  url: string;
  contentType: string;
  size?: number;
}

export interface ToolResult {
  id: string;
  toolCallId: string;
  result: any;
  error?: string;
  timestamp: Date;
}

export interface MessageMetadata {
  createdAt: string;
  editedAt?: string;
  regenerated?: boolean;
  tokens?: {
    input: number;
    output: number;
  };
}

export interface ChatState {
  messages: ChatMessage[];
  isLoading: boolean;
  error?: string;
  connectionStatus: "connected" | "disconnected" | "connecting";
}

export interface ChatActions {
  sendMessage: (content: string, attachments?: Attachment[]) => Promise<void>;
  editMessage: (messageId: string, newContent: string) => Promise<void>;
  regenerateMessage: (messageId: string) => Promise<void>;
  deleteMessage: (messageId: string) => void;
  clearChat: () => void;
  stopGeneration: () => void;
}

export interface MCPToolCall extends ToolCall {
  serverId: string;
  serverName: string;
}

export interface MCPToolResult extends ToolResult {
  serverId: string;
}

export type ChatStatus = "idle" | "typing" | "streaming" | "error";

export interface StreamingMessage {
  id: string;
  content: string;
  isComplete: boolean;
}

// Model definitions
export type ModelProvider =
  | "anthropic"
  | "azure"
  | "bedrock"
  | "openai"
  | "ollama"
  | "deepseek"
  | "google"
  | "meta"
  | "xai"
  | "mistral"
  | "moonshotai"
  | "openrouter"
  | "z-ai"
  | "minimax"
  | "qwen"
  // Not a model provider a customer configures a BYOK key for (that is
  // `OrgModelProvider`) — it is who SERVES the model for a Cursor CLI harness
  // turn: the request runs on the customer's own Cursor account. Registered so
  // the `cursor/auto` sentinel classifies honestly instead of falling through
  // the bare-id rule to `ollama` and stamping eval metadata with a provider
  // nothing ran on.
  | "cursor"
  | "custom";

// The MCPJam-hosted ("free") model ids — the billing seed. Sourced from the
// checked-in generated snapshot (emitted by the backend model-catalog
// generator), no longer hand-maintained. The server-side hosted-model catalog
// PRE-SEEDS its dynamic cache from this list, so the union of (seed ∪ backend
// catalog) keeps billing classification correct even when the catalog is
// empty/unreachable (a cold start still bills hosted models to MCPJam credits).
export const MCPJAM_PROVIDED_MODEL_IDS: string[] = [...HOSTED_MODEL_IDS];

// Guests are no longer model-curated: every hosted model is guest-allowed and
// the backend enforces spend caps rather than an allowlist. Retained as an
// alias of the full provided set for the snapshot/offline classification path
// (`isMCPJamGuestAllowedModel`); the live catalog's per-model `guestAllowed`
// flag (now always true) is the authoritative source when available.
const MCPJAM_GUEST_ALLOWED_MODEL_IDS: string[] = [...MCPJAM_PROVIDED_MODEL_IDS];

/** Minimal shape `getCanonicalModelId` matches against — `SUPPORTED_MODELS`
 * satisfies it, and so does a `ModelDefinition[]` derived from the backend
 * catalog. */
export type CanonicalModelCandidate = { id: string | Model; provider: string };

/** Derive the provider key from a canonical hosted id's prefix. */
export function hostedProviderFromCanonicalId(id: string): string {
  const slash = id.indexOf("/");
  const prefix = (slash > 0 ? id.slice(0, slash) : id).toLowerCase();
  // Prefixes whose provider key differs (`x-ai` → `xai`); the rest verbatim.
  return MODEL_ID_PREFIX_ALIASES[prefix] ?? prefix;
}

// The hosted snapshot projected to `{ id, provider }` so `getCanonicalModelId`
// can still map a BARE hosted id (e.g. "gpt-5-nano" + provider "openai") to its
// prefixed form now that the hosted display rows are gone from SUPPORTED_MODELS.
const HOSTED_CANONICAL_CANDIDATES: CanonicalModelCandidate[] =
  HOSTED_MODEL_IDS.map((id) => ({
    id,
    provider: hostedProviderFromCanonicalId(id),
  }));

export const getCanonicalModelId = (
  modelId: string,
  provider?: string,
  /**
   * Extra known models to canonicalize against (unioned with the static
   * `SUPPORTED_MODELS`). The client injects the dynamic backend catalog ∪ BYOK
   * list here so catalog-only ids canonicalize correctly; defaults to `[]`, so
   * every server/shared caller keeps the exact prior static behavior.
   */
  extraModels: readonly CanonicalModelCandidate[] = [],
): string => {
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) {
    return normalizedModelId;
  }

  // BYOK statics (SUPPORTED_MODELS) + the hosted snapshot candidates (hosted
  // display rows were removed from SUPPORTED_MODELS) + any injected catalog.
  const knownModels: readonly CanonicalModelCandidate[] =
    extraModels.length > 0
      ? [...SUPPORTED_MODELS, ...HOSTED_CANONICAL_CANDIDATES, ...extraModels]
      : [...SUPPORTED_MODELS, ...HOSTED_CANONICAL_CANDIDATES];

  const normalizedProvider = provider?.trim().toLowerCase();

  // When a provider is supplied, prefer hosted/prefixed matches first so
  // bare ids (e.g. "gpt-4o-mini" — BYOK) don't shadow their hosted
  // counterparts (e.g. "openai/gpt-4o-mini" — MCPJam-provided).
  if (normalizedProvider) {
    const providerModels = knownModels.filter(
      (model) => model.provider.toLowerCase() === normalizedProvider,
    );

    // If the caller didn't already pass a prefixed id, look for a prefixed
    // (hosted) match first within this provider — bare ids must not win here.
    const prefixedMatch = !normalizedModelId.includes("/")
      ? providerModels.find((model) =>
          String(model.id).endsWith(`/${normalizedModelId}`),
        )
      : undefined;

    const providerScopedMatch =
      prefixedMatch ??
      providerModels.find((model) => String(model.id) === normalizedModelId);

    if (providerScopedMatch) {
      return String(providerScopedMatch.id);
    }
  }

  const exactMatch = knownModels.find(
    (model) => String(model.id) === normalizedModelId,
  );
  if (exactMatch) {
    return String(exactMatch.id);
  }

  return normalizedModelId;
};

export const isMCPJamProvidedModel = (
  modelId: string,
  provider?: string,
): boolean => {
  return MCPJAM_PROVIDED_MODEL_IDS.includes(
    getCanonicalModelId(modelId, provider),
  );
};

export const isMCPJamGuestAllowedModel = (
  modelId: string,
  provider?: string,
): boolean => {
  return MCPJAM_GUEST_ALLOWED_MODEL_IDS.includes(
    getCanonicalModelId(modelId, provider),
  );
};

/**
 * Whether a `temperature` may be sent for this model. False means the field has
 * to be omitted from the request entirely, not sent as a default or as null.
 *
 * Which Anthropic ids reject the sampling parameters lives in `@mcpjam/sdk`
 * ({@link modelRejectsTemperature}) rather than here, because the SDK's
 * `HostRunner` builds its own provider request and needs the same answer. The
 * GPT-5 and own-key GPT-6 carve-outs stay inspector-side: neither is a Claude
 * family, so the SDK predicate has nothing to say about them.
 *
 * Hosted (MCPJam-provided) ids answer the same way as own-provider ones. They
 * used to be exempted on the grounds that the backend owns the request body it
 * sends upstream, but it does not strip the field — it substitutes 0.7 for a
 * non-numeric one — so `anthropic/claude-opus-4.7`, `4.8`, `claude-sonnet-5`
 * and `claude-fable-5` were 400ing on every hosted turn. Omitting it here is
 * the half we own; the backend has to stop defaulting for those models too.
 */
export const modelSupportsTemperature = (modelId: string | Model): boolean => {
  const id = String(modelId);
  // Bare GPT-6 ids reach OpenAI through the AI SDK, which drops temperature at
  // the default effort; hosted `openai/gpt-6-*` rows answer from their catalog.
  // A legacy host pin of bare `gpt-6-luna` bills to MCPJam and answers false too.
  if (id.includes("gpt-5") || id.startsWith("gpt-6")) {
    return false;
  }
  return !modelRejectsTemperature(id);
};

/**
 * The same question for a catalog row rather than a bare id, so hosted models
 * can answer from the metadata the backend already sends instead of only from
 * their id.
 *
 * Catalog metadata may only *withdraw* temperature, never restore it: the id
 * predicate encodes Anthropic families that answer a 400, and a catalog row
 * claiming `temperature` for one of those is stale, not news. What the metadata
 * adds is the models no id pattern covers: the reasoning families that reject
 * sampling for reasons unrelated to being Claude, which today only `gpt-5`
 * and bare `gpt-6` ids catch by name.
 *
 * Only a COMPLETE parameter list may withdraw it
 * (`supportedParametersComplete`, set when the backend read the Gateway's full
 * list). A partial list says what the catalog happened to record, not what the
 * model rejects: the legacy DTO sent `['structured_outputs']` for every hosted
 * model, which read as "no temperature" stripped it from all of them. Absent,
 * empty and partial lists therefore all mean "no metadata". BYOK, org, Ollama
 * and custom rows never carry a list.
 */
export const modelDefinitionSupportsTemperature = (
  model: ModelDefinition,
): boolean => {
  if (!modelSupportsTemperature(model.id)) {
    return false;
  }
  if (model.supportedParametersComplete !== true) {
    return true;
  }
  const params = model.supportedParameters ?? [];
  return params.includes("temperature");
};

/**
 * Status of one catalog observation. `supported`/`unsupported`/`unknown` answer
 * a yes/no capability (tools, vision, temperature, OpenRouter ZDR); `all`,
 * `some`, `none` answer how many of a model's Gateway endpoints honor a data
 * policy (ZDR, no training).
 */
export type ModelObservationStatus =
  | "supported"
  | "unsupported"
  | "unknown"
  | "all"
  | "some"
  | "none";

export type ModelObservationSource =
  | "gateway-catalog"
  | "openrouter-zdr"
  | "measured";

/** One observed fact about a model, with where and when it was observed. */
export interface ModelObservation {
  status: ModelObservationStatus;
  source?: ModelObservationSource | (string & {});
  /** Epoch ms. */
  observedAt?: number;
}

/**
 * Capability and data-policy observations the backend catalog carries per
 * hosted model. Every key is optional: an absent observation means
 * "unknown", never "unsupported".
 */
export interface ModelObservations {
  tools?: ModelObservation;
  vision?: ModelObservation;
  temperature?: ModelObservation;
  openRouterZdr?: ModelObservation;
  gatewayZdr?: ModelObservation;
  gatewayNoTraining?: ModelObservation;
}

export type ModelObservationKey = keyof ModelObservations;

/** Yes/no reading of an observation; absent reads as `unknown`. */
export type ModelCapabilityStatus = "supported" | "unsupported" | "unknown";

/**
 * Collapse an observation to supported / unsupported / unknown. `all` counts
 * as supported and `none` as unsupported; `some` stays unknown because it
 * depends on which endpoint serves the request.
 */
export const modelObservationStatus = (
  model: Pick<ModelDefinition, "observations">,
  key: ModelObservationKey,
): ModelCapabilityStatus => {
  const status = model.observations?.[key]?.status;
  if (status === "supported" || status === "all") return "supported";
  if (status === "unsupported" || status === "none") return "unsupported";
  return "unknown";
};

export interface ModelDefinition {
  id: Model | string;
  name: string;
  /**
   * Known provider keys keep autocomplete; `string` is accepted so a brand-new
   * backend-catalog provider (e.g. "alibaba", "nvidia") renders on its own with
   * no code change — the whole point of sourcing the picker from the catalog.
   */
  provider: ModelProvider | (string & {});
  /** Set when provider === "custom" to identify which custom provider to use */
  customProviderName?: string;
  contextLength?: number;
  disabled?: boolean;
  disabledReason?: string;
  /**
   * True when the model comes from the MCPJam backend hosted catalog (billed to
   * MCPJam credits). Drives `isMCPJamProvidedModelMenuItem` and the free/paid
   * locks.
   *
   * Explicitly false on every own-provider picker row, including dynamic
   * OpenRouter, Bedrock, Ollama and custom models. IDs can overlap the hosted
   * catalog; provider + ID alone cannot recover the user's credential choice.
   * The server treats false as a BYOK opt-out, while true still requires a
   * hosted catalog match. Omitted preserves legacy ID-based classification.
   */
  hosted?: boolean;
  /**
   * Set on own-provider rows built from an organization's provider config:
   * the org connection that serves the row. `id` is the provider row's id
   * when the visible config exposes it — a saved `source: "org"` model
   * selection references the connection by that id, never by name.
   */
  orgProvider?: { providerKey: string; id?: string };
  /**
   * Set on rows from an organization gateway (`custom:*`): the APIs it
   * serves, where its calls come from, and the catalog model this row's
   * gateway model maps to (absent when unmapped). Harness pickers judge the
   * row on these (`gatewayHarnessModel`).
   */
  gateway?: {
    providerKey: string;
    apis: readonly GatewayApi[];
    runtimeLocation?: "cloud" | "local";
    modelId?: string;
  };
  /**
   * The id the provider API is called with, when it is chosen explicitly
   * rather than being the row id: the deployment name of an org Azure OpenAI
   * row. Copied to the saved selection's `nativeModelId` by the selection
   * builder (`model-selection.ts`), and sent with the request.
   */
  nativeModelId?: string;
  /**
   * Whether MCPJam serves this hosted model to signed-out guests. Sourced from
   * the catalog DTO; absent → treated as guest-gated (locked for guests).
   */
  guestAllowed?: boolean;
  /**
   * Request parameters the backend catalog reports this model accepting
   * (OpenRouter's `supported_parameters`). Only hosted rows carry it — BYOK,
   * org, Ollama and custom models arrive without it. Read by
   * {@link modelDefinitionSupportsTemperature}, which treats absent or empty
   * as "no metadata" rather than "accepts nothing".
   */
  supportedParameters?: string[];
  /**
   * True only when `supportedParameters` is the provider's full list (the
   * backend read it from the Gateway catalog). Only then may the list withdraw
   * temperature; see {@link modelDefinitionSupportsTemperature}.
   */
  supportedParametersComplete?: boolean;
  /** Epoch ms the model was released, from the catalog. Drives newest-first. */
  releasedAt?: number;
  /** Epoch ms the provider retires the model. Drives the "Retiring" tag. */
  deprecatedAt?: number;
  /** Catalog capability/data-policy observations (hosted rows only). */
  observations?: ModelObservations;
  /**
   * Whether the free daily allowance may buy this hosted model. Only an
   * explicit `false` locks it for free-tier-only subjects.
   */
  freeTierEligible?: boolean;
  /** Whether the catalog admits this hosted model as an eval judge. */
  judgeEligible?: boolean;
  /**
   * Reasoning efforts the hosted catalog lists for this model (`/stream`
   * accepts exactly these). Absent = the catalog did not say, which is NOT
   * "none": the control stays hidden either way (unknown is never guessed).
   */
  supportedReasoningEfforts?: ModelReasoningEffort[];
  /**
   * Epoch ms of the catalog read that produced this row's observations. Its
   * presence is what makes an absent observation mean "observed as unknown"
   * rather than "a catalog that predates observations"; pickers only act on
   * observations when it is set.
   */
  catalogObservedAt?: number;
  /**
   * Picker annotation: required capabilities the catalog has not verified for
   * the surface's workload. Set by `applyWorkloadCapabilityLocks`.
   */
  unverifiedCapabilities?: ModelObservationKey[];
  /** Picker annotation: a non-blocking warning shown on the row. */
  warningReason?: string;
}

export enum Model {
  CLAUDE_FABLE_5 = "claude-fable-5",
  CLAUDE_OPUS_5 = "claude-opus-5",
  CLAUDE_SONNET_5 = "claude-sonnet-5",
  CLAUDE_OPUS_4_8 = "claude-opus-4-8",
  CLAUDE_OPUS_4_7 = "claude-opus-4-7",
  CLAUDE_OPUS_4_6 = "claude-opus-4-6",
  CLAUDE_SONNET_4_6 = "claude-sonnet-4-6",
  CLAUDE_SONNET_4_5 = "claude-sonnet-4-5",
  CLAUDE_HAIKU_5_5 = "claude-haiku-5-5",
  CLAUDE_HAIKU_4_5 = "claude-haiku-4-5",
  GPT_4_1 = "gpt-4.1",
  GPT_4_1_MINI = "gpt-4.1-mini",
  GPT_4_1_NANO = "gpt-4.1-nano",
  GPT_4O = "gpt-4o",
  GPT_4O_MINI = "gpt-4o-mini",
  GPT_5 = "gpt-5",
  GPT_5_MINI = "gpt-5-mini",
  GPT_5_NANO = "gpt-5-nano",
  GPT_5_PRO = "gpt-5-pro",
  GPT_5_CODEX = "gpt-5-codex",
  GPT_5_1 = "gpt-5.1",
  GPT_5_1_CODEX = "gpt-5.1-codex",
  GPT_5_1_CODEX_MINI = "gpt-5.1-codex-mini",
  GPT_5_6_LUNA = "gpt-5.6-luna",
  GPT_5_6_SOL = "gpt-5.6-sol",
  GPT_5_6_TERRA = "gpt-5.6-terra",
  GPT_6_LUNA = "gpt-6-luna",
  DEEPSEEK_CHAT = "deepseek-chat",
  DEEPSEEK_REASONER = "deepseek-reasoner",
  // Google Gemini models
  GEMINI_2_5_PRO = "gemini-2.5-pro",
  GEMINI_2_5_FLASH = "gemini-2.5-flash",
  GEMINI_2_0_FLASH_EXP = "gemini-2.0-flash-exp",
  // Mistral models
  MISTRAL_LARGE_LATEST = "mistral-large-latest",
  MISTRAL_SMALL_LATEST = "mistral-small-latest",
  MISTRAL_SMALL_2603 = "mistral-small-2603",
  MISTRAL_MEDIUM_3_5 = "mistral-medium-3-5",
  MISTRAL_LARGE_2512 = "mistral-large-2512",
  DEVSTRAL_2512 = "devstral-2512",
  CODESTRAL_LATEST = "codestral-latest",
  MINISTRAL_8B_LATEST = "ministral-8b-latest",
  MINISTRAL_3B_LATEST = "ministral-3b-latest",
  // xAI models
  GROK_3 = "grok-3",
  GROK_3_MINI = "grok-3-mini",
  GROK_CODE_FAST_1 = "grok-code-fast-1",
  GROK_4_5 = "grok-4.5",
  GROK_4_FAST_NON_REASONING = "grok-4-fast-non-reasoning",
  GROK_4_FAST_REASONING = "grok-4-fast-reasoning",
}

/**
 * When the static BYOK list below was last reviewed against the providers'
 * own model lists (ISO date). Bump it with every review.
 *
 * The list is the reviewed FALLBACK for BYOK discovery: the provider adapters
 * (`server/utils/byok/providers/`) read the live list where a provider has one,
 * and a static id the live list stops reporting is recorded as a miss and only
 * dropped after a second observation
 * (`server/utils/byok/static-model-observations.ts`), never on one answer.
 * Each OpenAI / Anthropic / Google row here has a reviewed canonical ↔ native
 * row in its adapter's table (pinned by the adapter contract tests).
 */
export const SUPPORTED_MODELS_REVIEWED_AT = "2026-12-22";

// SUPPORTED_MODELS now holds only BYOK entries (the user brings their own key):
// bare provider ids and "azure/…" ids. Hosted ("free") models are no longer
// listed here — they come from the backend catalog (live) or the generated
// snapshot (fallback). See hostedModelDefinitionsFromSnapshot / HOSTED_MODEL_IDS.
export const SUPPORTED_MODELS: ModelDefinition[] = [
  {
    id: "claude-fable-5-2",
    name: "Claude Fable 5.2",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: "claude-opus-5-6",
    name: "Claude Opus 5.6",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: "claude-sonnet-5-6",
    name: "Claude Sonnet 5.6",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_FABLE_5,
    name: "Claude Fable 5",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_OPUS_5,
    name: "Claude Opus 5",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_SONNET_5,
    name: "Claude Sonnet 5",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_OPUS_4_8,
    name: "Claude Opus 4.8",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_OPUS_4_7,
    name: "Claude Opus 4.7",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_OPUS_4_6,
    name: "Claude Opus 4.6",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_SONNET_4_6,
    name: "Claude Sonnet 4.6",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_SONNET_4_5,
    name: "Claude Sonnet 4.5",
    provider: "anthropic",
    contextLength: 200000,
  },
  {
    id: Model.CLAUDE_HAIKU_5_5,
    name: "Claude Haiku 5.5",
    provider: "anthropic",
    contextLength: 1000000,
  },
  {
    id: Model.CLAUDE_HAIKU_4_5,
    name: "Claude Haiku 4.5",
    provider: "anthropic",
    contextLength: 200000,
  },
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: Model.GPT_6_LUNA,
    name: "GPT-6 Luna",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: "gpt-6-sol",
    name: "GPT-6 Sol",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: "gpt-6-astra",
    name: "GPT-6 Astra",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: Model.GPT_5_6_LUNA,
    name: "GPT-5.6 Luna",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: Model.GPT_5_6_SOL,
    name: "GPT-5.6 Sol",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: Model.GPT_5_6_TERRA,
    name: "GPT-5.6 Terra",
    provider: "openai",
    contextLength: 1050000,
  },
  {
    id: Model.GPT_5_1,
    name: "GPT-5.1",
    provider: "openai",
    contextLength: 400000,
  },
  {
    id: Model.GPT_5_1_CODEX,
    name: "GPT-5.1 Codex",
    provider: "openai",
    contextLength: 400000,
  },
  {
    id: Model.GPT_5_1_CODEX_MINI,
    name: "GPT-5.1 Codex Mini",
    provider: "openai",
    contextLength: 200000,
  },
  { id: Model.GPT_5, name: "GPT-5", provider: "openai", contextLength: 400000 },
  {
    id: Model.GPT_5_MINI,
    name: "GPT-5 Mini",
    provider: "openai",
    contextLength: 200000,
  },
  {
    id: Model.GPT_5_NANO,
    name: "GPT-5 Nano",
    provider: "openai",
    contextLength: 128000,
  },
  {
    id: Model.GPT_5_PRO,
    name: "GPT-5 Pro",
    provider: "openai",
    contextLength: 400000,
  },
  {
    id: Model.GPT_5_CODEX,
    name: "GPT-5 Codex",
    provider: "openai",
    contextLength: 400000,
  },
  {
    id: Model.GPT_4_1,
    name: "GPT-4.1",
    provider: "openai",
    contextLength: 1047576,
  },
  {
    id: Model.GPT_4_1_MINI,
    name: "GPT-4.1 Mini",
    provider: "openai",
    contextLength: 1047576,
  },
  {
    id: Model.GPT_4_1_NANO,
    name: "GPT-4.1 Nano",
    provider: "openai",
    contextLength: 1047576,
  },
  {
    id: Model.GPT_4O,
    name: "GPT-4o",
    provider: "openai",
    contextLength: 128000,
  },
  {
    id: Model.GPT_4O_MINI,
    name: "GPT-4o Mini",
    provider: "openai",
    contextLength: 128000,
  },
  {
    id: "deepseek-flash",
    name: "DeepSeek Flash",
    provider: "deepseek",
    contextLength: 1000000,
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    provider: "deepseek",
    contextLength: 1000000,
  },
  {
    id: Model.DEEPSEEK_CHAT,
    name: "DeepSeek Chat",
    provider: "deepseek",
    contextLength: 128000,
  },
  {
    id: Model.DEEPSEEK_REASONER,
    name: "DeepSeek Reasoner",
    provider: "deepseek",
    contextLength: 128000,
  },
  // Google Gemini models (latest first)
  {
    id: "gemini-helium",
    name: "Gemini Helium",
    provider: "google",
    contextLength: 1048576,
  },
  {
    id: "gemini-4-carbon",
    name: "Gemini Carbon",
    provider: "google",
    contextLength: 1000000,
  },
  {
    id: "gemini-4-neon",
    name: "Gemini Neon",
    provider: "google",
    contextLength: 1000000,
  },
  {
    id: "gemini-4-hydrogen",
    name: "Gemini Hydrogen",
    provider: "google",
    contextLength: 1000000,
  },
  {
    id: Model.GEMINI_2_5_PRO,
    name: "Gemini 2.5 Pro",
    provider: "google",
    contextLength: 2000000,
  },
  {
    id: Model.GEMINI_2_5_FLASH,
    name: "Gemini 2.5 Flash",
    provider: "google",
    contextLength: 1000000,
  },
  {
    id: Model.GEMINI_2_0_FLASH_EXP,
    name: "Gemini 2.0 Flash Experimental",
    provider: "google",
    contextLength: 1048576,
  },
  // Mistral models
  {
    id: "mistral-5-flash",
    name: "Mistral 5 Flash",
    provider: "mistral",
    contextLength: 1048576,
  },
  {
    id: "mistral-5-nano",
    name: "Mistral 5 Nano",
    provider: "mistral",
    contextLength: 1048576,
  },
  {
    id: Model.MISTRAL_SMALL_2603,
    name: "Mistral Small 4",
    provider: "mistral",
    contextLength: 262144,
  },
  {
    id: Model.MISTRAL_MEDIUM_3_5,
    name: "Mistral Medium 3.5",
    provider: "mistral",
    contextLength: 262144,
  },
  {
    id: Model.MISTRAL_LARGE_2512,
    name: "Mistral Large 3 2512",
    provider: "mistral",
    contextLength: 262144,
  },
  {
    id: Model.DEVSTRAL_2512,
    name: "Devstral 2 2512",
    provider: "mistral",
    contextLength: 262144,
  },
  {
    id: Model.MISTRAL_LARGE_LATEST,
    name: "Mistral Large",
    provider: "mistral",
    contextLength: 131072,
  },
  {
    id: Model.MISTRAL_SMALL_LATEST,
    name: "Mistral Small",
    provider: "mistral",
    contextLength: 128000,
  },
  {
    id: Model.CODESTRAL_LATEST,
    name: "Codestral",
    provider: "mistral",
    contextLength: 256000,
  },
  {
    id: Model.MINISTRAL_8B_LATEST,
    name: "Ministral 8B",
    provider: "mistral",
    contextLength: 128000,
  },
  {
    id: Model.MINISTRAL_3B_LATEST,
    name: "Ministral 3B",
    provider: "mistral",
    contextLength: 128000,
  },
  // xAI models
  {
    id: Model.GROK_3,
    name: "Grok 3",
    provider: "xai",
    contextLength: 131072,
  },
  {
    id: Model.GROK_3_MINI,
    name: "Grok 3 Mini",
    provider: "xai",
    contextLength: 131072,
  },
  {
    id: Model.GROK_CODE_FAST_1,
    name: "Grok Code Fast 1",
    provider: "xai",
    contextLength: 256000,
  },
  {
    id: "grok-4.7",
    name: "Grok 4.7",
    provider: "xai",
    contextLength: 500000,
  },
  {
    id: Model.GROK_4_5,
    name: "Grok 4.5",
    provider: "xai",
    contextLength: 500000,
  },
  {
    id: Model.GROK_4_FAST_NON_REASONING,
    name: "Grok 4 Fast Non-Reasoning",
    provider: "xai",
    contextLength: 2000000,
  },
  {
    id: Model.GROK_4_FAST_REASONING,
    name: "Grok 4 Fast Reasoning",
    provider: "xai",
    contextLength: 2000000,
  },
  // Azure Models
  {
    id: "azure/gpt-5.1",
    name: "GPT-5.1 (Azure)",
    provider: "azure",
    contextLength: 400000,
  },
  {
    id: "azure/gpt-5.1-codex",
    name: "GPT-5.1 Codex (Azure)",
    provider: "azure",
    contextLength: 400000,
  },
  {
    id: "azure/gpt-5.1-codex-mini",
    name: "GPT-5.1 Codex Mini (Azure)",
    provider: "azure",
    contextLength: 400000,
  },
];

// Helper functions for models
export const getModelById = (id: string): ModelDefinition | undefined => {
  return SUPPORTED_MODELS.find((model) => model.id === id);
};

const HOSTED_MODEL_IDS_SET: ReadonlySet<string> = new Set(HOSTED_MODEL_IDS);

export const isModelSupported = (id: string): boolean => {
  const canonical = getCanonicalModelId(id);
  // BYOK statics (bare provider ids and azure ids) — the exhaustive local list.
  if (SUPPORTED_MODELS.some((model) => model.id === id)) return true;
  // Known hosted model from the snapshot seed.
  if (HOSTED_MODEL_IDS_SET.has(canonical)) return true;
  // A provider-prefixed id we don't statically know may still be a valid
  // backend-catalog model added AFTER this snapshot (or an org OpenRouter /
  // custom selection). Treat it as supported and let the live catalog / runtime
  // be the real gate — gating on the static snapshot here would re-introduce
  // the hand-maintained ceiling the dynamic catalog exists to remove.
  return canonical.includes("/");
};

/**
 * Derive a readable display name from a canonical hosted id for the fallback
 * path (guests/offline see this instead of the live catalog's curated name):
 * drop the redundant provider prefix (the picker groups by provider) and
 * title-case the model segment. e.g. "openai/gpt-4o-mini" → "Gpt 4o Mini".
 */
export function hostedDisplayNameFromCanonicalId(id: string): string {
  const slash = id.indexOf("/");
  const modelPart = slash >= 0 ? id.slice(slash + 1) : id;
  const titled = modelPart
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
  return titled || id;
}

/**
 * Build ModelDefinitions for the full hosted ("free") catalog from the snapshot
 * seed — the client picker's last-resort fallback when the live backend catalog
 * is unreachable (guest / offline / Electron / empty cache). Display names are
 * derived from the id (rich metadata comes from the live catalog); provider is
 * derived from the id prefix. Never empty.
 */
export function hostedModelDefinitionsFromSnapshot(): ModelDefinition[] {
  return HOSTED_MODEL_IDS.map((id) => ({
    id,
    name: hostedDisplayNameFromCanonicalId(id),
    provider: hostedProviderFromCanonicalId(id),
    hosted: true,
    guestAllowed: isMCPJamGuestAllowedModel(id),
  }));
}

/**
 * Amazon Bedrock model ids are bare strings like
 * "us.anthropic.claude-sonnet-4-5-20250929-v1:0" — an optional geo prefix
 * (us./eu./apac./us-gov./global/...), a known vendor segment, a model name,
 * and an optional ":N" revision suffix (absent on legacy ids like
 * "anthropic.claude-v2" or "amazon.titan-tg1-large"). Ollama ids (the other
 * bare-id shape in the app) never carry a `vendor.` segment from this list,
 * so the pattern safely disambiguates the two (e.g. "llama3.1:8b" or
 * "mistral:latest" don't match).
 */
const BEDROCK_BARE_MODEL_ID_PATTERN =
  /^(?:[a-z]{2,6}(?:-[a-z]+)?\.)?(?:ai21|amazon|anthropic|cohere|deepseek|luma|meta|minimax|mistral|moonshot|nvidia|openai|qwen|stability|twelvelabs|writer)\.[A-Za-z0-9][\w.-]*(?::\d+)?$/;

/**
 * True when a model id is recognizably Amazon Bedrock: a bare model /
 * inference-profile id, or a Bedrock ARN (e.g.
 * "arn:aws:bedrock:us-east-1:123456789012:inference-profile/..."). The ARN
 * check is partition-agnostic so GovCloud/China ARNs (arn:aws-us-gov:...,
 * arn:aws-cn:...) match too.
 */
export const isBedrockModelId = (modelId: string): boolean => {
  return (
    /^arn:aws(?:-[a-z0-9-]+)?:bedrock:/i.test(modelId) ||
    BEDROCK_BARE_MODEL_ID_PATTERN.test(modelId)
  );
};

/**
 * The concrete connect-form OAuth protocol eras, in chronological order
 * (oldest first). The dropdown (AuthenticationSection's PROTOCOL_OPTIONS)
 * renders newest-first separately; this tuple's order is not the UI order.
 * SINGLE SOURCE OF TRUTH: both the {@link ServerFormOAuthProtocolMode} union
 * and {@link normalizeOauthProtocolMode}'s membership check derive from this
 * tuple, so a new era is added in exactly one place and the two can no longer
 * drift on which values survive a stored/prefilled pin.
 */
export const SERVER_FORM_OAUTH_PROTOCOL_MODES = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

/** A resolved connect-form OAuth protocol era (never the "auto" sentinel). */
export type ServerFormOAuthProtocolConcreteMode =
  (typeof SERVER_FORM_OAUTH_PROTOCOL_MODES)[number];

export type ServerFormOAuthProtocolMode =
  | "auto"
  | ServerFormOAuthProtocolConcreteMode;

/**
 * The default concrete era used when nothing is stored and "auto" cannot be
 * biased by a wire pin. Deliberately not the newest era: an unpinned server
 * gets the widely-deployed November flow, not the one servers are still
 * catching up to.
 */
export const DEFAULT_OAUTH_PROTOCOL_CONCRETE_MODE: ServerFormOAuthProtocolConcreteMode =
  "2025-11-25";

export function isConcreteOauthProtocolMode(
  value: string,
): value is ServerFormOAuthProtocolConcreteMode {
  return (SERVER_FORM_OAUTH_PROTOCOL_MODES as readonly string[]).includes(
    value,
  );
}

export function isServerFormOAuthProtocolMode(
  value: unknown,
): value is ServerFormOAuthProtocolMode {
  return (
    value === "auto" ||
    (typeof value === "string" && isConcreteOauthProtocolMode(value))
  );
}

/**
 * Coerce an arbitrary stored/prefilled protocol string to a connect-form OAuth
 * protocol mode, preserving both the 2026-07-28 draft era AND the deferred
 * "auto" sentinel. "auto" is a valid {@link ServerFormOAuthProtocolMode} that
 * the wire-pin bridge resolves later, so it MUST survive hydration — coercing
 * it to a concrete era here drops the sentinel and makes the bridge unreachable
 * for prefilled/edited servers. Only unknown values and `undefined` fall back
 * to the current concrete default (2025-11-25). Single-sourced here so the Add
 * and Edit connect-form paths cannot drift: they previously kept private,
 * hand-maintained copies that both had to be patched in lockstep to avoid
 * silently degrading a stored 2026-07-28 pin down to 2025-11-25.
 */
export function normalizeOauthProtocolMode(
  value?: string,
): ServerFormOAuthProtocolMode {
  if (value === "auto") {
    return "auto";
  }
  return value != null && isConcreteOauthProtocolMode(value)
    ? value
    : DEFAULT_OAUTH_PROTOCOL_CONCRETE_MODE;
}

/**
 * Resolve a connect-form OAuth protocol mode to the concrete era the flow will
 * actually run. An explicit era passes straight through — it always wins. The
 * deferred "auto" sentinel resolves from concrete MCP evidence. An explicit
 * wire pin wins, followed by the version negotiated during initialization.
 * When authentication prevents negotiation there is no version evidence, so
 * Auto uses the 2025-11-25 compatibility flow.
 *
 * Keep the Auto sentinel in persisted form data; callers use this resolver
 * only when they need the concrete version for an OAuth session or preview.
 */
export function resolveEffectiveOauthProtocolMode(
  mode: ServerFormOAuthProtocolMode,
  wireProtocolVersion?: string,
  negotiatedProtocolVersion?: string,
): ServerFormOAuthProtocolConcreteMode {
  if (mode !== "auto") {
    return mode;
  }
  if (
    wireProtocolVersion !== undefined &&
    isConcreteOauthProtocolMode(wireProtocolVersion)
  ) {
    return wireProtocolVersion;
  }
  if (
    negotiatedProtocolVersion !== undefined &&
    isConcreteOauthProtocolMode(negotiatedProtocolVersion)
  ) {
    return negotiatedProtocolVersion;
  }
  return DEFAULT_OAUTH_PROTOCOL_CONCRETE_MODE;
}

/**
 * Resolve canonical intent plus compatibility data into the concrete version
 * that must be frozen into one OAuth session. Records created before
 * `oauthProtocolMode` existed retain their concrete profile as an explicit
 * choice; new Auto records never reuse a previous flow's concrete result.
 */
export function resolveOAuthProtocolSelection(input: {
  mode?: ServerFormOAuthProtocolMode;
  legacyProtocolVersion?: string;
  wireProtocolVersion?: string;
  negotiatedProtocolVersion?: string;
}): {
  mode: ServerFormOAuthProtocolMode;
  protocolVersion: ServerFormOAuthProtocolConcreteMode;
  source: "explicit_oauth" | "wire_pin" | "negotiated" | "auth_gated_fallback";
} {
  const mode =
    input.mode ??
    (input.legacyProtocolVersion !== undefined &&
    isConcreteOauthProtocolMode(input.legacyProtocolVersion)
      ? input.legacyProtocolVersion
      : "auto");
  return {
    mode,
    protocolVersion: resolveEffectiveOauthProtocolMode(
      mode,
      input.wireProtocolVersion,
      input.negotiatedProtocolVersion,
    ),
    source:
      mode !== "auto"
        ? "explicit_oauth"
        : input.wireProtocolVersion !== undefined &&
          isConcreteOauthProtocolMode(input.wireProtocolVersion)
        ? "wire_pin"
        : input.negotiatedProtocolVersion !== undefined &&
          isConcreteOauthProtocolMode(input.negotiatedProtocolVersion)
        ? "negotiated"
        : "auth_gated_fallback",
  };
}

/**
 * @deprecated Use {@link RegistrationMode} (re-exported from shared/xaa) — the
 * unified client-registration vocabulary shared by the OAuth flows and the
 * XAA debugger. Structurally identical; kept as an alias for older imports.
 */
export type ServerFormOAuthRegistrationMode = RegistrationMode;

/**
 * The auth type a server-form row is configured with. "xaa" (Cross-App Access)
 * is a distinct flow from "oauth": the inspector server mints the access token
 * server-side via token-exchange rather than running a browser OAuth flow.
 * "auto" resolves at connect time: XAA when the server is XAA-configured
 * (IdP mode + stored client id) — a hard selection, never a fallback after a
 * failed mint — and otherwise "discover": use a stored OAuth token when one
 * exists, else connect unauthenticated and escalate to interactive OAuth only
 * when the server answers 401 (the MCP spec's canonical discovery sequence).
 */
export type ServerFormAuthType = "auto" | "oauth" | "bearer" | "none" | "xaa";

export interface ServerFormData {
  name: string;
  type: "stdio" | "http";
  /** Omit to preserve the saved mapping. Null clears it. */
  publishedPluginId?: string | null;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  /**
   * EXPLICIT secret write. The plain `env` / `headers` above feed the
   * in-memory connect only — persistence (Convex) writes secrets exclusively
   * from this patch, via `buildSecretSyncOptions`, and reads key PRESENCE as
   * intent:
   *
   * - key ABSENT       → leave the stored value untouched (an edit that never
   *                      opened the secrets section must not clobber it);
   * - key present `{}`  → explicitly CLEAR the stored value;
   * - key present, set  → replace the stored value.
   *
   * That three-state contract is why the plain fields cannot simply be
   * persisted as a fallback: there, an untouched edit form and a deliberate
   * clear are indistinguishable.
   *
   * The consequence for producers: anything holding REAL secret values — a JSON
   * import, a bundle install, a deep link — has to set this too, and only when
   * the values are non-empty (an empty patch would wipe the credentials of an
   * existing server with the same name). Setting just `env` / `headers` yields
   * a server that connects once from memory and comes back credential-less
   * after a reload, with nothing to indicate anything was dropped.
   */
  secretPatch?: {
    env?: Record<string, string>;
    headers?: Record<string, string>;
  };
  clientCapabilities?: Record<string, unknown>;
  useOAuth?: boolean;
  /**
   * Canonical auth method (Convex `authMethod` column). The useOAuth/useXaa
   * booleans are its derived compat mirrors — the backend re-derives them on
   * every write. "auto" selects XAA when the server is XAA-configured, and
   * otherwise "discover" (stored token if present, else unauthenticated with
   * OAuth escalation on 401) — see server/utils/effective-auth.ts.
   */
  authMethod?: AuthMethod;
  /**
   * Reset boundary: when true the backend nulls the sticky XAA identity
   * config (authServerMode, xaaSubject, xaaEmail). Sent when a modal save
   * explicitly moves the server's auth type off XAA; plain saves preserve.
   */
  clearXaaConfig?: boolean;
  oauthProtocolMode?: ServerFormOAuthProtocolMode;
  /**
   * Per-server MCP wire-version pin chosen at ADD time (the edit flow writes
   * it directly through `projectServerConfig:setConfig` instead of the form
   * payload). Persisted on the project layer
   * (`projectServerRefs.mcpProtocolVersionOverride`), NOT on the server's own
   * config blob — the add flow applies it once the hosted server row exists,
   * then reconnects. Undefined = inherit host default / SDK default.
   */
  mcpProtocolVersionOverride?: import("@mcpjam/sdk/browser").McpProtocolVersion;
  /**
   * Unified client-registration mode (Client↔AS leg) shared by the OAuth
   * flows and the XAA debugger: how this server's client establishes its
   * identity at the authorization server. "auto" resolves to a concrete
   * strategy at flow time (OAuth: resolveAuthorizationPlan; XAA debugger:
   * falls back to preregistered). Persisted per-server (Convex
   * `registrationMode` column). Replaces `oauthRegistrationMode` and the
   * XAA-only `xaaRegistrationStrategy`.
   */
  registrationMode?: RegistrationMode;
  oauthScopes?: string[];
  clientId?: string;
  clientSecret?: string;
  hasClientSecret?: boolean;
  clearClientSecret?: boolean;
  /** Optional issuer override for the cross-app authorization test target. */
  xaaAuthzIssuer?: string;
  /**
   * Opt-in: accept a path-scoped authorization server whose metadata
   * advertises the same-origin root as issuer (multi-tenant AS deployments
   * with path-scoped issuers). Off = strict RFC 8414 issuer match.
   */
  xaaAllowPathScopedIssuer?: boolean;
  /**
   * The OAuth Debugger's equivalent of `xaaAllowPathScopedIssuer`, kept as a
   * separate per-server field so enabling the relaxation for one debugger does
   * not silently widen trust in the other. Off = strict RFC 8414 issuer match.
   */
  oauthAllowPathScopedIssuer?: boolean;
  /**
   * Cross-App Access (XAA) connect flag. When true the server authenticates via
   * the XAA token-exchange flow rather than standard OAuth. Mutually exclusive
   * with `useOAuth` — the form only ever sets one.
   */
  useXaa?: boolean;
  /**
   * Which identity provider mints the XAA assertion. v1 only writes "mcpjam"
   * (the built-in test IdP); "own" is reserved for the bring-your-own-IdP
   * follow-up.
   */
  authServerMode?: "mcpjam" | "own";
  /** Optional simulated-identity override (subject) for the MCPJam test IdP. Blank = signed-in user. */
  xaaSubject?: string;
  /** Optional simulated-identity override (email) for the MCPJam test IdP. Blank = signed-in user. */
  xaaEmail?: string;
  /**
   * XAA-debugger-only preset for the identity assertion the MCPJam test IdP
   * mints (draft-ietf-oauth-identity-assertion-authz-grant): "oidc" (default)
   * mints an ID token; "saml" mints a signed SAML assertion AND asks for a
   * saml-nameid `sub_id` on the ID-JAG. Persisted per-server; saves that omit
   * it must preserve the stored value (the save-path `?? existing` merge).
   */
  xaaIdentityAssertionFormat?: IdentityAssertionFormat;
  /**
   * XAA-debugger-only CIMD client authentication ("none" public default |
   * "private_key_jwt" confidential). Persisted per-server; only meaningful when
   * registrationMode resolves to "cimd". Saves that omit it preserve the stored
   * value (the save-path `?? existing` merge).
   */
  xaaClientAuth?: XaaClientAuthMethod;
  /** Registry credential key for resolving OAuth client ID from env (e.g. "github") */
  oauthCredentialKey?: string;
  /** True for registry servers that use backend-managed preregistered OAuth credentials */
  useRegistryOAuthProxy?: boolean;
  requestTimeout?: number;
  /** Convex _id of the registry server for project/registry bookkeeping */
  registryServerId?: string;
}

export interface OauthTokens {
  client_id: string;
  client_secret: string;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
}

export interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in?: number;
  scope?: string;
}

export interface AuthSettings {
  serverUrl: string;
  tokens: OAuthTokens | null;
  isAuthenticating: boolean;
  error: string | null;
  statusMessage: StatusMessage | null;
}

export interface StatusMessage {
  type: "success" | "error" | "info";
  message: string;
}

export const DEFAULT_AUTH_SETTINGS: AuthSettings = {
  serverUrl: "",
  tokens: null,
  isAuthenticating: false,
  error: null,
  statusMessage: null,
};

// MCP Resource and Tool types
export interface MCPResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface MCPTool {
  name: string;
  description?: string;
  inputSchema: any;
}

export interface MCPPrompt {
  name: string;
  description?: string;
  arguments?: Array<MCPPromptArgument>;
}

export interface MCPPromptArgument {
  name: string;
  description?: string;
  required?: boolean;
}

// API Response types
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface ConnectionTestResponse {
  success: boolean;
  error?: string;
  details?: string;
}

export interface ChatStreamEvent {
  type:
    | "text"
    | "tool_call"
    | "tool_result"
    | "elicitation_request"
    | "elicitation_complete"
    | "error";
  content?: string;
  toolCall?: ToolCall;
  toolResult?: {
    id: string | number;
    toolCallId: string | number;
    result?: any;
    error?: string;
    timestamp: Date;
  };
  requestId?: string;
  message?: string;
  schema?: any;
  error?: string;
  timestamp?: Date;
}

// Server status types
export interface ServerStatus {
  status: "ok" | "error";
  timestamp: string;
  service?: string;
}
