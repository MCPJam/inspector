/**
 * @mcpjam/sdk - MCP server unit testing, end to end (e2e) testing, and server evals
 *
 * @packageDocumentation
 */

// The Node resolver for every MCPJam request this entry can make, the IT
// settings file and its lock included.
import "./deployment/node-entry.js";
import "./internal/tool-name-reporter-node.js";
export { nodeBackendFetch } from "./deployment/node-backend-fetch.js";
export { withCliTelemetryPolicy } from "./internal/sentry-boundary.js";

// MCPClientManager from new modular implementation
export { MCPClientManager } from "./mcp-client-manager/index.js";
export { markAuthRefreshDeclined } from "./mcp-client-manager/auth-provider-recovery.js";

// Server configuration types
export type {
  MCPClientManagerConfig,
  MCPClientManagerOptions,
  MCPServerConfig,
  StdioServerConfig,
  HttpServerConfig,
  BaseServerConfig,
} from "./mcp-client-manager/index.js";

// Connection state types
export type {
  MCPConnectionStatus,
  ServerSummary,
  MCPServerSummary,
  RegisteredServerState,
  LiveClientState,
  UnauthorizedRefreshHandler,
  UnauthorizedRefreshResult,
  RefreshTokensRotatedHandler,
} from "./mcp-client-manager/index.js";

// Handler and callback types
export type {
  ElicitationHandler,
  ElicitationCallback,
  ElicitationCallbackRequest,
  ElicitResult,
  ProgressHandler,
  ProgressEvent,
  RpcLogger,
  RpcLogEvent,
  HttpExchangeLogEvent,
  HttpExchangeLogger,
  FeatureObserver,
  FeatureObservationEvent,
} from "./mcp-client-manager/index.js";
// MCPJam's own traffic on a connection is not observed use.
export {
  isFeatureObservationPaused,
  pauseFeatureObservation,
  suppressFeatureObservation,
} from "./mcp-client-manager/index.js";

// SEP-2243 header mirroring: CLI and conformance use the send path’s walk.
export {
  buildMcpParamHeaders,
  findMcpHeaderIssues,
  deriveMirroredBodyValues,
  classifyMcpHeader,
  decodeMcpHeaderValue,
  encodeMcpHeaderValue,
  scanXMcpHeaderDeclarations,
  stripXMcpHeaderAnnotations,
} from "./mcp-client-manager/index.js";
export type {
  McpParamCrossCheck,
  XMcpHeaderDeclaration,
  XMcpHeaderScan,
} from "./mcp-client-manager/index.js";

// Tool and task types
// The schema validator the manager itself uses for elicitation content, so a
// downstream surface can check an answer against the same authority it will be
// judged by instead of reimplementing (and drifting from) its configuration.
export {
  DialectAwareJsonSchemaValidator,
  CspSafeDialectAwareJsonSchemaValidator,
} from "./mcp-client-manager/index.js";

export type {
  Tool,
  ToolExecuteOptions,
  AiSdkTool,
  ExecuteToolArguments,
  ExecuteToolRequest,
  TaskOptions,
  ClientCapabilityOptions,
  MCPTask,
  MCPTaskStatus,
  MCPListTasksResult,
  ListToolsResult,
} from "./mcp-client-manager/index.js";

// MCP result types
export type {
  MCPPromptListResult,
  MCPPrompt,
  MCPGetPromptResult,
  MCPResourceListResult,
  MCPResource,
  MCPReadResourceResult,
  MCPResourceTemplateListResult,
  MCPResourceTemplate,
} from "./mcp-client-manager/index.js";

// Tool result scrubbing utilities (for MCP Apps)
export {
  isChatGPTAppTool,
  isMcpAppTool,
  MCP_DIRECT_IMAGE_MAX_BYTES,
  MCP_IMAGE_MAX_MEDIA_PARTS,
  MCP_IMAGE_MAX_TOTAL_BYTES,
  MCP_LINKED_RESOURCE_MAX_READS,
  MCP_PRESERVE_RAW_RESULT_FOR_UI,
  mcpCallToolResultToModelOutput,
  readModelOutputImage,
  mcpCallToolResultToModelOutputWithLinkedResources,
  scrubMetaFromToolResult,
  scrubMetaAndStructuredContentFromToolResult,
  type McpModelOutputContent,
  type McpModelOutputContentPart,
  type McpModelOutputImagePart,
  type McpModelOutputOptions,
  type McpModelOutputWithLinkedResourcesOptions,
  type McpModelVisibleToolResultPolicy,
  type McpLinkedResourceReader,
  mapMcpContentBlocksForModel,
  EMPTY_TOOL_RESULT_TEXT,
  hasNoContentBlocks,
  projectToolResultByRule,
  structuredContentRuleOf,
  withoutStructuredContentRule,
  type McpModelOutputText,
  type ToolResultRuleOptions,
} from "./mcp-client-manager/index.js";
export {
  applyRuntimeClientCapabilities,
  MCP_UI_EXTENSION_ID,
  MCP_UI_RESOURCE_MIME_TYPE,
  getDefaultClientCapabilities,
  normalizeClientCapabilities,
  mergeClientCapabilities,
  withSkillsExtensionCapability,
} from "./mcp-client-manager/index.js";

// MCP Events (triggers), draft@28ec35e. The full surface — coordinator,
// identities, profiles, Standard Webhooks, the in-memory inbox — is the
// `@mcpjam/sdk/events` subpath; the root re-exports what a manager caller
// needs to branch on.
export {
  MCPEventsWireError,
  isMCPEventsWireError,
  InvalidEventsPayloadError,
  isInvalidEventsPayloadError,
  classifyEventsRpcError,
  EVENTS_ERROR_CODES,
  type EventsWireProfile,
} from "./mcp-client-manager/events-ext-guards.js";
export type {
  EventsSupport,
  CapturedEventsCapability,
} from "./mcp-client-manager/events-capability-capture.js";
export type {
  EventDescriptorWire,
  EventOccurrenceWire,
  EventsListResultWire,
  EventsPollResultWire,
  EventsSubscribeResultWire,
} from "./mcp-client-manager/events-ext-schemas.js";

// MCP Events conformance (profile-aware; Node-only receiver).
export {
  runEventsConformance,
  createEventsConformanceInbox,
  startEventsConformanceReceiver,
  previewEventsConformanceActions,
  resolveAutoEventForMode,
  EVENTS_CHECK_IDS,
  EVENTS_WEBHOOK_CHECK_IDS,
  EVENTS_POLL_CHECK_IDS,
  EVENTS_PUSH_CHECK_IDS,
  EVENTS_WEBHOOK_DELIVERY_CHECK_IDS,
  CONFORMANCE_EVENTS_ENV,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV,
  conformanceEventsEnabled,
  conformanceEventsPushAndShouldsEnabled,
  EVENTS_RULE_CHECK_CATALOG,
  EVENTS_RULE_CHECK_IDS,
  EVENTS_RULE_CHECK_TITLES,
  eventsConformanceCheckIds,
} from "./events-conformance/index.js";
export type {
  EventsConformanceConfig,
  EventsConformanceReceiver,
  EventsConformanceReceiverPort,
  EventsConformanceResult,
  EventsConformanceTrigger,
  EventsConformanceModeTarget,
  EventsConformanceTargets,
  EventsConformanceTriggerJournalEntry,
  EventsConformanceActionPreview,
  EventsConformanceDeliveryEvidence,
  EventsConformanceProgressEvent,
  ReceiverObservation,
  ReceiverRejection,
  EventsCheckResult,
  EventsCheckId,
} from "./events-conformance/index.js";

// io.modelcontextprotocol/skills (SEP-2640).
export {
  MCP_SKILLS_EXTENSION_ID,
  SKILL_NOT_FOUND_ERROR_CODE,
  SkillsExtDirectoryReadMethod,
  SkillsExtGetMethod,
  SkillsExtListMethod,
  INODE_DIRECTORY_MIME_TYPE,
  DYNAMIC_SKILL_RESOURCES,
  MAX_SKILL_RESOURCE_ENTRIES,
  MAX_SKILL_TOTAL_BYTES,
  clientDeclaresSkillsExtension,
  resolveSkillsSupport,
  serverDeclaresSkillsExtension,
  skillsDirectoryReadEnabled,
  isSkillNotFoundError,
  InvalidSkillsPayloadError,
  isInvalidSkillsPayloadError,
  MCPSkillsWireError,
  isMCPSkillsWireError,
  assertSkillEntry,
  assertSkillsGetEnvelope,
  assertSkillsGetResult,
  assertSkillsListResult,
  assertDirectoryReadResult,
  SkillIntegrityError,
  isSkillIntegrityError,
  // Aliased to match the browser entrypoint: one symbol with two public names
  // is a trap, and `canonicalJson` is too broad for a skills-specific
  // serializer.
  canonicalJson as canonicalSkillJson,
  checkFrontmatterDrift,
  checkSkillIdentity,
  comparableAdvertisedFrontmatter,
  splitAdvertisedFrontmatter,
  computeSkillVersionHash,
  checkManifestLimits,
  enumeratedResources,
  findListedResource,
  isDynamicResources,
  isListedResource,
  parseDigest,
  sha256HexOfBytes,
  sha256HexOfText,
  skillNameFromUri,
  splitSkillMarkdown,
  verifyDigest,
  verifySize,
  verifySkillMarkdown,
} from "./mcp-client-manager/index.js";
export type {
  SkillEntry,
  SkillResourceRef,
  SkillsExtGetResult,
  SkillsExtListResult,
  SkillsDirectoryEntry,
  SkillsDirectoryReadResult,
  SkillIdentityFrontmatter,
  SkillsSupport,
  DigestVerification,
  FrontmatterIdentityCheck,
  ParsedDigest,
  SupportedDigestAlgorithm,
} from "./mcp-client-manager/index.js";

// Skills over MCP (SEP-2640) — the VERIFIED READ PATH.
//
// The orchestration above the integrity primitives: every SKILL.md fetched via
// `resources/read` and digest-checked before a caller sees a byte, the manifest
// enforced as the read allowlist, and each server behaviour mapped to a named
// refusal. Exported here rather than behind a subpath because every consumer
// already imports from the package root.
export {
  EXTENSION_INACTIVE_REFUSAL,
  MAX_SERVER_SKILL_READ_BYTES,
  ServerSkillRefusalError,
  getVerifiedServerSkill,
  isServerSkillRefusalError,
  listServerSkillCatalog,
  normalizeCatalogText,
  probeServerSkillMissing,
  readVerifiedServerSkillFile,
  forgetVerifiedServerSkillReads,
  serverSkillsActive,
} from "./server-skills.js";
export type {
  ServerSkillFileReader,
  ServerSkillListing,
  ServerSkillRefusal,
  ServerSkillSummary,
  ServerSkillsLogger,
  VerifiedServerSkill,
} from "./server-skills.js";
export { cancellationLeafForVersion } from "./host-config/index.js";
export {
  MCP_PROTOCOL_VERSIONS,
  isKnownProtocolVersion,
  isStatelessProtocolVersion,
  protocolVersionLabel,
  type McpProtocolVersion,
} from "./mcp-client-manager/index.js";

// Response cache (SEP-2549) — per-call disposition + serve provenance
export type {
  CacheMode,
  CacheScope,
  CacheHitEvent,
  CacheEventLogger,
} from "./mcp-client-manager/index.js";
// Phase 5 auto-negotiation-activation telemetry (new exports only).
export type {
  NegotiationOutcomeEvent,
  NegotiationOutcomeLogger,
  ConfiguredNegotiationMode,
} from "./mcp-client-manager/index.js";
export {
  ObservableResponseCache,
  type ObservableResponseCacheOptions,
} from "./mcp-client-manager/index.js";

