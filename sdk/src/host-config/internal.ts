/**
 * `@mcpjam/sdk/host-config/internal` — LOW-LEVEL, FIRST-PARTY entry.
 *
 * Exposes the raw canonicalizer + hash + internal storage-row types
 * (`canonicalizeHostConfigV2`, `computeHostConfigHashV2`, `HostConfigInputV2`,
 * `CanonicalHostConfigV2`, …). This module is the single source of truth for
 * the canonical form: it is fully self-contained (zero external/Node-only
 * imports), so the MCPJam Convex backend imports it directly rather than
 * hand-mirroring the canonicalizer. There is exactly one canonicalizer shared
 * across the SDK and backend — no duplicated fixture, no parity ritual.
 *
 * NOT part of the stable public API and NOT semver-guaranteed. External SDK
 * consumers should use the `Host` builder from `@mcpjam/sdk` /
 * `@mcpjam/sdk/host-config` — that is the curated public surface (MCP
 * vocabulary, no storage-row names). This subpath is for first-party
 * consumers (the backend, the parity-fixture generator, SDK tests) that need
 * the low-level canonicalizer.
 */

export {
  canonicalizeHostConfigV2,
  canonicalizeOAuthProfile,
} from "./canonicalize.js";
export { sha256Hex, computeHostConfigHashV2 } from "./hash.js";
export {
  APP_HARNESS_IDS,
  HARNESS_IDS,
  RUNNABLE_HARNESS_IDS,
  isAppHarness,
  HOST_CONFIG_SCHEMA_VERSION_V2,
  isHarness,
  OAUTH_AUTH_MODELS,
  OAUTH_PROFILE_EVIDENCE_STATUSES,
  OAUTH_SCOPE_REQUEST_MODES,
  OAUTH_TOKEN_ENDPOINT_AUTH_METHODS,
  PLUGIN_EXTENSION_CAPABILITY_KEYS,
  SEP_1865_PERMISSION_FEATURES,
} from "./types.js";
export type {
  AppHarness,
  Harness,
  RunnableHarness,
  HostConfigModelContextPolicyV1,
  HostConfigPluginExtensionsV1,
  PluginExtensionCapabilityKey,
} from "./types.js";
export {
  DEFAULT_TEMPERATURE_V2,
  resolveEffectiveMcpProtocolVersion,
} from "./defaults.js";
export type {
  HostConfigInputV2,
  SystemPromptDefault,
  CanonicalHostConfigV2,
  CanonicalHostConfigSkillSelection,
  CanonicalHostConfigBrowserToolPolicy,
  HostConfigBrowserToolPolicy,
  HostConfigBrowserToolPolicyMode,
  HostConfigSkillSelection,
  HostConfigComputer,
  HostConfigMcpProfileV1,
  HostConfigOAuthProfile,
  HostConfigOAuthProfileV1,
  HostConfigOAuthProfileV2,
  OAuthAuthModel,
  OAuthDcrIdentity,
  OAuthProfileEvidence,
  OAuthProfileEvidenceStatus,
  OAuthProtocolVersionPinning,
  OAuthScopeRequest,
  OAuthScopeRequestMode,
  OAuthSpecRevision,
  OAuthSpecVersionClaim,
  OAuthTokenEndpointAuthMethod,
  HostConfigConnectionDefaults,
  CspDomainSet,
  McpProtocolVersion,
  McpToolResultImageRendering,
  McpToolResultImageRenderingPolicy,
  McpToolResultImageRenderPlacement,
  ModelVisibleMcpToolResults,
} from "./types.js";

// Per-client OpenAI plugin extensions setting (mcpProfile.apps.pluginExtensions).
export {
  applyPluginExtensionsToClientCapabilities,
  OPENAI_FORM_CLIENT_EXTENSION_KEYS,
  pluginExtensionsDefaultEnabled,
  readPluginExtensionsSetting,
  resolvePluginExtensions,
} from "./plugin-extensions.js";
export type {
  PluginExtensionCapabilities,
  PluginExtensionsHostInput,
  ResolvedPluginExtensions,
} from "./plugin-extensions.js";
export {
  canonicalizePluginExtensionBehavior,
  PLUGIN_EXTENSION_BEHAVIOR_VALUES,
  PLUGIN_EXTENSION_STYLE_DEFAULTS,
  pluginExtensionStyleDefaults,
  readPluginExtensionBehavior,
  resolvePluginExtensionBehavior,
} from "./plugin-extension-behavior.js";
export type {
  HostConfigPluginExtensionBehaviorV1,
  PluginExtensionBehaviorKey,
  PluginExtensionStyleDefaults,
  ResolvedPluginExtensionBehavior,
} from "./plugin-extension-behavior.js";