// Error classes
export {
  MCPError,
  MCPAuthError,
  isAuthError,
  isMCPAuthError,
  isUnauthorized401,
  isInsufficientScopeError,
  extractInsufficientScopeChallenge,
  extractAuthChallenge,
  attachAuthChallenge,
  unwrapEraNegotiationCause,
  classifyNegotiationFailureClass,
  MCPTasksWireError,
  isMCPTasksWireError,
} from "./mcp-client-manager/index.js";
export type { InsufficientScopeChallenge } from "./mcp-client-manager/index.js";
// Mid-session sign-in ("lazy authentication") challenges.
export {
  AUTH_CHALLENGE_ACTIONS,
  AUTH_CHALLENGE_LIMITS,
  AUTH_CHALLENGE_POLICY_DEFAULTS,
  TOOL_RESULT_AUTH_CHALLENGE_META_KEY,
  TOOL_RESULT_AUTH_CHALLENGE_TRIGGERS,
  UNAUTHORIZED_CHALLENGE_TRIGGERS,
  authChallengeNotifyText,
  authChallengePolicyFrom,
  decideAuthChallengeAction,
  describeAuthChallengeDecision,
  hasOAuth2Scheme,
  parseAuthChallengeSignal,
  parseChallengeHeader,
  parseToolResultAuthChallenge,
  resolveToolSecuritySchemes,
} from "./mcp-client-manager/auth-challenge.js";
export type {
  AuthChallengeAction,
  AuthChallengeDecision,
  AuthChallengeDecisionReason,
  AuthChallengeEffectiveAuth,
  AuthChallengeFacets,
  AuthChallengePolicy,
  AuthChallengeSignal,
  AuthChallengeSource,
  ToolResultAuthChallengeTrigger,
  ToolSecurityScheme,
  ToolSecuritySchemeResolution,
  ToolSecuritySchemeSource,
  UnauthorizedChallengeTrigger,
} from "./mcp-client-manager/auth-challenge.js";
export type { RetryPolicy } from "./retry.js";
export {
  DEFAULT_RETRY_POLICY,
  isRetryableTransientError,
  normalizeRetryPolicy,
  retryWithPolicy,
} from "./retry.js";
// The other half of the retry contract: `isRetryableTransientError` already
// consults this marker, and a caller composing its own classification on top
// has to consult it too — the marking is a WeakSet keyed on object IDENTITY,
// so anything that reshapes an error must check the ORIGINAL first.
export { isNonRetryableMarkedError } from "./mcp-client-manager/error-utils.js";
export { EvalReportingError, SdkError } from "./errors.js";
export { probeMcpServer } from "./server-probe.js";
export { parseBearerAuthenticateParameters } from "./oauth/state-machines/shared/challenges.js";
export { discoverAuthorizationMetadata } from "./oauth/metadata-discovery.js";
export type {
  AuthorizationMetadataDiscoveryConfig,
  AuthorizationMetadataDiscoveryOptions,
} from "./oauth/metadata-discovery.js";
export {
  authorizationServerMetadataUrls,
  MCP_AUTHORIZATION_SERVER_METADATA_FORMS,
  mcpAuthorizationServerMetadataForms,
  protectedResourceMetadataUrls,
} from "./oauth/metadata-candidates.js";
export type {
  AuthorizationServerMetadataCandidate,
  AuthorizationServerMetadataForm,
  AuthorizationServerMetadataKind,
} from "./oauth/metadata-candidates.js";
export type {
  ProbeDiscoverInfo,
  ProbeHttpAttempt,
  ProbeInitializeInfo,
  ProbeMcpServerConfig,
  ProbeMcpServerResult,
  ProbeOAuthDetails,
  ProbeTransportResult,
} from "./server-probe.js";
export {
  DOCTOR_SKILL_VERIFY_SAMPLE,
  runServerDoctor,
  collectConnectedServerDoctorState,
  normalizeServerDoctorError,
} from "./server-doctor.js";
export {
  EVENTS_LIST_MAX_PAGES,
  readServerEventTypes,
  readServerSkillCatalog,
} from "./server-list-reads.js";
export type {
  ServerEventTypesRead,
  ServerSkillsListSummary,
  ServerSkillsRead,
} from "./server-list-reads.js";
export type {
  ServerDoctorError,
  ServerDoctorCheck,
  ServerDoctorChecks,
  ServerDoctorConnection,
  ServerDoctorResult,
  ServerDoctorSkillsCheck,
  ServerDoctorSkillsFindings,
  ConnectedServerDoctorState,
  CollectConnectedServerDoctorStateOptions,
  RunServerDoctorInput,
  ServerDoctorDependencies,
} from "./server-doctor.js";
export {
  collectServerSnapshot,
  collectConnectedServerSnapshot,
  normalizeServerSnapshot,
  serializeServerSnapshot,
  serializeStableServerSnapshot,
  ServerSnapshotFormatError,
} from "./server-snapshot.js";
export type {
  CollectServerSnapshotInput,
  CollectedServerSnapshot,
  RawServerSnapshot,
  StableServerSnapshot,
  NormalizedServerSnapshot,
  ServerSnapshotTool,
  ServerSnapshotResource,
  ServerSnapshotResourceTemplate,
  ServerSnapshotPrompt,
  ServerSnapshotDependencies,
} from "./server-snapshot.js";
export {
  diffRoundSkills,
  diffServerSnapshots,
  collectAndDiffServerSnapshot,
  buildServerDiffReport,
} from "./server-diff.js";
export type {
  SnapshotDiffClassification,
  SnapshotDiffEntityType,
  SnapshotDiffChangeType,
  SnapshotDiffFailOn,
  SnapshotFieldChange,
  SnapshotEntityChange,
  SnapshotEntityClassificationSummary,
  SnapshotDiffSummary,
  SnapshotSurfaceSummary,
  ServerSnapshotDiffResult,
  DiffServerSnapshotsOptions,
  CollectAndDiffServerSnapshotInput,
} from "./server-diff.js";
// Adapts a run comparison into the same StructuredRunReport the server-diff
// reporter uses, so `--reporter junit-xml` needs no second renderer.
export { buildRunCompareReport } from "./run-compare.js";
// Already the p95 the gate engine uses internally. Exported so the CLI's
// compare command computes latency the SAME way rather than growing a second
// percentile implementation next to it.
export { calculateLatencyStats, calculatePercentile } from "./percentiles.js";
/**
 * Per-call model cost: normalize one request's usage, price it from a
 * provider-reported amount or a recorded rate, and sum calls into a rollup
 * that says how much of the total is known. Pure and browser-safe.
 */
export * from "./usage-cost/index.js";

// Hosted corpus: materialize eval cases into local EvalTests, and lock what was
// materialized. Pure — the file I/O half lives in @mcpjam/cli.
export {
  CORPUS_LOCK_VERSION,
  HostedOnlyCaseError,
  buildCorpus,
  buildCorpusLock,
  evalTestFromPlatformCase,
  loadCorpusFromLock,
  resolveCaseNames,
  resolveEffectiveChecks,
  scenarioContentHash,
  sdkMatchOptionsFromPublic,
  verifyCorpusLock,
} from "./corpus.js";
export type {
  BuildCorpusInput,
  CorpusCase,
  CorpusDrift,
  CorpusLock,
  CorpusSkip,
  EvalTestFromCaseOptions,
  LoadedCorpus,
  PublicCheckOverride,
  PublicMatchOptions,
} from "./corpus.js";

// Suite files: read one, resolve its documented defaults in memory, write an
// authored one back. Pure and browser-safe — the file I/O half lives in
// @mcpjam/cli (`eval validate`, `eval export`).
//
// Deliberately NOT re-exported from `@mcpjam/sdk/contract`. That subpath is
// dependency-light (zod only) and browser-bundled on purpose; routing the
// loader through it would pull `yaml` into every client bundle that imports
// the contract for its types.
export {
  MAX_SUITE_FILE_BYTES,
  SUITE_FILE_DEFAULT_CAPTURE_LEVEL,
  SUITE_FILE_DEFAULT_COVERAGE,
  SUITE_FILE_FINDING_CODES,
  SUITE_FILE_VALIDITY_DEFAULTS,
  declareEvalSuiteFileValidity,
  formatSuiteFileFindings,
  loadEvalSuiteFile,
  resolveEvalSuiteFile,
  serializeEvalSuiteFile,
  suiteFilePointer,
} from "./suite-file-loader.js";
export type {
  LoadEvalSuiteFileOptions,
  ResolvedEvalSuiteFile,
  ResolvedEvalSuiteFileCase,
  ResolvedEvalSuiteFileValidity,
  SuiteFileFailureStage,
  SuiteFileFinding,
  SuiteFileFindingCode,
  SuiteFileLoadFailure,
  SuiteFileLoadResult,
  SuiteFileLoadSuccess,
  SuiteFileLocation,
} from "./suite-file-loader.js";

// ── local suite-file execution ──────────────────────────────────────────────
/**
 * `runSuiteFile` executes a suite file locally against explicitly bound MCP
 * servers and decides it with the v2 verdict policy — the engine behind
 * `mcpjam test <file>`. Node-only (it connects servers and runs models), so it
 * is exported here and never from the browser or contract entries.
 * `createSuiteFileRunner` is the internal seam the SDK's and CLI's own tests
 * inject model doubles through.
 */
export {
  LOCAL_EVAL_RUN_REPORT_KIND,
  LOCAL_VERDICT_AUTHORITY,
  SUITE_FILE_CASE_ENGINE_CONTRACT_VERSION,
  SUITE_FILE_RUN_DEFAULT_CONCURRENCY,
  SUITE_FILE_RUN_DEFAULT_ITERATION_TIMEOUT_MS,
  SUITE_FILE_RUN_DEFAULT_MAX_STEPS,
  SUITE_FILE_RUN_DEFAULT_SETUP_TIMEOUT_MS,
  SUITE_FILE_RUN_ERROR_CODES,
  SuiteFileRunError,
  applyUploadOutcomeToReport,
  buildEvalIterationsCommand,
  buildEvalTraceCommand,
  buildRegisterSuiteCommand,
  createSuiteFileRunner,
  formatLocalEvalRunSummary,
  isLocalEvalRunReport,
  isSuiteFileRunError,
  localEvalRunMetadataSchema,
  platformCaseFromSuiteFileCase,
  runSuiteFile,
  suiteFileSourceHash,
  uploadLocalEvalRun,
} from "./suite-file-run/index.js";
export type {
  LocalEvalRunMetadata,
  LocalEvalRunReport,
  LocalEvalRunReporter,
  LocalEvalRunUploadContext,
  LocalEvalRunUploadOutcome,
  McpjamInferenceConnection,
  RunSuiteFileOptions,
  SuiteFileAuthRequired,
  SuiteFileCaseEngine,
  SuiteFileCaseEngineInput,
  SuiteFileCaseEngineIteration,
  SuiteFileCaseEngineResult,
  SuiteFileLocalHarness,
  SuiteFileLocalHarnessCheck,
  SuiteFileCaseRun,
  SuiteFileImportApproval,
  SuiteFileInferenceMode,
  SuiteFileInferenceOptions,
  SuiteFileInferenceRail,
  SuiteFileIterationEvidence,
  SuiteFileJudgeState,
  SuiteFileRefusalAttribution,
  SuiteFileRunErrorCategory,
  SuiteFileRunErrorCode,
  SuiteFileRunErrorDetails,
  SuiteFileRunIssue,
  SuiteFileRunnerRuntime,
  SuiteFileRunPhase,
  SuiteFileRunProblem,
  SuiteFileRunProgressEvent,
  SuiteFileRunResult,
  SuiteFileRunTermination,
  SuiteFileRunVerdict,
  SuiteFileServerBinding,
  SuiteFileToolPolicyBlock,
} from "./suite-file-run/index.js";

// ── the one grading policy: SDK integration seam ────────────────────────────
/**
 * How a suite file, a hosted suite read and a reported run each reach the
 * canonical grading-policy contract, and how an edit gets back to the hosted
 * API. The model and the pure adapters live in `@mcpjam/sdk/contract`; these
 * are the functions that connect them to the loader, the platform DTO and the
 * PATCH body — including the capability refusal for a deployment that cannot
 * say which criterion decides a suite.
 */
export {
  GRADING_POLICY_READ_REFUSALS,
  DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT,
  LEGACY_SUITE_WIDE_THRESHOLD_PERCENT,
  gradingPolicyForReportedRun,
  gradingPolicyFromLoadedSuiteFile,
  gradingPolicyFromPlatformSuiteSettings,
  planPlatformSuiteGradingUpdate,
} from "./eval-grading-policy.js";
export type {
  GradingPolicyReadRefusal,
  GradingPolicyReadResult,
  GradingPolicyUpdateBody,
  GradingPolicyUpdatePlan,
} from "./eval-grading-policy.js";
export type { LatencyStats } from "./percentiles.js";
export {
  validateToolCallEnvelope,
  evaluateToolCallOutcome,
  validateToolCallResult,
  buildToolCallValidationReport,
} from "./response-validation.js";
export type {
  ToolCallEnvelopeValidationDetails,
  ToolCallEnvelopeValidationResult,
  ToolCallOutcomePolicy,
  ToolCallOutcomeEvaluationResult,
  ToolCallValidationResult,
} from "./response-validation.js";
export { redactForTelemetry } from "./telemetry-redaction.js";
/**
 * @deprecated Renamed to `redactForTelemetry`. Kept as an alias so external
 * consumers do not break on the rename; there is no plan to remove it soon.
 *
 * The rename exists because this is the SENTRY redactor: it over-redacts on
 * purpose, replacing whole values rather than preserving a correlatable
 * prefix. The OAuth *display* redactor is
 * `sanitizeOAuthTraceValue` in `oauth/state-machines/trace-redaction.ts`, and
 * the two must never be confused for each other — one being used where the
 * other belongs is how a credential either leaks or becomes unusable.
 */
export { redactForTelemetry as redactSensitiveValue } from "./telemetry-redaction.js";
export {
  resolveAuthorizationPlan,
  resolveRegistrationStrategies,
} from "./oauth/authorization-plan.js";
export type {
  AuthorizationDiscoverySnapshot,
  AuthorizationPlanCapabilities,
  AuthorizationPlanInput,
  OAuthProtocolMode,
  OAuthRegistrationMode,
  OAuthRegistrationStrategy,
  ResolvedAuthorizationPlan,
} from "./oauth/authorization-plan.js";
// Shared client-registration vocabulary (single source of truth for OAuth
// flows AND the XAA debugger's Client↔Resource-AS leg).
export {
  REGISTRATION_STRATEGIES,
  DEFAULT_REGISTRATION_STRATEGY,
  DEFAULT_REGISTRATION_MODE,
  AUTH_METHODS,
  normalizeRegistrationStrategy,
  normalizeRegistrationMode,
  normalizeAuthMethod,
} from "./registration.js";
export type {
  RegistrationStrategy,
  RegistrationMode,
  AuthMethod,
} from "./registration.js";
export {
  buildEvalRunReport,
  summarizeStructuredCases,
  renderStructuredRunJson,
  renderStructuredRunJUnitXml,
  renderStructuredRunHtml,
} from "./structured-reporting.js";
export {
  buildEvalDecisionSummary,
  buildEvalDecisionSummaryFromIterations,
  buildEvalRunDecisionSummary,
  DECISION_SUMMARY_FALLBACK_NEXT_ACTION,
  formatEvalDecisionSummary,
  formatEvalRunDecisionSummary,
  NEXT_ACTION_BY_FAILURE_CATEGORY,
  readEvalRunDecisionSummary,
} from "./eval-decision-summary.js";
export type { FormatEvalRunDecisionSummaryOptions } from "./eval-decision-summary.js";
/**
 * The canonical run decision contract, re-exported from `@mcpjam/sdk/contract`.
 *
 * Mirrored onto the main entry because the CLI and the reporters consume it
 * beside the platform types, and making them import one shape from two subpaths
 * is how a consumer ends up with two copies of the type at different versions.
 */
export {
  assembleEvalRunDecisionSummary,
  EVAL_RUN_DECISION_SUMMARY_SCHEMA_VERSION,
  evalRunDecisionSummarySchema,
} from "./contract/index.js";
export type {
  EvalRunDecisionCounts,
  EvalRunDecisionDiagnostic,
  EvalRunDecisionSummary,
  EvalRunDecisionVerdict,
} from "./contract/index.js";
export {
  creditRecoveryOfIterations,
  creditRecoveryOfRefusal,
  formatCreditRecovery,
  parseCreditRecovery,
} from "./contract/index.js";
export type { CreditRecovery } from "./contract/index.js";
export { readEvalRunCreditRecovery } from "./eval-credit-recovery.js";
export {
  INCOMPLETE_CASES_LIMIT,
  incompleteCasesOfIterations,
  incompleteCasesOfRun,
  isCreditBlock,
  parseResumeSelection,
  readEvalRunIncompleteCases,
  replayLaunchResumeInstruction,
  RESUME_SOURCE_TOO_LARGE,
  resumeWithheldOf,
  stoppedRunResumeInstruction,
} from "./eval-credit-resume.js";
export type {
  EvalResumeInstruction,
  EvalResumeSelection,
  EvalResumeWithheld,
  IncompleteEvalCase,
  IncompleteEvalCases,
} from "./eval-credit-resume.js";
export type {
  EvalDecisionSummary,
  EvalDecisionSummaryCase,
  EvalDecisionSummaryInput,
  EvalDecisionVerdict,
  NormalizedEvalDecisionCase,
  StageChainStatus,
} from "./eval-decision-summary.js";
export type {
  StructuredEvalRunInput,
  StructuredCaseClassification,
  StructuredCaseResult,
  StructuredCaseWaiver,
  StructuredSummaryBucket,
  StructuredRunSummary,
  StructuredRunReport,
  StructuredRunVerdict,
} from "./structured-reporting.js";
export {
  toConformanceReport,
  renderConformanceReportJson,
  renderConformanceReportJUnitXml,
} from "./conformance-reporting.js";
export type {
  ConformanceReport,
  ConformanceReportAdvisory,
  ConformanceReportPassedAdvisory,
  ConformanceReportCase,
  ConformanceReportCaseStatus,
  ConformanceReportGroup,
  ConformanceReportKind,
  SupportedConformanceResult,
} from "./conformance-reporting.js";

// The publisher-neutral readiness algebra. Named rather than `export *`
// because both publisher barrels below already re-export parts of it under
// their own names, and a wildcard would collide with them.
export {
  DIRECTORY_OBSERVATION_CONFIDENCE,
  DIRECTORY_OBSERVATION_FINDING_CLASSES,
  DIRECTORY_OBSERVATION_LIMITS,
  DIRECTORY_OBSERVATION_REASONS,
  DIRECTORY_OBSERVATION_STATUSES,
  NOT_REQUESTED_OBSERVATIONS,
  mapObservationsToFindings,
  observationFailure,
  parseDirectoryObservationEnvelope,
} from "./directory-readiness/observations.js";
export type {
  DirectoryObservation,
  DirectoryObservationCatalog,
  DirectoryObservationConfidence,
  DirectoryObservationEnvelope,
  DirectoryObservationFindingClass,
  DirectoryObservationMapping,
  DirectoryObservationParseFailure,
  DirectoryObservationParseResult,
  DirectoryObservationReason,
  DirectoryObservationSchema,
  DirectoryObservationState,
  DirectoryObservationStatus,
} from "./directory-readiness/observations.js";

export {
  EVIDENCE_REUSE_REFUSALS,
  checkEvidenceReuse,
  sameReadinessTarget,
} from "./directory-readiness/evidence-reuse.js";
export type {
  AttributableEvidenceSource,
  EvidenceReuse,
  EvidenceReuseExpectation,
  EvidenceReuseRefusal,
} from "./directory-readiness/evidence-reuse.js";

// The shared MCP dial. NODE ENTRY ONLY — it opens sockets, so it is absent
// from `browser.ts` and from the two publisher barrels, exactly like the
// discovery modules below.
export {
  DIRECTORY_DIAL_CLIENT_INFO,
  DIRECTORY_DIAL_DEFAULTS,
  DIRECTORY_DIAL_PROTOCOL_VERSION,
  callJsonRpc as callDirectoryJsonRpc,
  dialAppResources,
  dialInitialize,
  dialMcpServer,
  dialResourceListing,
  dialToolCall,
  dialToolListing,
} from "./directory-readiness/mcp-dial.js";
export type {
  DirectoryAppResourceEvidence,
  DirectoryDialEvidence,
  DirectoryDialOptions,
  DirectoryDialRequest,
  DirectoryInitializeEvidence,
  DirectoryListingEvidence,
  DirectoryResourceEvidence,
  DirectoryToolCallEvidence,
  DirectoryToolEvidence,
} from "./directory-readiness/mcp-dial.js";
// Lazy authentication: the gate, the claims and the evidence shape are pure;
// the probe dials, so it is Node-only like the dial above.
export {
  DIRECTORY_FEATURE_CLAIMS,
  LAZY_AUTH_PROBE_LIMITS,
  isDirectoryFeatureClaim,
  lazyAuthRediscoveryTrigger,
  normalizeFeatureClaims,
  resolveLazyAuthProbeMode,
  selectLazyAuthProbeTools,
} from "./directory-readiness/lazy-auth.js";
export type {
  DirectoryFeatureClaim,
  DirectoryLazyAuthCallOutcome,
  DirectoryLazyAuthProbeConfig,
  DirectoryLazyAuthProbeEvidence,
  DirectoryLazyAuthProbeMode,
  DirectoryLazyAuthRediscovery,
  DirectoryLazyAuthToolCall,
} from "./directory-readiness/lazy-auth.js";
export { probeLazyAuthentication } from "./directory-readiness/lazy-auth-probe.js";
export type { ProbeLazyAuthenticationOptions } from "./directory-readiness/lazy-auth-probe.js";
// Directory submission forms as data: flows, answer validation, placement.
export * from "./directory-readiness/flows/index.js";
// Directory test plans: drafting, validation, call outcomes per tool.
export * from "./directory-readiness/test-plan/index.js";
// The decision scan: question ids, rule candidates, the request, grading.
export * from "./directory-readiness/decisions/index.js";
// The reviewer path. Gathering it dials, so that half is Node-only.
export * from "./directory-readiness/reviewer/index.js";
export {
  checkDirectoryReviewerIdentity,
  connectDirectoryReviewer,
  directoryReviewerReadRefusal,
  gatherDirectoryReviewerPath,
  lookupDirectoryReviewerFixtures,
  readDirectoryJsonPath,
} from "./directory-readiness/reviewer/gather.js";
export type { DirectoryReviewerClient } from "./directory-readiness/reviewer/gather.js";
export { probeDirectoryClientSignatures } from "./directory-readiness/reviewer/client-signatures.js";
// What a submission's reader resumes from, and the pack its team receives.
export * from "./directory-readiness/handoff.js";
export * from "./directory-readiness/handoff-markdown.js";
export * from "./directory-readiness/publishing-pack/index.js";
export { inspectPublishingPlugin } from "./directory-readiness/publishing-pack/manifest.js";
export {
  buildPublishingArtifacts,
  type PublishingPackAssets,
} from "./directory-readiness/publishing-pack/artifacts.js";