// Per-client plugin App context budgets (mcpProfile.apps.modelContextPolicy).
export {
  isModelContextBudget,
  MODEL_CONTEXT_POLICY_CEILINGS,
  MODEL_CONTEXT_POLICY_DEFAULTS,
  MODEL_CONTEXT_POLICY_KEYS,
  resolveModelContextPolicy,
} from "./model-context-policy.js";
export type {
  ModelContextPolicyHostInput,
  ModelContextPolicyKey,
  ResolvedModelContextPolicy,
} from "./model-context-policy.js";

// Stage 3: host-execution policy + visibility filter + OpenAI compat.
// Stays browser-safe — `tool-visibility.ts` is structurally typed
// (no `MCPClientManager` runtime import) and `app-only-tool.ts` is a pure
// leaf, so re-exporting them from this barrel does not drag runtime SDK
// or Vercel AI SDK code into the inspector client bundle.
export { isAppOnlyTool } from "./app-only-tool.js";
export {
  filterAppOnlyTools,
  applyVisibilityPolicyAndCountSignals,
  applyToolDescriptionOverrides,
} from "./tool-visibility.js";
export type { ToolMetadataSource } from "./tool-visibility.js";
export {
  extractHostExecutionPolicy,
  buildHostIterationMetadata,
  buildHostSnapshotMetadata,
  resolveMcpToolResultImageRendering,
} from "./host-policy.js";
export type {
  HostExecutionPolicy,
  ResolvedMcpToolResultImageRenderingPolicy,
  ToolExposureSignals,
} from "./host-policy.js";
export {
  applyHostConnectionProfile,
  hostConnectionProfile,
} from "./host-connection.js";
export type { HostConnectionProfile } from "./host-connection.js";
export {
  readOpenAiCompatOverride,
  readOpenAiAppsOverrides,
  compatPresetForHostStyle,
  resolveOpenAiCompatForHostConfig,
  resolveOpenAiCompatCapabilitiesForHostConfig,
} from "./compat-runtime.js";

// Stage 5 (Step 1): SDK→backend eval ingestion wire normalizer. Strips
// runtime-manager identifiers (`serverIds`, `optionalServerIds`,
// `serverConnectionOverrides`) so the SDK eval reporter (Step 3) and the
// backend ingestion handler (Step 2) hash byte-identical wire shapes. Helper
// only — no reporter changes ship with Step 1.
export { normalizeSdkEvalHostConfigForWire } from "./sdk-evals-normalizer.js";

// Saved model selection: model + credential source + connection reference +
// settings + fallback, beside the bare `modelId`. Pure and browser-safe.
export {
  MODEL_SELECTION_SOURCES,
  MODEL_REASONING_EFFORTS,
  MODEL_SELECTION_FALLBACK_PROVIDERS,
  MODEL_SELECTION_PURPOSES,
  MODEL_SELECTION_TEMPERATURE_MIN,
  MODEL_SELECTION_TEMPERATURE_MAX,
  ModelSelectionValidationError,
  validateModelSelection,
  isModelSelection,
  assertModelSelection,
  selectionFromLegacyModelId,
  isLegacySelection,
  selectionKey,
  defaultFallbackForPurpose,
} from "./model-selection.js";
export {
  ANTHROPIC_REASONING_EFFORTS,
  GOOGLE_REASONING_EFFORTS,
  HARNESS_REASONING_EFFORTS,
  OPENAI_REASONING_EFFORTS,
  reasoningEffortProviderOptions,
  selectionConfigKey,
  selectionIfMatches,
  supportedReasoningEfforts,
  harnessReasoningEfforts,
} from "./reasoning-effort.js";
export type {
  ReasoningEffortProviderOptions,
  ReasoningEffortRoute,
  SupportedReasoningEffortsInput,
} from "./reasoning-effort.js";
export type {
  ModelSelection,
  ModelSelectionSource,
  ModelConnectionRef,
  ModelReasoningEffort,
  ModelSelectionSettings,
  ModelSelectionFallback,
  ModelSelectionFallbackProvider,
  LegacyModelSelection,
  RequestedModelSelection,
  ModelSelectionPurpose,
  ModelSelectionIssue,
  ModelSelectionIssueCode,
  ModelSelectionValidation,
} from "./model-selection.js";
export {
  HARNESS_MCP_AT_TURN_DELIVERIES,
  HARNESS_MCP_AT_TURN_FORWARDING_KINDS,
  HARNESS_MCP_AT_TURN_LIMITS,
  HARNESS_MCP_AT_TURN_PROFILES,
  HARNESS_MCP_AT_TURN_QUALIFICATION_STATUSES,
  HARNESS_MCP_AT_TURN_UPSTREAMS,
  HARNESS_MCP_AT_TURN_VERSION,
  parseHarnessMcpAtTurn,
} from "./harness-mcp-at-turn.js";
export type {
  HarnessMcpAtTurn,
  HarnessMcpAtTurnDelivery,
  HarnessMcpAtTurnForwardingKind,
  HarnessMcpAtTurnProfile,
  HarnessMcpAtTurnQualificationStatus,
  HarnessMcpAtTurnUpstream,
} from "./harness-mcp-at-turn.js";