// Claude directory readiness. Pure data and data reasoning only — the runner
// and the dialing checks are deliberately not re-exported here, so importing
// the result model never pulls a transport in with it.
export * from "./claude-readiness/index.js";
// The one readiness module that touches the network, exported only from the
// Node entry. It is deliberately absent from `claude-readiness/index.ts` so
// that importing the result model can never pull a transport in with it.
export {
  discoverClaudeAuthEvidence,
  discoverClaudeAuthMetadata,
  traceConnectorRedirects,
} from "./claude-readiness/discovery.js";
export type { ClaudeDiscoveryOptions } from "./claude-readiness/discovery.js";
// The Claude gather half, Node-only for the same reason as the discovery
// module above: it dials, and importing a result model must never pull a
// transport in with it.
export { gatherClaudeReadinessEvidence } from "./claude-readiness/gather.js";
export type { GatherClaudeReadinessEvidenceOptions } from "./claude-readiness/gather.js";
// The side-effecting intrusive probes, likewise Node-only. The gate that arms
// them and the grading that reads them are pure and come from the barrel above.
export {
  probeDynamicRegistration,
  probeRefreshRotation,
  probeStepUpChallenge,
} from "./claude-readiness/intrusive-probes.js";
export type {
  ClaudeIntrusiveProbeOptions,
  ClaudeStepUpProbeOptions,
} from "./claude-readiness/intrusive-probes.js";

// OpenAI plugin-directory readiness. Same rule as the Claude barrel above:
// pure data and data reasoning only, so importing the result model or the
// package reader never pulls a transport in with it.
export * from "./openai-readiness/index.js";
// The Node plugin-bundle file sources: a directory on disk and a ZIP in
// memory. NODE ENTRY ONLY — they are the only `plugin-bundle` modules that
// touch `node:fs` or an archive library, and `plugin-bundle/index.ts` stays
// free of both so a browser can still validate a dropped package in the page.
export {
  DIRECTORY_ARCHIVE_OBSERVATIONS,
  collectZipArchiveObservations,
  createDirectoryPluginFileSource,
  createZipPluginFileSource,
} from "./plugin-bundle/node-file-sources.js";

// The Node XML parser for SVG dimension reads, exported ONLY here. A browser
// has `DOMParser` natively and `readImageDimensions` finds it; `@xmldom/xmldom`
// is banned from the browser entry's import graph, so the Node fallback lives
// behind this entry and is passed in as `parseXml`.
export { xmldomParseXml } from "./openai-readiness/package/svg-xml-node.js";

// Muse (Meta) connector readiness. The barrel is pure data and grading; the
// gatherer dials, so it is exported only from this Node entry.
export * from "./muse-readiness/index.js";
export { gatherMuseReadinessEvidence } from "./muse-readiness/gather.js";
export type { GatherMuseReadinessEvidenceOptions } from "./muse-readiness/gather.js";

// The OpenAI readiness modules that touch the network, exported only from the
// Node entry. They are deliberately absent from `openai-readiness/index.ts` so
// that importing the result model can never pull a transport in with it.
export {
  discoverOpenAIAuthEvidence,
  discoverOpenAIAuthMetadata,
  discoverOpenAIImportedSkills,
  fetchOpenAIDomainVerification,
  traceOpenAIEndpoint,
} from "./openai-readiness/discovery.js";
export type {
  OpenAIAuthEvidence,
  OpenAIAuthorizationServerEvidence,
  OpenAIDiscoveryOptions,
  OpenAIDomainVerificationEvidence,
  OpenAIEndpointEvidence,
} from "./openai-readiness/discovery.js";
export {
  buildOutcomeSummary,
  decideConformanceOutcome,
  isInapplicableCheck,
  isUnrunCheck,
} from "./conformance-outcome.js";
export { isAuthorizationRequiredCheck } from "./conformance-authorization.js";
export { isTimedOutCheck } from "./conformance-timeout.js";
export {
  isMissingInputCheck,
  missingInputMessage,
  noTaskCreatedMessage,
} from "./conformance-input.js";
export type {
  ConformanceRunOutcome,
  ConformanceSkipReason,
  OutcomeCheckLike,
} from "./conformance-outcome.js";
export {
  computeConformanceScore,
  describeConformanceScore,
  pooledConformanceScore,
  scorableOAuthIds,
  scoreFromAppsResult,
  scoreFromEventsResult,
  scoreFromOAuthResult,
  scoreFromProtocolResult,
  scoreFromTasksResult,
} from "./conformance-score.js";
export type {
  ConformanceAdvisoryTier,
  ConformanceScore,
  ScoredAdvisory,
} from "./conformance-score.js";
// The frozen scored-check manifest a score is computed over, plus the identity
// stamp that says which questions a given number came from.
export {
  buildConformanceProfileStamp,
  conformanceProfile,
  conformanceProfileDigest,
  partitionByProfile,
  partitionByStamp,
  unscoredCheckIds,
  CONFORMANCE_CHECKER_VERSION,
  CONFORMANCE_PROFILE_IDS,
} from "./conformance-profile.js";
export type {
  ConformanceProfile,
  ConformanceProfileId,
  ConformanceProfileStamp,
  ProfileCheckLike,
} from "./conformance-profile.js";
// Where the spec leaves a check's verdict open and MCPJam rules on it.
export {
  CONFORMANCE_RULINGS,
  conformanceRuling,
} from "./conformance-rulings.js";
export type {
  ConformanceRuling,
  ConformanceRulingDecision,
  ConformanceRulingId,
} from "./conformance-rulings.js";
// Checks a Lean model of the spec verifies, listed with each release.
export {
  VERIFIED_CONFORMANCE_CHECKS,
  verifiedConformanceCheck,
} from "./conformance-verified-checks.js";
export type { VerifiedConformanceCheck } from "./conformance-verified-checks.js";

export {
  buildConformanceRunReport,
  CONFORMANCE_RUN_SCHEMA_VERSION,
  CONFORMANCE_SUITE_KINDS,
  DEFAULT_CONFORMANCE_SUITES,
  normalizeConformanceSuites,
} from "./conformance-run-types.js";
export type {
  ConformanceRunReportV1,
  ConformanceSuiteKind,
} from "./conformance-run-types.js";
export { runConformance } from "./conformance-run.js";
export { renderConformanceRunJUnitXml } from "./conformance-run-junit.js";
export type {
  ConformanceRunProgress,
  RunConformanceConfig,
  RunConformanceOAuthConfig,
} from "./conformance-run.js";
export {
  detectCiMetadata,
  detectConformanceCiMetadata,
  detectLauncherKind,
  githubActionExternalRunId,
} from "./conformance-ci.js";
export type { ConformanceCiMetadata, LauncherKind } from "./conformance-ci.js";
export {
  finalizeConformanceRun,
  heartbeatConformanceRun,
  isConformanceReportingConfigured,
  reportConformanceRun,
  reportConformanceRunSafely,
  startConformanceRun,
  uploadConformanceSuiteReport,
} from "./report-conformance-run.js";
export type {
  ConformanceRunSource,
  ConformanceTargetInput,
  ReportConformanceRunOptions,
  ReportConformanceRunOutput,
} from "./report-conformance-run.js";
export { createConformanceRunReporter } from "./conformance-run-reporter.js";
export type { ConformanceRunReporter } from "./conformance-run-reporter.js";
// Redaction for reports that leave the machine that produced them (a stored,
// shareable run). Structural drop of raw HTTP evidence plus a credential-shaped
// key sweep — see the module header for why both layers exist.
export {
  REDACTED,
  redactConformanceReportForSharing,
  redactSharedServerUrl,
  redactUrlSecrets,
} from "./conformance-redaction.js";
export { runOAuthLogin } from "./oauth-login.js";
export type {
  OAuthLoginConfig,
  OAuthLoginDependencies,
  OAuthLoginResult,
} from "./oauth-login.js";
// Loopback authorization-code capture + PKCE primitives, reused by the CLI's
// platform login (`mcpjam cloud login`) in addition to OAuth conformance runs.
export {
  createInteractiveAuthorizationSession,
  openUrlInBrowser,
  type InteractiveAuthorizationSession,
} from "./oauth-conformance/auth-strategies/interactive.js";
export {
  generateCodeChallenge,
  generateRandomString,
} from "./oauth/state-machines/shared/pkce.js";
export { runOAuthStateMachine } from "./oauth/state-machines/runner.js";
// OAuth client emulation (HP-43): profile → generic machine knobs. Pure and
// client-name-free — per-client profiles live in the private backend.
export { deriveOAuthEmulation } from "./oauth/emulation/derive.js";
export type { DerivedOAuthEmulation } from "./oauth/emulation/derive.js";
export type {
  OAuthEmulationConfig,
  OAuthEmulationCoverage,
  OAuthEmulationDivergence,
  OAuthEmulationField,
  OAuthEmulationFieldStatus,
} from "./oauth/emulation/types.js";
export { OAUTH_EMULATION_FIELDS } from "./oauth/emulation/types.js";
export type {
  EmulatedAuthAttempt,
  EmulatedRegistrationPreference,
} from "./oauth/emulation/types.js";
export {
  isInvalidRedirectUriRejection,
  planCompletionSafeRedirects,
} from "./oauth/emulation/redirects.js";
export type { CompletionSafeRedirectPlan } from "./oauth/emulation/redirects.js";
// Node-only: runs the emulated ladder over the hardened OAuth networking path.
export { runEmulatedOAuthPreflight } from "./oauth/emulation/preflight.js";
export type {
  EmulatedAuthAttemptResult,
  EmulatedOAuthPreflightConfig,
  EmulatedOAuthPreflightOutcome,
  EmulatedOAuthPreflightResult,
} from "./oauth/emulation/preflight.js";
export type {
  OAuthAuthorizationRequestResult,
  OAuthStateMachineRunConfig,
  OAuthStateMachineRunResult,
} from "./oauth/state-machines/runner.js";
export {
  createOAuthTraceProjectionContext,
  projectOAuthTraceSnapshot,
} from "./oauth/state-machines/trace.js";
export type {
  OAuthTraceProjectionContext,
  OAuthTraceSnapshot,
  OAuthTraceStepSnapshot,
  OAuthTraceStepStatus,
} from "./oauth/state-machines/trace.js";
// XAA (ID-JAG) client identity + shared client registration. Exported from
// the Node entry too: the inspector server hosts the XAA client-metadata
// document and needs the builder/evaluator server-side.
export {
  ID_JAG_GRANT_PROFILE,
  ID_JAG_TOKEN_TYPE,
  ID_TOKEN_TOKEN_TYPE,
  SAML2_TOKEN_TYPE,
  JWT_BEARER_GRANT,
  TOKEN_EXCHANGE_GRANT,
  XAA_DEBUG_IDP_CLIENT_ID,
  XAA_DEBUG_CLIENT_ID_METADATA_URL,
  XAA_CONFIDENTIAL_CIMD_ORIGIN,
  XAA_CONFIDENTIAL_CIMD_PATH_PREFIX,
  buildConfidentialCimdUrl,
  decodeConfidentialCimdKey,
  getConfidentialCimdReflectorMetadata,
  UNVERIFIED_CONFIDENTIAL_CIMD_CLIENT_NAME,
  evaluateIdJagClientMetadata,
  getXaaConnectClientMetadata,
  getXaaDebugClientMetadata,
} from "./oauth/client-identity.js";
export {
  initXaaClientKeyPair,
  getXaaClientJwks,
  resetXaaClientKeyPairForTests,
  XAA_CLIENT_KID,
} from "./xaa/mint/client-keypair.js";
export type {
  IdJagClientMetadataEvaluation,
  IdJagMetadataEvidence,
} from "./oauth/client-identity.js";
export {
  buildDynamicClientRegistrationRequest,
  executeDynamicClientRegistration,
} from "./oauth/state-machines/shared/dynamic-client-registration.js";
export type {
  DynamicClientRegistrationCredentials,
  DynamicClientRegistrationOutcome,
} from "./oauth/state-machines/shared/dynamic-client-registration.js";
export {
  validateClientIdMetadataUrl,
  isLoopbackHost,
  isLoopbackClientMetadataUrl,
} from "./oauth/state-machines/shared/client-id-metadata.js";
export {
  decodeJWT,
  decodeJWTParts,
  formatJWTTimestamp,
} from "./oauth/state-machines/shared/jwt.js";
export type { DecodedJwtParts } from "./oauth/state-machines/shared/jwt.js";

// XAA (Cross-App Access / ID-JAG) mock-IdP mint — node-only (crypto/fs).
// Consumed by the inspector server and the CLI's headless `runXaaFlow`.
export * from "./xaa/index.js";

// HostExecutor interface (for deterministic testing without concrete HostRunner)
export type { HostExecutor, PromptOptions } from "./HostExecutor.js";

// AI SDK stop condition helpers re-exported for HostRunner.run()
export { hasToolCall, stepCountIs } from "ai";
export type { StopCondition } from "ai";

// HostRunner
export { HostRunner } from "./HostRunner.js";
export type { HostRunnerConfig } from "./HostRunner.js";

// PromptResult class (preferred over HostRunner's interface)
export { PromptResult } from "./PromptResult.js";

// Validators for tool call matching
export {
  matchToolCalls,
  matchToolCallsSubset,
  matchAnyToolCall,
  matchToolCallCount,
  matchNoToolCalls,
  // Argument-based validators (Phase 2.5)
  matchToolCallWithArgs,
  matchToolCallWithPartialArgs,
  matchToolArgument,
  matchToolArgumentWith,
} from "./validators.js";

// EvalTest - Single test that can run standalone
export { EvalTest } from "./EvalTest.js";
export type {
  EvalTestConfig,
  EvalTestRunOptions,
  EvalRunResult,
  IterationResult,
} from "./EvalTest.js";

// EvalSuite - Groups multiple EvalTests
export { EvalSuite, UnsupportedModelSelectionError } from "./EvalSuite.js";
export type {
  EvalSuiteClientOptions,
  EvalSuiteConfig,
  EvalSuiteResult,
  TestResult,
} from "./EvalSuite.js";

// The events an eval run sends to `onEvent`
export type {
  EvalCaseFinishEvent,
  EvalCaseStartEvent,
  EvalExecutionFinishEvent,
  EvalIdentityEvent,
  EvalIterationFinishEvent,
  EvalIterationRef,
  EvalIterationStartEvent,
  EvalObserverCallback,
  EvalObserverError,
  EvalRunEvent,
  EvalRunEventBase,
  EvalRunFinishEvent,
  EvalRunStartEvent,
  EvalRunTermination,
  EvalSetupEvent,
} from "./eval-run-event-types.js";

// Eval reporting APIs (DX-first ingestion)
export {
  reportEvalResults,
  reportEvalResultsSafely,
} from "./report-eval-results.js";
export { createEvalRunReporter } from "./eval-run-reporter.js";
export { reportEvalResultsWithReceipt } from "./eval-reporting-receipt.js";
export type {
  CreateEvalRunReporterInput,
  EvalRunReporter,
} from "./eval-run-reporter.js";
export { uploadEvalArtifact } from "./upload-eval-artifact.js";
export type {
  UploadEvalArtifactInput,
  EvalArtifactFormat,
} from "./upload-eval-artifact.js";
export type {
  EvalExpectedToolCall,
  EvalCiMetadata,
  EvalReportingReceipt,
  EvalReportingWarning,
  EvalTraceInput,
  EvalTraceSpanCategory,
  EvalTraceSpanInput,
  EvalWidgetCsp,
  EvalWidgetPermissions,
  EvalWidgetSnapshotInput,
  EvalResultInput,
  MCPServerReplayConfig,
  SelectedEvalClient,
  MCPJamReportingConfig,
  ReportEvalResultsInput,
  ReportEvalResultsOutput,
} from "./eval-reporting-types.js";
// How MCPJam's client made each MCP call, and why it failed, for trace spans.
export { describeMcpCall } from "./mcp-client-manager/mcp-call-fields.js";
export type {
  DescribeMcpCallInput,
  McpCallSpanFields,
} from "./mcp-client-manager/mcp-call-fields.js";
export type {
  McpCallFacts,
  McpCallFactsReader,
  McpCallTarget,
} from "./mcp-client-manager/mcp-call-target.js";
// What one tool call cost (user wait, requests, task), for its span.
export { toolCallSpanFields } from "./mcp-client-manager/tool-call-summary.js";
export type {
  ToolCallMeter,
  ToolCallSummary,
  ToolCallSummarySpanFields,
} from "./mcp-client-manager/tool-call-summary.js";
// Request `_meta` a host attaches to one model tool call, and whether MCPJam's
// engines send trace context on a host's tool calls. Root entry only.
export {
  withToolCallMetadata,
  toolCallMetadataOf,
} from "./mcp-client-manager/tool-call-metadata.js";
export type { ToolCallMetadata } from "./mcp-client-manager/tool-call-metadata.js";
export {
  MCPJAM_TRACE_CONTEXT_EXTENSION_ID,
  resolveHostTraceContext,
} from "./host-config/trace-context-policy.js";
export type { TraceContextHost } from "./host-config/trace-context-policy.js";

export {
  finalizePassedForEval,
  isCallToolResultError,
  traceIndicatesToolExecutionFailure,
  traceMessagePartIndicatesToolFailure,
} from "./eval-tool-execution.js";

// `executeTool` returns `CallToolResult | Record<string, unknown>`, so reading
// `.content` off it does not type-check. These are the narrowings the manager
// itself uses; a caller in TypeScript needs one of them to get past the union.
export {
  assertCallToolResult,
  isCallToolResult,
} from "./mcp-client-manager/result-guards.js";
export type { FinalizeEvalPassedParams } from "./eval-tool-execution.js";

// Eval result mapping utilities
export type {
  PromptsToEvalResultOverrides,
  RunToEvalResultsOptions,
  SuiteRunToEvalResultsOptions,
} from "./eval-result-mapping.js";
export { promptsToEvalResult } from "./eval-result-mapping.js";

// Core SDK types
export type {
  LLMProvider,
  CompatibleProtocol,
  CustomProvider,
  LLMConfig,
  ToolCall,
  TokenUsage,
  LatencyBreakdown,
  PromptResultData,
  // AI SDK message types (re-exported for convenience)
  CoreMessage,
  CoreUserMessage,
  CoreAssistantMessage,
  CoreToolMessage,
} from "./types.js";

// Model factory utilities
export {
  parseLLMString,
  createModelFromString,
  parseModelIds,
  createCustomProvider,
  PROVIDER_PRESETS,
} from "./model-factory.js";
export type {
  BaseUrls,
  CreateModelOptions,
  ParsedLLMString,
  ProviderLanguageModel,
} from "./model-factory.js";

// Reviewed canonical ↔ native model ids (the BYOK Anthropic path sends the
// native one). Also on `@mcpjam/sdk/model-factory`.
export {
  ANTHROPIC_NATIVE_MODEL_IDS,
  OPENAI_NATIVE_MODEL_IDS,
  GOOGLE_NATIVE_MODEL_IDS,
  nativeModelIdFor,
  anthropicNativeModelId,
} from "./model-native-ids.js";
export type { NativeModelIdMapping } from "./model-native-ids.js";

// Which sampling parameters a model accepts. Also exported from
// `@mcpjam/sdk/browser` so client code can gate a temperature control without
// pulling the Node graph in; exported here so a Node consumer building its own
// request doesn't re-derive the version thresholds locally.
export { modelRejectsTemperature } from "./model-sampling-support.js";

// MCP tool names a provider rejects (`cart.add`), aliased on the wire only.
export {
  createToolNameAliases,
  renameToolNamePart,
  renameToolNamesInMessages,
  withProviderSafeToolNames,
} from "./provider-tool-names.js";
export type { ToolNameAliases } from "./provider-tool-names.js";
export { withUniqueToolCallIds } from "./tool-call-ids.js";

// Progressive MCP tool discovery: the `search_mcp_tools` / `load_mcp_tools`
// meta-tools, the tool catalog, the On / Auto / Off plan and the per-step
// gating. `HostRunner` and the Inspector's hosted turns run the same code.
export {
  DEFAULT_TOOL_DISCOVERY_POLICY,
  META_TOOL_LOAD,
  META_TOOL_NAMES,
  META_TOOL_SEARCH,
  buildToolCatalog,
  commitNewlyLoaded,
  createDiscoveryState,
  decideProgressivePlan,
  gateToolsToActiveSubset,
  hydrateDiscoveryStateFromHistory,
  lookupToolIdByModelName,
  parseProgressiveToolsEnv,
  resolveActiveToolNames,
  shouldForceInitialToolSearch,
} from "./progressive-discovery/discovery.js";
export type {
  ProgressiveDiscoveryOptions,
  ProgressiveToolPlan,
  ToolCatalogEntry,
  ToolDiscoveryState,
} from "./progressive-discovery/discovery.js";
export { discoveryRunMetadata } from "./sdk-version.js";
export {
  planDiscoveryStep,
  validateDeferredToolInputs,
  redactUnavailableToolError,
  earlyToolInputError,
} from "./progressive-discovery/step.js";
export type { DiscoveryStep } from "./progressive-discovery/step.js";
export {
  collectRejectedToolCalls,
  markRejectedCalls,
} from "./progressive-discovery/rejected-calls.js";
export { createProgressiveMetaTools } from "./progressive-discovery/meta-tools.js";
export type {
  LoadMcpToolsResult,
  ProgressiveMetaToolsConfig,
  SearchMcpToolsResult,
} from "./progressive-discovery/meta-tools.js";

// Widget helpers (for injecting OpenAI compat runtime into MCP App HTML)
export {
  serializeForInlineScript,
  injectOpenAICompat,
  extractBaseUrl,
  generateUrlPolyfillScript,
  WIDGET_BASE_CSS,
  buildRuntimeConfigScript,
  injectScripts,
  normalizeWidgetCspMeta,
  buildCspHeader,
  buildCspMetaContent,
  buildChatGptRuntimeHead,
} from "./widget-helpers.js";
export type { CspMode, WidgetCspMeta, CspConfig } from "./widget-helpers.js";

// Host-side sandbox policy resolver (SEP-1865 + ChatGPT Apps). Pure
// resolver consumed by both client-side renderers and server-side route
// handlers that build CSP / permission policy for untrusted UI.
export {
  resolveSandboxCsp,
  resolveSandboxPermissions,
} from "./sandbox-policy.js";
export type {
  SandboxCspMode,
  SandboxPermissionsMode,
  SandboxCspDomainSet,
  SandboxCspPolicy,
  SandboxPermissionsPolicy,
  ResourceDeclaredCsp,
  EffectiveSandboxCsp,
  EffectiveSandboxPermissions,
  ResolveSandboxCspArgs,
  ResolveSandboxPermissionsArgs,
} from "./sandbox-policy.js";

// OAuth proxy helpers (shared by inspector server routes and the CLI)
export {
  OAuthProxyError,
  validateUrl,
  executeOAuthProxy,
  executeDebugOAuthProxy,
  fetchOAuthMetadata,
} from "./oauth-proxy.js";
export type { OAuthProxyRequest, OAuthProxyResponse } from "./oauth-proxy.js";
export {
  isTlsTrustFailure,
  isUnreachableTargetFailure,
  TLS_TRUST_FAILURE,
  tlsTrustFailure,
  UNREACHABLE_TARGET_FAILURE,
  unreachableTargetFailure,
} from "./oauth-proxy-error.js";

// Skill reference (SKILL.md content for agent brief generation)
export { EXPLORE_TO_SDK_EVALS_SKILL_MD, SKILL_MD } from "./skill-reference.js";

// Error describer — single source of truth for friendly error titles,
// likely causes, next steps, and docs anchors. Browser-safe; mirrored on
// `@mcpjam/sdk/browser` so client code can call `describeError` without
// dragging in Node-only deps.
export {
  describeError,
  describeAsSlug,
  orgPolicySlugForCode,
  isNormalizedError,
  originOf,
  ERROR_CATALOG,
  extractNodeErrno,
  RETRYABLE_NODE_ERROR_CODES,
  summarizeBearerChallenge,
  bodyKindFromContentType,
  CONTEXT_LENGTH_EXCEEDED_MESSAGE,
  contextLengthCounts,
} from "./error-describer/index.js";
export type {
  BearerChallengeSummary,
  DescribeContext,
  ErrorOrigin,
  NormalizedError,
  ErrorCatalogEntry,
  ErrorCatalogSlug,
} from "./error-describer/index.js";

// The organization AI-key policy's refusal codes and how each is handled.
// Pure, browser-safe; also exported from `@mcpjam/sdk/browser`.
export {
  AI_CONFIGURATION_REFUSAL_CODES,
  AI_EXECUTION_REFUSAL_CODES,
  AI_REFUSAL_CODES,
  AI_RETRYABLE_REFUSAL_CODES,
  AI_REUSED_REFUSAL_CODES,
  aiRefusalClass,
  isAiExecutionRefusalCode,
  recognizedAiRefusalCode,
} from "./ai-refusal-codes.js";
export type {
  AiExecutionRefusalCode,
  AiRefusalClass,
  AiRefusalCode,
} from "./ai-refusal-codes.js";

// OAuth conformance
export {
  OAuthConformanceTest,
  OAuthConformanceSuite,
  formatOAuthConformanceHuman,
  formatOAuthConformanceSuiteHuman,
  createRemoteBrowserAuthorizationController,
  normalizeCustomHeaders,
  oauthConformanceProfileSchema,
} from "./oauth-conformance/index.js";
export type {
  ConformanceResult as OAuthConformanceResult,
  ConformanceStepId as OAuthConformanceStepId,
  MCPOAuthReadinessId,
  MCPOAuthReadinessWarning,
  OAuthConformanceCheckId,
  OAuthConformanceProfile,
  RemoteBrowserAuthorizationCode,
  RemoteBrowserAuthorizationController,
  RemoteBrowserAuthorizationControllerOptions,
  RemoteBrowserAuthorizationInput,
  StepResult as OAuthConformanceStepResult,
  VerificationResult as OAuthVerificationResult,
} from "./oauth-conformance/index.js";

// MCP conformance
export {
  MCPConformanceTest,
  MCPConformanceSuite,
} from "./mcp-conformance/index.js";
export type {
  MCPCheckCategory,
  MCPCheckEra,
  MCPCheckEras,
  MCPCheckId,
  MCPCheckResult,
  MCPCheckStatus,
  MCPConformanceConfig,
  MCPConformanceResult,
  MCPConformanceSuiteConfig,
  MCPConformanceSuiteResult,
  MCPLogLevel,
  MCPReadinessId,
  MCPReadinessSpecStrength,
  MCPReadinessWarning,
  MCPPassedAdvice,
  MCPServerSurfaceSnapshot,
} from "./mcp-conformance/index.js";
export {
  CHECK_ERAS,
  CHECK_FIRST_PROTOCOL_VERSION,
  checkRunsOnVersion,
  MCP_CHECK_CATEGORIES,
  MCP_CHECK_IDS,
  MCP_LOG_LEVELS,
  MCP_PROTOCOL_VERSION_ERA_IDS,
  MCP_READINESS_IDS,
  PROTOCOL_VERSION_ERAS,
  READINESS_ERAS,
  REMOVED_MCP_CHECK_IDS,
  RETIRED_MCP_CHECK_IDS,
  RETIRED_MCP_READINESS_IDS,
  canRunConformance,
  isHttpServerConfig,
} from "./mcp-conformance/index.js";
export type {
  ConformanceSuiteId,
  ConformanceSupport,
  MCPConformanceFixtures,
} from "./mcp-conformance/index.js";
// Wire-schema validation: the run-wide message record and the validator that
// grades it against the revision's published JSON Schema. Node-only (Ajv),
// which is why it is absent from `@mcpjam/sdk/browser`.
export {
  WireObservationRecorder,
  WireSchemaValidator,
  CORE_WIRE_SCHEMAS,
  EXTENSION_SCHEMA_REVISIONS,
  EXTENSION_WIRE_SCHEMAS,
  TASKS_EXTENSION_ID,
} from "./mcp-conformance/index.js";
export type {
  ObservedRequestId,
  ObservedWireMessage,
  WireSchemaDocument,
  WireSchemaValidationReport,
  WireSchemaViolation,
} from "./mcp-conformance/index.js";

// MCP Apps conformance
export {
  MCPAppsConformanceTest,
  MCPAppsConformanceSuite,
  gradeMCPApps,
  planMCPAppsResourceReads,
} from "./apps-conformance/index.js";
export type {
  MCPAppsGrading,
  MCPAppsGradingInput,
  MCPAppsResourceReadPlan,
  MCPAppsCheckCategory,
  MCPAppsCheckId,
  MCPAppsCheckResult,
  MCPAppsCheckStatus,
  MCPAppsConformanceConfig,
  MCPAppsConformanceFixtures,
  MCPAppsConformanceResult,
  MCPAppsConformanceSuiteConfig,
  MCPAppsConformanceSuiteDefaults,
  MCPAppsConformanceSuiteResult,
  MCPAppsConformanceSuiteRun,
  MCPAppsReadinessId,
  MCPAppsReadinessWarning,
  MCPAppsResourceReadOutcome,
  MCPAppsToolCallFixture,
} from "./apps-conformance/index.js";
export {
  MCP_APPS_CHECK_CATEGORIES,
  MCP_APPS_CHECK_IDS,
  MCP_APPS_SELECTABLE_CHECK_IDS,
  MCP_APPS_READINESS_IDS,
} from "./apps-conformance/index.js";

// MCP Tasks conformance
export { MCPTasksConformanceTest } from "./tasks-conformance/index.js";
export type {
  MCPTasksCheckCategory,
  MCPTasksCheckId,
  MCPTasksCheckResult,
  MCPTasksCheckStatus,
  MCPTasksConformanceConfig,
  MCPTasksConformanceResult,
  MCPTasksReadinessId,
  MCPTasksReadinessWarning,
  MCPTasksRunOutcome,
  MCPTasksSkipReason,
  MCPTasksUncheckedAdvice,
} from "./tasks-conformance/index.js";
export {
  decideOutcome,
  MCP_TASKS_CHECK_CATEGORIES,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_READINESS_IDS,
  REMOVED_MCP_TASKS_CHECK_CATEGORIES,
  REMOVED_MCP_TASKS_CHECK_IDS,
  RENAMED_MCP_TASKS_CHECK_IDS,
  resolveProbeTool,
} from "./tasks-conformance/index.js";

// MCP Tasks runtime — the lifecycle engine, the wire adapters, the creation
// fan-out, the `await` driver, and the tool-call seam. Previously reachable
// only through `@mcpjam/sdk/browser`, which left every Node consumer (the
// inspector server, the CLI) re-deriving these rules locally.
export {
  TaskLifecycleEngine,
  taskLifecycleKey,
  isTerminalLifecycleStatus,
  toTaskLifecycleSnapshot,
  TERMINAL_LIFECYCLE_STATUSES,
  extensionTaskToObservation,
  legacyTaskToObservation,
  isUnknownTaskError,
  isTasksDeclarationRequiredError,
  parseRetryAfterMs,
  UNKNOWN_TASK_ERROR_CODE,
  TASKS_DECLARATION_REQUIRED_ERROR_CODE,
  TaskCreatedSink,
  driveTaskToTerminal,
  runToolTaskSeam,
  toolTaskSeamOptionsFor,
  TASK_SEAM_META_KEY,
  isCreateTaskExtResult,
  assertCreateTaskExtResult,
  assertGetTaskExtResult,
  InvalidTaskExtPayloadError,
  isInvalidTaskExtPayloadError,
  resolveTasksSupport,
} from "./mcp-client-manager/index.js";
export type {
  LiveTasksWire,
  TaskLifecycleIdentity,
  TaskLifecycleObservation,
  TaskLifecycleSnapshot,
  TaskLifecycleStatus,
  TaskCreatedConsumer,
  TaskCreatedEvent,
  TaskCreationSurface,
  TaskAwaitOutcome,
  TaskAwaitResult,
  ToolTaskAwaitOptions,
  ToolTaskSeamContext,
  ToolTaskSeamMeta,
  ToolTaskSeamOptions,
  TasksSupport,
  TasksWire,
} from "./mcp-client-manager/index.js";

export type {
  ConformanceResult,
  ConformanceStepId,
  OAuthConformanceAuthConfig,
  OAuthConformanceClientConfig,
  OAuthConformanceConfig,
  OAuthConformanceSuiteConfig,
  OAuthConformanceSuiteDefaults,
  OAuthConformanceSuiteFlow,
  OAuthConformanceSuiteResult,
  OAuthInsufficientScopeProbe,
  OAuthVerificationConfig,
  StepResult,
  VerificationResult,
} from "./oauth-conformance/index.js";
export {
  CONFORMANCE_CHECK_METADATA,
  MCP_OAUTH_READINESS_IDS,
} from "./oauth-conformance/index.js";
export {
  APPS_CHECK_SOURCES,
  CONFORMANCE_CHECK_SOURCES,
  OAUTH_CHECK_SOURCES,
  PROTOCOL_CHECK_SOURCES,
  TASKS_CHECK_SOURCES,
  conformanceCheckSourceUrl,
} from "./conformance-sources.js";
export type {
  ConformanceCheckSource,
  ConformanceSourcedCheckId,
} from "./conformance-sources.js";

// MCP Operations (pure functions for common MCP workflows)
export {
  listResources,
  readResource,
  listPrompts,
  listPromptsMulti,
  getPrompt,
  listTools,
  withEphemeralClient,
  withDisposableManager,
  listAllServerSkills,
} from "./operations.js";

export type {
  ListResourcesParams,
  ReadResourceParams,
  ListPromptsParams,
  ListPromptsMultiParams,
  GetPromptParams,
  ListToolsParams,
  WithEphemeralClientOptions,
  ListAllServerSkillsParams,
  ListAllServerSkillsResult,
} from "./operations.js";

// The versioned evaluation contract (browser-safe; also exported in full from
// `@mcpjam/sdk/contract`). Re-exported here so a code-first author can build a
// custom scorer without a second import path.
export {
  aggregateEvaluationConfigHash,
  allGatingScorersPassed,
  buildEvaluationConfigSnapshot,
  canonicalDigest,
  canonicalJson,
  definitionHash,
  errorScoreResult,
  evaluationConfigHash,
  finalizeScoreResult,
  notApplicableScoreResult,
  resolveScoreDefinition,
  scorePassed,
  sha256Hex,
  skippedScoreResult,
  PREDICATES_VERSION,
  evaluationConfigSnapshotSchema,
  resolvedScoreDefinitionSchema,
  scoreResultSchema,
} from "./contract/index.js";
export type {
  EvaluationConfigSnapshot,
  ResolvedScoreDefinition,
  ScoreDefinition,
  ScoreRawOutcome,
  ScoreResult,
  ScoreStatus,
  ScorerContextV1,
  ScorerErrorPolicy,
  ScorerIdSource,
  ScorerRole,
} from "./contract/index.js";

// The same contract under the canonical evaluator vocabulary — an evaluator is
// an assertion or a judge, and both report one result shape. Additive: every
// name above keeps working, and the definitions underneath are the same objects
// with the same hash payload, so nothing an author already wrote changes
// identity by adopting these. See `docs/evals-vocabulary-consolidation.md`.
export {
  EVALUATOR_KINDS,
  EVALUATOR_RESULT_SCHEMA_VERSION,
  allGatingEvaluatorsPassed,
  errorEvaluatorResult,
  evaluatorDefinitionHash,
  evaluatorKindOf,
  evaluatorKindSchema,
  evaluatorResultArraySchema,
  evaluatorResultSchema,
  evaluatorStatusSchema,
  finalizeEvaluatorResult,
  fromEvaluatorResult,
  notApplicableEvaluatorResult,
  resolveEvaluatorDefinition,
  skippedEvaluatorResult,
  toEvaluatorResult,
  toScoreRawOutcome,
} from "./contract/index.js";
export type {
  Assertion,
  AssertionResult,
  AssertionScope,
  EvaluatorConfigSnapshot,
  EvaluatorContextV1,
  EvaluatorDefinition,
  EvaluatorErrorPolicy,
  EvaluatorIdSource,
  EvaluatorKind,
  EvaluatorRawOutcome,
  EvaluatorResult,
  EvaluatorRole,
  EvaluatorStatus,
  ResolvedEvaluatorDefinition,
} from "./contract/index.js";

// The v2 run verdict policy (browser-safe; exported in full from
// `@mcpjam/sdk/contract`). Re-exported here for the same reason as the scoring
// contract above: a code-first author reading a decision should not need a
// second import path to name its parts.
//
// CONTRACT ONLY in this wave — there is no producer behind these types yet, so
// nothing in the SDK emits an `EvalVerdictDecision`. Anything that reads one
// must check `verdictPolicyVersion === EVAL_VERDICT_POLICY_VERSION` first: a
// row without the field is a legacy percent-threshold row, NOT a v2 row.
export {
  EVAL_RATE_MEASUREMENT_STATES,
  EVAL_RUN_VERDICTS,
  EVAL_TRIAL_EXCLUSION_REASONS,
  EVAL_VERDICT_DECISION_REASONS,
  EVAL_VERDICT_POLICY_SCHEMA_ID,
  EVAL_VERDICT_POLICY_VERSION,
  evalCaseVerdictAggregationSchema,
  evalRateMeasurementSchema,
  evalRunVerdictSchema,
  evalVerdictDecisionSchema,
  isEvalRunVerdict,
  isEvalTrialExclusionReason,
  isEvalVerdictDecisionReason,
  isEvalVerdictPolicyV2,
  resolvedEvalValidityPolicySchema,
} from "./contract/index.js";
export type {
  EvalCaseVerdictAggregation,
  EvalRateMeasurement,
  EvalRateMeasurementState,
  EvalRunVerdict,
  EvalTrialExclusionReason,
  EvalTrialExclusions,
  EvalValidityCoverage,
  EvalVerdictDecision,
  EvalVerdictDecisionReason,
  EvalVerdictPolicyVersion,
  EvalVerdictValidity,
  ResolvedEvalValidityPolicy,
} from "./contract/index.js";

// Execution budgets — the eval/swarm clock contract (§3.1). Re-exported from
// the main entry because the inspector server and the CLI both resolve budgets,
// and `@mcpjam/sdk/contract` is the browser-safe subset the client uses.
export {
  EXECUTION_BUDGET_CEILINGS,
  EXECUTION_BUDGET_DEFAULTS,
  EXECUTION_BUDGET_EXCEEDS_CEILING,
  RESOLVED_EXECUTION_BUDGET_FIELDS,
  UNIT_TIMEOUT_FIELD,
  evalExecutionBudgetsSchema,
  lowerExecutionBudgetCeilings,
  platformExecutionBudgetCeilings,
  platformExecutionBudgetDefaults,
  resolveExecutionBudgets,
  resolveExecutionBudgetsForSurface,
  resolvedExecutionBudgetsSchema,
  swarmExecutionBudgetsSchema,
} from "./contract/index.js";
export type {
  AuthoredExecutionBudgets,
  EvalExecutionBudgets,
  ExecutionBudgetResolution,
  ExecutionBudgetSource,
  ExecutionBudgetSurface,
  ExecutionBudgetViolation,
  ResolvedExecutionBudgetField,
  ResolvedExecutionBudgets,
  ResolvedExecutionBudgetValues,
  SwarmExecutionBudgets,
} from "./contract/index.js";

// The run supervisor's signal plumbing. `withDeadline` in the inspector server
// composes with this, and the swarm runner's hand-rolled twin is replaced by it.
export { composeAbortSignals } from "./compose-abort-signals.js";

// The scorer runtime. Main-entry only — `judgeScorer` reaches the model
// factory, which is not browser-safe.
export {
  DEFAULT_JUDGE_THRESHOLD,
  DEFAULT_SCORER_CONCURRENCY,
  DEFAULT_SCORER_TIMEOUT_MS,
  JUDGE_TEMPLATE_VERSION,
  judgeScorer,
  predicateScorer,
  runScorers,
  scoresPassed,
} from "./scorers/index.js";
export type {
  JudgeScorerOptions,
  PredicateScorerOptions,
  Scorer,
  ScorerRunOptions,
} from "./scorers/index.js";

// The evaluator runtime (main entry only — `judge()` reaches the model factory,
// which is not browser-safe). `assertion()` and `judge()` build their
// definitions through the same functions `predicateScorer` and `judgeScorer`
// use, so a case migrated one rule at a time keeps every evaluator identity it
// had. See `docs/evals-vocabulary-consolidation.md`.
export {
  DEFAULT_EVALUATOR_CONCURRENCY,
  DEFAULT_EVALUATOR_TIMEOUT_MS,
  assertion,
  evaluatorsPassed,
  judge,
  runEvaluators,
  runEvaluatorsProjected,
  toEvaluatorRawOutcome,
} from "./evaluators/index.js";
export type {
  AnyEvaluator,
  AssertionEvaluator,
  Evaluator,
  EvaluatorRunOptions,
  JudgeEvaluator,
  JudgeOptions,
} from "./evaluators/index.js";

// The gate engine. ONE evaluator behind `assertGate` (code-first) and
// `mcpjam cloud eval gate` (hosted), so a CI gate cannot be green on one path and
// red on the other.
export {
  GATE_WAIVER_MAX_DURATION_MS,
  GATE_WAIVER_MAX_REASON_LENGTH,
  GATE_WAIVER_REASON_NOTICE,
  GateError,
  applyGateWaiver,
  assertGate,
  evaluateGates,
  formatGateReport,
  formatGateWaiverLine,
  gateInputFromPlatformRun,
  gateInputFromRunResult,
  gateInputFromSuiteResult,
  gateOutcomeVerdict,
  isGateWaiverInForce,
  passRateFractionFromPercent,
} from "./gates.js";
export { COMPARATIVE_GATE_FIELDS } from "./gates.js";
export type {
  GateInput,
  GatePolicy,
  GateReport,
  GateScore,
  GateStatus,
  GateVerdict,
  GateWaiver,
  ScoreIntegrity,
} from "./gates.js";

// Run-over-run comparison: the statistics, and the gates built on them.
// Separate from the single-run engine because the question is different —
// "did these two runs measure the same thing, and if so did it get worse?"
export { evaluateCompareGates } from "./compare-gates.js";
export type {
  CompareGateInput,
  DeterministicScoreRegression,
} from "./compare-gates.js";
export {
  DEFAULT_MIN_EFFECT_SIZE,
  DEFAULT_MIN_SAMPLE_SIZE,
  Z_95,
  assessPassRateRegression,
  detectFlakyCases,
  newcombeDifferenceInterval,
  wilsonInterval,
} from "./compare-stats.js";
export type {
  ConfidenceInterval,
  DifferenceInterval,
  FlakyCase,
  ProportionSample,
  RegressionAssessment,
  RegressionVerdict,
} from "./compare-stats.js";

// Eval matchers (browser-safe; also exported from `@mcpjam/sdk/matchers`)
export { evaluateToolCalls } from "./matchers.js";
export type {
  EvalArgumentMismatch,
  EvalMatchOptions,
  EvalOutOfOrderToolCall,
  EvalToolCall,
  EvalToolCallMatchResult,
  EvalToolCallRetry,
} from "./matchers.js";

// HostConfig — the public `Host` builder (also at `@mcpjam/sdk/host-config`).
// SOURCE OF TRUTH for the host shape + canonicalizer + hash; the Convex
// backend hand-mirrors it under a golden-vector parity test. The canonicalizer
// itself is internal — `Host.toJSON()` / `Host.hash()` are the public seam.
// `McpProtocolVersion` is intentionally omitted here — already exported above.
export {
  Host,
  HostRuntime,
  isHostJson,
  snapshotHostSource,
  assertHostServersKnown,
  resolveKnownServerIds,
} from "./host-config/index.js";
export type {
  HostServerRegistry,
  HostSource,
  HostRuntimeDefaults,
  HostRuntimeManager,
} from "./host-config/index.js";
export type {
  HostInit,
  HostJson,
  HostMcp,
  HostComputer,
  HostServerOverride,
  HostConnectionDefaults,
  HostStyleId,
  Harness,
  McpToolResultImageRendering,
  McpToolResultImageRenderingPolicy,
  McpToolResultImageRenderPlacement,
  ModelVisibleMcpToolResults,
  ModelVisibleStructuredContent,
  ServerId,
  CspDomainSet,
  OpenAiAppsCapabilities,
  McpAppsCapabilities,
  ToolParamHeaderMirroring,
  PaginationTraversalMode,
  MrtrSupport,
} from "./host-config/index.js";

// Saved model selection (also at `@mcpjam/sdk/host-config`). Pure and
// browser-safe.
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
} from "./host-config/index.js";
export {
  reasoningEffortProviderOptions,
  selectionConfigKey,
  selectionIfMatches,
  isDefaultSelection,
  comparisonKey,
  executionVariantSelectionKey,
  selectionDistinguishers,
  defaultReasoningEffort,
  supportedReasoningEfforts,
  harnessReasoningEfforts,
} from "./host-config/index.js";
export type {
  ReasoningEffortProviderOptions,
  ReasoningEffortRoute,
  SupportedReasoningEffortsInput,
} from "./host-config/index.js";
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
} from "./host-config/index.js";

// Execution record: what a run or turn actually ran on (also at
// `@mcpjam/sdk/host-config`). Pure and browser-safe.
export {
  EXECUTION_RAILS,
  EXECUTION_DEVIATION_KINDS,
  PROVIDER_DEFAULT_MAX_OUTPUT_TOKENS,
  MAX_EXECUTION_ATTEMPTS,
  readExecutionRecord,
  executionRailLabel,
  executionDeviationTitle,
  describeExecutionRoute,
  describeMaxOutputTokens,
  describeExecutionSettings,
  describeExecutionModel,
  formatExecutionProvenanceLine,
  describeExecutionRequest,
  describeExecutionAttempts,
  summarizeExecutionRecord,
  formatExecutionDeviationLine,
} from "./host-config/index.js";
export type {
  ExecutionRecord,
  ExecutionRail,
  KnownExecutionRail,
  ExecutionOffering,
  ExecutionAttempt,
  ExecutionAttemptOutcome,
  ExecutionDeviation,
  ExecutionDeviationKind,
  KnownExecutionDeviationKind,
  ExecutionProvenanceSummary,
} from "./host-config/index.js";

// MCPJam's Tasks **product policy** (`com.mcpjam/tasks`) — never a wire
// capability. Exported so the surfaces that resolve a mode can do so without
// reaching into a subpath, and so `taskModeForSurface` stays the single place
// the matrix lives.
export {
  MCPJAM_TASKS_POLICY_EXTENSION_ID,
  readTasksPolicy,
  describeInvalidTasksPolicy,
  setTasksPolicy,
  clearTasksPolicy,
  taskModeForSurface,
  surfaceMayDeclareTasks,
} from "./host-config/index.js";
export type {
  TasksPolicy,
  TaskMode,
  TaskSurface,
} from "./host-config/index.js";

// A host's MCP Events support (`com.mcpjam/events`, MCPJam policy, never
// advertised) and the delivery modes a subscription may use.
export {
  MCPJAM_EVENTS_EXTENSION_ID,
  EVENT_DELIVERY_MODES,
  RUNTIME_EVENT_DELIVERY_MODES,
  isEventDeliveryMode,
  readEventsHostSetting,
  resolveHostEventDeliveryModes,
  setEventsHostSetting,
  subscribableModes,
  describeModeRefusal,
  describeNoSubscribableMode,
} from "./host-config/index.js";
export type {
  EventDeliveryMode,
  EventsRuntime,
  EventsSupportHost,
  EventsHostSetting,
  EventModeRefusal,
  SubscribableModes,
} from "./host-config/index.js";

// Multi-round-trip (`input_required`) manual driver — MCP 2026-07-28 spec §12.
// New public exports only (API stability): the serializable stepper, the
// convenience loop, guards, error classes, and the re-exported upstream
// primitives (`isInputRequiredResult` / `withInputRequired`).
export {
  DEFAULT_MAX_MRTR_ROUNDS,
  SUPPORTED_ELICITATION_MODES,
  executeInputRequiredLeg,
  resumeInputRequiredOperation,
  runInputRequiredOperation,
  initInputRequiredState,
  makeRequestWithSchemaLegSender,
  defaultResultSchemaForMethod,
  validateInputRequests,
  validateRoundResponses,
  isMaxRoundsExceeded,
  isUnsupportedResultType,
  MrtrUndeclaredInputError,
  MrtrUnsupportedElicitationModeError,
  MrtrInputValidationError,
  isInputRequiredResult,
  withInputRequired,
  OPENAI_ELICITATION_EXTENSION,
  selectElicitationFormSchema,
} from "./mcp-client-manager/index.js";
export type {
  ElicitationFormSchemaSelection,
  ElicitationFormSchemaSelector,
  MrtrMethod,
  MrtrOperationState,
  MrtrLegResult,
  MrtrLegSender,
  MrtrLegMiddleware,
  MrtrSupportedModes,
  MrtrInputCollector,
  MrtrValidateResponse,
  ElicitationContentValidator,
  RunInputRequiredOptions,
  InputRequiredResult,
  InputRequests,
  InputResponses,
} from "./mcp-client-manager/index.js";

// Era-neutral subscription coordinator (2026-07-28 `subscriptions/listen` +
// legacy list-changed / `resources/subscribe`) — spec §13. Re-exported at the
// package root so local surfaces (the Inspector's subscription bridge) own the
// stream, and consumers outside the SDK (the CLI's listen mode) can drive it,
// without reaching into the client-manager subpath. New exports only.
export {
  SubscriptionCoordinator,
  DEFAULT_SUBSCRIPTION_RECONNECT_POLICY,
  SUBSCRIPTION_ID_META_KEY,
  SubscriptionsAcknowledgedNotificationMethod,
  diffAcknowledgement,
  resolveRequestedFilter,
} from "./mcp-client-manager/index.js";
export type {
  DesiredSubscriptionInterests,
  DeliveredSubscriptionNotification,
  McpSubscriptionHandle,
  RejectedSubscriptionNotification,
  SubscriptionClientPort,
  SubscriptionCloseReason,
  SubscriptionCoordinatorOptions,
  SubscriptionFilterShape,
  SubscriptionInterestRejection,
  SubscriptionNotificationKind,
  SubscriptionReconnectPolicy,
  SubscriptionStreamRecord,
  SubscriptionStreamStatus,
} from "./mcp-client-manager/index.js";

// MCP Tasks manual-drive surface — the `input_required` driver's trust rules
// plus the creation-time status whitelist. The lifecycle engine, the `await`
// driver, and the observation adapters are already exported by the MCP Tasks
// runtime block above; this block carries only what that one does not, so a
// consumer outside the SDK (the CLI's `tasks` verbs) can drive a task to
// terminal without reaching into the client-manager subpath. New exports only.
//
// `InputRequests` / `InputResponses` (the `tasks/update` payload maps) are
// already exported by the MRTR block above and are deliberately not repeated.
// The lifecycle block above (added by the tool-task seam work) already
// re-exports the engine, the observation adapters, the driver and the shared
// task types. Only what it does NOT carry is listed here, so the two blocks
// stay a single source of truth rather than two lists to keep in step.
export {
  LEGACY_TASK_STATUSES,
  canDeclareTasksExtension,
  readDeclaredInputCapabilities,
  TaskInputRejectedError,
  validateEmbeddedClientRequest,
  DEFAULT_TASK_INPUT_LIMITS,
  createStrictElicitationContentValidator,
  retryAfterMsFromError,
} from "./mcp-client-manager/index.js";
export type {
  DriveTaskToTerminalArgs,
  DeclaredInputCapabilities,
  TaskInputDriverOptions,
  TaskInputHandlerContext,
  TaskInputHandlers,
  TaskInputRejection,
  DetailedTaskExt,
  GetTaskExtResult,
  UpdateTaskExtResult,
} from "./mcp-client-manager/index.js";

export {
  NO_TOOL_PATH_KEY,
  PATH_SEPARATOR,
  buildPathKey,
  collapseImmediateRepeats,
  toolNamesFromPathKey,
} from "./contract/tool-path.js";

export { evalTestVariants } from "./eval-variants.js";
export type { EvalVariantEntry } from "./eval-variants.js";
export type { EvalSelectionManifest } from "./eval-selection.js";
export { formatRunSummaryTable } from "./eval-summary.js";
export { buildRunUrl } from "./report-eval-results.js";

// MCPJam-hosted inference for `mcpjam/…` models — the eval that needs no
// provider key. `EvalSuite.run` already revokes at teardown; export the
// release so a suite built by hand (a vitest `afterAll`, say) can too.
export {
  releaseMcpjamModelLeases,
  McpjamLeaseClient,
  McpjamLeaseError,
  McpjamModelLeaseScope,
  classifyMcpjamLeaseError,
} from "./mcpjam-model-lease.js";
export type {
  McpjamModelLease,
  McpjamLeaseClientOptions,
  McpjamAuthContext,
  McpjamGetAuth,
  McpjamLeaseRefusalKind,
} from "./mcpjam-model-lease.js";
export type { EvaluatorOverride } from "./EvalTest.js";
export type {
  EvalExecutionContext,
  ReportedMeasurement,
  ReportedEvidence,
} from "./eval-reported.js";
export {
  buildRunEvaluatorContext,
  runEvaluatorContextFromIterations,
  selectionStability,
  argumentConsistency,
  evaluateCaseRun,
} from "./run-evaluators.js";
export type {
  CaseRunEvaluation,
  RunEvaluator,
  RunEvaluatorContextV1,
  RunIterationEvidence,
  RunEvaluatorObservation,
} from "./run-evaluators.js";

export { detectEvalGitMetadata } from "./eval-git.js";

export {
  runVariants,
  compareVariantPreferences,
} from "./eval-execution-variants.js";
export type {
  EvalExecutionVariantInput,
  EvalExecutionVariantResult,
  EvalExecutionVariantsResult,
  PairwiseJudge,
  PairwisePreferenceResult,
} from "./eval-execution-variants.js";

export {
  captureOpenAIProfile,
  findOpenAIProfileTool,
  isOpenAIProfile,
} from "./openai-profile/capture.js";
export type {
  OpenAIProfile,
  OpenAIProfileCapture,
} from "./openai-profile/capture.js";
export {
  connectionKey,
  parseConnectionKey,
} from "./mcp-client-manager/connection-key.js";
export { mergeConnectionToolsets } from "./mcp-client-manager/multi-connection-tools.js";
export type {
  McpToolConnection,
  ConnectionsByServerId,
  ConnectionRoutingSnapshot,
  ConnectionToolMetadata,
} from "./mcp-client-manager/multi-connection-tools.js";

export { aiRequestHeaders } from "./ai-request-headers.js";
export {
  getDefaultUserAgent,
  mcpjamUserAgent,
  setDefaultUserAgent,
} from "./user-agent.js";

export { EvalRunStartError } from "./eval-run-start.js";
export type { EvalIdentityOptions } from "./eval-run-start.js";
export { projectMcpToolResultForModel } from "./mcp-client-manager/tool-converters.js";
export {
  DEFAULT_MODEL_VISIBLE_MCP_TOOL_RESULTS,
  resolveModelVisibleMcpToolResults,
} from "./host-config/host-policy.js";
export {
  MCP_TASKS_TOOL_CHECK_IDS,
  isTasksToolCheck,
  planTasksConformance,
  validateTaskOverrides,
  combineTaskSteps,
  unfinishedTaskChecks,
  mergeTasksConformanceResults,
  taskGroupFailure,
} from "./tasks-conformance/index.js";
export type {
  MCPTasksToolCheckId,
  MCPTasksToolSetup,
  MCPTasksCheckOverrides,
  TaskPollCursor,
  MCPTasksRunOptions,
  MCPTasksRunGroup,
} from "./tasks-conformance/index.js";

// Server feature model for the server canvas (KES-886). Browser-safe.
export * from "./server-features/index.js";
export * from "./server-card/index.js";

export { interruptedEventsResult } from "./events-conformance/interrupted.js";
export { createEventsDeadline } from "./events-conformance/deadline.js";
export { MAX_REPLAY_LIMIT } from "./events-conformance/types.js";
export {
  eventsCheckInputsSchema,
  eventsModeTargetSchema,
} from "./events-conformance/check-inputs.js";
export { planEventsChecks } from "./events-conformance/catalog.js";
