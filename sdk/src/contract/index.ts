/**
 * `@mcpjam/sdk/contract` — the versioned evaluation contract.
 *
 * This module is browser-safe and intentionally has no node-only deps so it
 * can be imported into client bundles (same convention as `../matchers.ts`).
 * It is data + pure derivation only: no model calls, no network, no `process`.
 * The scorer runtime that actually calls a judge lives in the main entry.
 *
 * One shape for every eval surface — SDK code-first runs, hosted runs, PR
 * checks, schedules — so a verdict means the same thing wherever it was
 * produced:
 *
 *   - {@link ScoreDefinition} / {@link ResolvedScoreDefinition} — what a scorer
 *     is and whether it gates.
 *   - {@link ScoreResult} — one scorer's verdict for one iteration.
 *   - {@link EvaluationConfigSnapshot} — the join table between them, hashed.
 *
 * The hashing is pinned cross-runtime (canonical JSON + SHA-256 over RESOLVED
 * definitions) because four runtimes that share no code must agree on it, and
 * the backend re-derives it to verify score integrity at ingest.
 *
 * Alongside the score contract, this entry point is the canonical home of the
 * shapes every eval surface authors against:
 *
 *   - {@link testStepSchema} — the authored step union (relocated here from the
 *     inspector's `shared/steps.ts`, which now re-exports it, so there is one
 *     definition rather than a copy per repo).
 *   - {@link evalSuiteFileSchema} — the versioned suite FILE, plus its
 *     generated JSON Schema ({@link evalSuiteFileJsonSchema}).
 *   - {@link opaqueIdSchema} / {@link mintCaseId} — declared, opaque identity.
 *   - {@link USER_VALUE_STAGES} and the other chain enums — the shared
 *     vocabulary the reporting and import surfaces mirror.
 *   - {@link deriveStageResults} — the pure, versioned derivation that turns
 *     one iteration's authored case plus captured evidence into those stages'
 *     states, and {@link stageDerivationSchema}, the validator every write
 *     boundary checks a reported derivation against.
 */

export * from "./case-acceptance-policy.js";
export * from "./client-action-receipt.js";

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
} from "./types.js";

export {
  MAX_ERROR_LENGTH,
  MAX_EVIDENCE_ENTRIES,
  MAX_EVIDENCE_ENTRY_LENGTH,
  MAX_RATIONALE_LENGTH,
  MAX_SCORER_ID_LENGTH,
  PREDICATES_VERSION,
} from "./types.js";

export {
  CanonicalJsonError,
  canonicalDigest,
  canonicalJson,
  sha256Hex,
} from "./canonical.js";

export { jsonBytesWithin, MAX_CHECKED_SCHEMA_BYTES } from "./json-bytes.js";

export {
  evaluationConfigSnapshotSchema,
  resolvedScoreDefinitionSchema,
  scoreDefinitionSchema,
  scoreResultArraySchema,
  scoreResultSchema,
  scoreStatusSchema,
  scorerErrorPolicySchema,
  scorerIdSourceSchema,
  scorerRoleSchema,
} from "./schemas.js";

export {
  aggregateEvaluationConfigHash,
  allGatingScorersPassed,
  buildEvaluationConfigSnapshot,
  definitionHash,
  errorScoreResult,
  evaluationConfigHash,
  finalizeScoreResult,
  notApplicableScoreResult,
  resolveScoreDefinition,
  scorePassed,
  skippedScoreResult,
} from "./derive.js";

export {
  EMIT_CANONICAL_ROLE,
  authoredRequiredRole,
  capabilityAcceptsCanonicalRole,
  definitionsForDeployment,
  roleForDeployment,
} from "./policy-spelling.js";

export {
  LEGACY_TEST_SCORER_ID,
  LEGACY_TEST_VERSION,
  TOOL_MATCH_SCORER_ID,
  TOOL_MATCH_VERSION,
  fromCriterionResult,
  fromGoalCompletionCase,
  fromLegacyTestOutcome,
  fromToolMatchResult,
  generatedPredicateScorerId,
  legacyTestScoreDefinition,
  predicateScoreDefinition,
  scoreResultFromPredicateResult,
  toolMatchScoreDefinition,
} from "./adapters.js";

// ── identity ─────────────────────────────────────────────────────────────────
export type { OpaqueId } from "./identity.js";
export {
  CASE_ID_PREFIX,
  MAX_OPAQUE_ID_LENGTH,
  MINTED_ID_ENTROPY_CHARS,
  SUITE_ID_PREFIX,
  isOpaqueId,
  mintCaseId,
  mintSuiteId,
  opaqueIdSchema,
} from "./identity.js";

// ── the user-value chain vocabulary ──────────────────────────────────────────
export type {
  FailureCategory,
  ImportMappingStatus,
  IterationEffort,
  IterationStatus,
  StageState,
  UserValueStage,
} from "./chain.js";
export {
  FAILURE_CATEGORIES,
  IMPORT_MAPPING_STATUSES,
  ITERATION_STATUSES,
  STAGE_STATES,
  USER_VALUE_STAGES,
  failureCategorySchema,
  importMappingStatusSchema,
  iterationEffortSchema,
  iterationStatusSchema,
  stageStateSchema,
  userValueStageSchema,
} from "./chain.js";

// ── deriving a stage's state from a run ──────────────────────────────────────
export type {
  StageAuthoredCase,
  StageDerivation,
  StageDerivationInput,
  StageEvidence,
  StageEvidenceRefs,
  StagePredicateResultLike,
  StagePromptSummaryLike,
  StageReason,
  StageRenderObservationLike,
  StageResultRow,
  StageSetupPhaseSignal,
  StageSetupSignals,
  StageSpanLike,
  StageStepErrorLike,
  StageToolErrorLike,
} from "./stage-derivation.js";
export {
  MAX_EVIDENCE_REASONS,
  MAX_EVIDENCE_REASON_CHARS,
  STAGE_ANALYZER_VERSION,
  STAGE_METADATA_KEYS,
  STAGE_REASONS,
  deriveStageResults,
  isPositiveToolCallPredicateKind,
  isSelectionPredicateKind,
  projectStageDerivation,
  stageDerivationSchema,
  stageDerivationToMetadata,
  stageReasonSchema,
  stageResultRowSchema,
} from "./stage-derivation.js";

// ── grader → stage map (B7) ──────────────────────────────────────────────────
/**
 * Which stage of the chain each grader measures.
 *
 * Exported so a settings surface can group graders by what they MEASURE
 * instead of by how they happen to be implemented, and so it does that from
 * the same table the analyzer routes with rather than a second copy of it.
 */
export {
  GRADER_PRESENTATION_GROUP,
  GRADER_STAGE,
  PREDICATE_KINDS,
  PREDICATE_STAGE,
  RECOMMENDED_DEFAULT_PREDICATES,
  isRecommendedDefaultPredicateKind,
  isSelectionStagePredicateKind,
  type PredicateKind,
} from "./grader-stage.js";

/**
 * The same tables under the canonical vocabulary. Same objects, not copies —
 * `EVALUATOR_STAGE === GRADER_STAGE` is an identity a test pins, because two
 * tables that merely agree today are two tables that can stop agreeing.
 */
export {
  ASSERTION_KINDS,
  ASSERTION_STAGE,
  EVALUATOR_PRESENTATION_GROUP,
  EVALUATOR_STAGE,
  isSelectionStageAssertionKind,
  type AssertionKind,
} from "./evaluator-stage.js";

/**
 * The seed under its canonical name. Declared in `grader-stage.ts` and
 * re-exported here rather than moved — the backend pins the literal through a
 * whole-file capture, and a capture that matches nothing passes forever. See
 * the note on the declaration.
 */
export {
  RECOMMENDED_DEFAULT_PREDICATES as RECOMMENDED_DEFAULT_ASSERTIONS,
  isRecommendedDefaultPredicateKind as isRecommendedDefaultAssertionKind,
} from "./grader-stage.js";

/**
 * The canonical evaluator contract: one word per concept, and one result shape
 * for assertions and judges alike. See
 * `docs/evals-vocabulary-consolidation.md`.
 */
export {
  EVALUATOR_KINDS,
  EVALUATOR_RESULT_SCHEMA_VERSION,
  evaluatorKindOf,
} from "./evaluator-types.js";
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
} from "./evaluator-types.js";
export {
  allGatingEvaluatorsPassed,
  errorEvaluatorResult,
  evaluatorDefinitionHash,
  finalizeEvaluatorResult,
  fromEvaluatorResult,
  notApplicableEvaluatorResult,
  resolveEvaluatorDefinition,
  skippedEvaluatorResult,
  toEvaluatorResult,
  toScoreRawOutcome,
} from "./evaluator-derive.js";
export {
  evaluatorKindSchema,
  evaluatorResultArraySchema,
  evaluatorResultSchema,
  evaluatorStatusSchema,
} from "./evaluator-schemas.js";

// ── server facts (F1) ────────────────────────────────────────────────────────
/**
 * What the SERVER SNAPSHOT a run was taken against looked like, and what the
 * setup phase observed. Facts, not checks: nothing here becomes a stage state.
 */
export {
  MAX_SERVER_FACTS_PRECHECKS,
  MAX_SERVER_FACTS_RELATED,
  MAX_SERVER_FACTS_SERVERS,
  SERVER_FACTS_PAYLOAD_BASES,
  SERVER_FACTS_PRECHECK_CLASSES,
  SERVER_FACTS_REFERENCE_WINDOW_TOKENS,
  SERVER_FACTS_SCHEMA_VERSION,
  SERVER_FACTS_SOURCE_VERSION,
  SERVER_FACTS_TOKEN_METHOD,
  SERVER_FACTS_TOKEN_NOTE,
  SERVER_FACTS_UNAVAILABLE_REASONS,
  estimateTokensFromJson,
  evalRunServerFactsSchema,
  parseEvalRunServerFacts,
  referenceWindowShare,
  serverFactsPrecheckSchema,
  serverFactsRelatedAssessmentSchema,
  serverFactsServerSchema,
  serverFactsSetupPhaseSchema,
  type EvalRunServerFactsV1,
  type ServerFactsPayloadBasis,
  type ServerFactsPrecheck,
  type ServerFactsPrecheckClass,
  type ServerFactsRelatedAssessment,
  type ServerFactsServer,
  type ServerFactsSetupPhase,
  type ServerFactsUnavailableReason,
} from "./server-facts.js";

// ── stage analytics (D5) ─────────────────────────────────────────────────────
/**
 * Contract and runtime wiring for the D5/B5 eval analytics fields.
 *
 * B5c now carries `intent` through authoring, suite-file sync, Platform
 * mappings, and Inspector reporting, and derives `StageMeasurementsV1` while
 * spans are still available. The backend storage/ingest deployment must be
 * present before a released client publishes these fields to production.
 *
 * This sequencing is deliberate: a client must never accept a nonempty intent
 * or measurement payload and silently drop it. The backend contract was frozen
 * in B5a and deployed before enabling these runtime write paths.
 */
export type {
  CaseIntent,
  CaseIntentUpdate,
  IntentUpdateResolution,
} from "./stage-intent.js";
export {
  INTENT_EXCLUDED_FROM_SEMANTIC_EXACTNESS,
  MAX_INTENT_CHARS,
  UNLABELED_INTENT_LABEL,
  caseIntentSchema,
  caseIntentUpdateSchema,
  intentFingerprintValue,
  intentSliceKey,
  normalizeIntent,
  resolveIntentUpdate,
} from "./stage-intent.js";

export type {
  MeasurementSpanLike,
  StageLatencySample,
  StageMeasurementInput,
  StageMeasurementRow,
  StageMeasurementsSchemaVersion,
  StageMeasurementsV1,
  StageReach,
} from "./stage-measurements.js";
export {
  LATENCY_BASIS_EVIDENCE_SPAN_UNION,
  LATENCY_BASIS_SETUP_PHASE_WALL,
  LATENCY_UNIT,
  STAGE_LATENCY_ELIGIBLE_STAGES,
  STAGE_MEASUREMENTS_METADATA_KEY,
  STAGE_MEASUREMENTS_SCHEMA_VERSION,
  STAGE_REACH_STATES,
  attachStageMeasurements,
  deriveStageMeasurements,
  reachForStageState,
  reachIsConsistentWithState,
  stageLatencySampleSchema,
  stageMayCarryLatency,
  stageMeasurementDisagreements,
  stageMeasurementRowSchema,
  stageMeasurementsSchema,
  stageMeasurementsStructuralSchema,
  stageReachSchema,
  unionDurationMs,
} from "./stage-measurements.js";

export type {
  EvalSetupTally,
  EvalStageAnalyticsMaterializationState,
  EvalStageAnalyticsSchemaVersion,
  EvalStageAnalyticsSlice,
  EvalStageAnalyticsSliceRow,
  EvalStageAnalyticsV1,
  EvalStageCoverageDetail,
  EvalStageExclusionClass,
  EvalStageExclusions,
  EvalStageLatencyAggregate,
  EvalStageParityBlocker,
  EvalStageRate,
  EvalStageTally,
  EvalSetupLatencyAggregate,
  SetupPhase,
} from "./stage-analytics.js";
export {
  EVAL_STAGE_ANALYTICS_MATERIALIZATION_STATES,
  EVAL_STAGE_ANALYTICS_SCHEMA_ID,
  EVAL_STAGE_ANALYTICS_SCHEMA_VERSION,
  EVAL_STAGE_EXCLUSION_CLASSES,
  EVAL_STAGE_PARITY_BLOCKERS,
  MAX_ANALYTICS_SLICES,
  MAX_HOST_SLICES,
  MAX_INTENT_SLICES,
  MAX_MODEL_SLICES,
  SETUP_PHASES,
  STAGE_TALLIES_PER_SLICE,
  evalSetupLatencyAggregateSchema,
  evalSetupTallySchema,
  evalStageAnalyticsMaterializationStateSchema,
  evalStageAnalyticsSchema,
  evalStageAnalyticsSliceRowSchema,
  evalStageAnalyticsSliceSchema,
  evalStageAnalyticsStructuralSchema,
  evalStageCoverageDetailSchema,
  evalStageExclusionsSchema,
  evalStageLatencyAggregateSchema,
  evalStageRateSchema,
  evalStageTallySchema,
  isServerAttributedSetupFailure,
  latencyMeanMs,
  measuredPassRate,
  measurementCoverageRate,
  reachRate,
  stageAnalyticsParityBlockers,
  stageRate,
} from "./stage-analytics.js";

export type {
  StageAnalyticsInput,
  StageAnalyticsRunInput,
  StageAnalyticsSetupSignalInput,
  StageAnalyticsTrialInput,
  TrialClassification,
} from "./stage-analytics-aggregate.js";
export {
  aggregateStageAnalytics,
  classifyStageAnalyticsTrial,
} from "./stage-analytics-aggregate.js";

// ── the chat-session evidence adapter (D8) ───────────────────────────────────
//
// NOT a second derivation: it normalizes one chat session's evidence into the
// SAME `deriveStageResults` input every eval iteration goes through. User
// Testing, swarm, and (post-D8p) direct/playground sessions all pass through
// here, so "the connection worked" means one thing on every surface.
export type {
  ChatSessionCriteriaEvidence,
  ChatSessionCriterionOutcome,
  ChatSessionGoalJudgeEvidence,
  ChatSessionLifecycle,
  ChatSessionReadinessEvidence,
  ChatSessionStageInput,
  ChatSessionStageSource,
} from "./chat-session-stage-adapter.js";
export {
  CHAT_SESSION_STAGE_SOURCES,
  buildChatSessionAuthoredCase,
  buildChatSessionStageInput,
} from "./chat-session-stage-adapter.js";

// ── the authored step union ──────────────────────────────────────────────────
export type {
  AgentStep,
  AssertStep,
  ElementLocator,
  EvalRunMode,
  InteractAction,
  InteractStep,
  PromptStep,
  RecordedToolCall,
  StepAssertionPayload,
  TestStep,
  TestStepKind,
  ToolCallStep,
  WidgetAssertion,
} from "./steps.js";
export {
  DEFAULT_AGENT_STEP_MAX_ACTIONS,
  DEFAULT_AGENT_STEP_TIMEOUT_MS,
  EVAL_RUN_MODES,
  MAX_AGENT_STEP_ACTIONS,
  MAX_AGENT_STEP_INSTRUCTION_CHARS,
  MAX_AGENT_STEP_TIMEOUT_MS,
  MAX_PROBE_ARGS_CHARS,
  MAX_PROBE_RENDER_TIMEOUT_MS,
  MAX_RECORDED_TOOL_CALLS,
  MAX_SCRIPTED_STEP_TEXT_CHARS,
  MAX_SCRIPTED_WAIT_MS,
  MAX_TEST_STEPS,
  TEST_STEP_KINDS,
  agentStepSchema,
  assertStepSchema,
  elementLocatorSchema,
  evalRunModeSchema,
  interactActionSchema,
  interactStepSchema,
  isAgentStep,
  isAssertStep,
  isInteractStep,
  isPromptStep,
  isToolCallStep,
  isWidgetAssertion,
  promptStepSchema,
  recordedToolCallSchema,
  stepAssertionPayloadSchema,
  stepsSchema,
  testStepSchema,
  toolCallStepSchema,
  widgetAssertionSchema,
} from "./steps.js";

// ── the suite file ───────────────────────────────────────────────────────────
export type {
  EvalSuiteFile,
  EvalSuiteFileCase,
  EvalSuiteFileCaseImport,
  EvalSuiteFileCaseV2,
  EvalSuiteFileDefaults,
  EvalSuiteFileDefaultsV2,
  EvalSuiteFileHost,
  EvalSuiteFileProvenance,
  EvalSuiteFileServer,
  EvalSuiteFileTarget,
  EvalSuiteFileToolPolicy,
  EvalSuiteFileV1,
  EvalSuiteFileV2,
  EvalSuiteFileValidity,
  EvalSuiteSchemaVersion,
} from "./suite-file.js";
export type {
  ToolPolicyDecision,
  ToolPolicyDecisionReason,
  ToolPolicySnapshot,
  ToolSafetyClassification,
} from "./tool-policy.js";
export {
  TOOL_POLICY_BLOCK_MARKER,
  TOOL_POLICY_DECISION_REASONS,
  UnmatchedToolPolicyNameError,
  buildToolPolicySnapshot,
  classifyToolSafety,
  decideToolPolicy,
  decideToolPolicyFromSnapshot,
  isToolPolicyBlockResult,
  isToolPolicyDecisionReason,
  validateToolPolicyNames,
} from "./tool-policy.js";
export {
  EVAL_SUITE_SCHEMA_ID,
  EVAL_SUITE_SCHEMA_ID_V2,
  EVAL_SUITE_SCHEMA_VERSION,
  EVAL_SUITE_SCHEMA_VERSION_2,
  EVAL_SUITE_SCHEMA_VERSIONS,
  MAX_BATCH_CREATE_CASES,
  MAX_CASE_ASSERTIONS,
  MAX_IMPORT_NOTE_CHARS,
  MAX_IMPORT_SOURCE_CASE_KEY_CHARS,
  MAX_ITERATIONS,
  MAX_REPETITIONS,
  MAX_SUITE_FILE_CASES,
  MAX_SUITE_FILE_TITLE_CHARS,
  RESERVED_CAPTURE_LEVELS,
  RESERVED_MODES,
  RESERVED_REPORTING_MODES,
  evalSuiteFileCaseImportSchema,
  evalSuiteFileCaseSchema,
  evalSuiteFileCaseV2Schema,
  evalSuiteFileDefaultsSchema,
  evalSuiteFileDefaultsV2Schema,
  evalSuiteFileHostSchema,
  evalSuiteFileProvenanceSchema,
  evalSuiteFileSchema,
  evalSuiteFileServerSchema,
  evalSuiteFileStructuralSchema,
  evalSuiteFileTargetSchema,
  evalSuiteFileToolPolicySchema,
  evalSuiteFileV2StructuralSchema,
  evalSuiteFileValiditySchema,
} from "./suite-file.js";

/**
 * The generated JSON Schema (draft 2020-12) for each suite-file dialect.
 *
 * Re-exported from the generated `.ts` twins rather than the `.json`
 * artifacts: the contract subpath is consumed by three toolchains and only
 * Node-only code in this repo uses JSON import attributes. Each `.json` file
 * is the artifact published at its dialect's `$id`; the pairs are
 * byte-identical documents and a test proves it.
 */
export { evalSuiteFileJsonSchema } from "./eval-suite.schema.generated.js";
export { evalSuiteFileV2JsonSchema } from "./eval-suite.v2.schema.generated.js";

// ── the run verdict policy (v2) ──────────────────────────────────────────────
export type {
  EvalCaseVerdictAggregation,
  EvalExecutionVariant,
  EvalRateMeasurement,
  EvalRateMeasurementState,
  EvalRunVerdict,
  EvalTaskDecisionReason,
  EvalTrialExclusionReason,
  EvalTrialExclusions,
  EvalValidityCoverage,
  EvalValidityDecisionReason,
  EvalVerdictDecision,
  EvalVerdictDecisionReason,
  EvalVerdictPolicyVersion,
  EvalVerdictValidity,
  ResolvedEvalValidityPolicy,
} from "./verdict-policy.js";
export {
  EVAL_CASE_AGGREGATION_KEY_SEPARATOR,
  EVAL_RATE_MEASUREMENT_STATES,
  EVAL_RUN_VERDICTS,
  EVAL_TASK_DECISION_REASONS,
  EVAL_TRIAL_EXCLUSION_REASONS,
  EVAL_VALIDITY_DECISION_REASONS,
  EVAL_VERDICT_DECISION_REASONS,
  EVAL_VERDICT_POLICY_SCHEMA_ID,
  EVAL_VERDICT_POLICY_VERSION,
  evalCaseAggregationKey,
  evalCaseVerdictAggregationSchema,
  evalCaseVerdictAggregationStructuralSchema,
  evalExecutionVariantSchema,
  evalFractionSchema,
  evalRateMeasurementSchema,
  evalRateMeasurementStateSchema,
  evalRateMeasurementStructuralSchema,
  evalRunVerdictSchema,
  evalTrialExclusionReasonSchema,
  evalTrialExclusionsSchema,
  evalValidityCoverageSchema,
  evalVerdictDecisionReasonSchema,
  evalVerdictDecisionSchema,
  evalVerdictDecisionStructuralSchema,
  evalVerdictPolicyVersionSchema,
  casePassesNeeded,
  isEvalRunVerdict,
  isEvalTrialExclusionReason,
  isEvalValidityDecisionReason,
  isEvalVerdictDecisionReason,
  isEvalVerdictPolicyV2,
  resolvedEvalValidityPolicySchema,
} from "./verdict-policy.js";

// ── the run verdict AGGREGATOR (v2) ─────────────────────────────────────────
/**
 * The producer side of the contract above: trial observations in, one
 * `EvalVerdictDecision` out — a mirror of the backend aggregator hosted and
 * SDK-ingest finalization call, held to the same generated run corpus. Plus
 * the finalization adapter that reads one iteration's evidence as a trial.
 */
export type {
  EvalCaseVerdictInput,
  EvalTrialObservation,
  EvalV2IterationEvidence,
} from "./verdict-aggregate.js";
export {
  EvalVerdictAggregationError,
  aggregateEvalCaseVerdict,
  aggregateEvalRunVerdict,
  evalV2IterationHasEvaluatorError,
  evalV2TrialObservation,
} from "./verdict-aggregate.js";

/**
 * The generated JSON Schema (draft 2020-12) for a v2 verdict decision.
 *
 * STRUCTURAL only, for the reason its own docblock gives: the arithmetic and
 * phase-ordering rules are zod refinements. Same `.ts`-twin rule as the suite
 * file above.
 */
export { evalVerdictPolicyJsonSchema } from "./eval-verdict-policy.schema.generated.js";

// ── the one grading policy (canonical read model + boundary adapters) ────────
/**
 * ONE policy, read out of every contract that has expressed one.
 *
 * `verdict-policy.ts` above pins what a DECISION looks like; this pins the
 * RULES a producer is handed to reach one, so a suite file, a per-case hosted
 * suite and a suite-wide hosted suite can be described in a single vocabulary
 * without any of them being restated under another's semantics. The criterion
 * SCOPE travels with the threshold precisely because `minimumAccuracy` and
 * `passThreshold` are not one number in two units.
 *
 * `planEvalGradingPolicyEdit` is the only sanctioned way an edit against that
 * model reaches the wire: it writes the field the current scope already uses,
 * writes nothing at all for an edit that changes nothing, and refuses whole
 * rather than dropping a field it cannot represent.
 */
export type {
  EvalEmptyPopulationRate,
  EvalGradingCaseOverride,
  EvalGradingPolicyEdit,
  EvalGradingPolicyOrigin,
  EvalGradingPolicyRefusal,
  EvalGradingPolicySettingsPatch,
  EvalGradingPolicyWritePlan,
  EvalGradingValidity,
  EvalIterationRule,
  EvalPassCriterion,
  EvalPassCriterionScope,
  EvalRunReportingProducer,
  EvalSuiteWidePopulation,
  HostedSuiteGradingStorage,
  ResolvedEvalGradingPolicy,
  SuiteFileGradingInput,
} from "./grading-policy.js";
export {
  EVAL_GRADING_POLICY_ORIGINS,
  EVAL_GRADING_POLICY_REFUSALS,
  EVAL_RUN_REPORTING_PRODUCERS,
  EVAL_SUITE_WIDE_POPULATIONS,
  DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT,
  LEGACY_SUITE_WIDE_THRESHOLD_PERCENT,
  MAX_MINIMUM_ITERATIONS,
  SUITE_FILE_DEFAULT_COVERAGE,
  SUITE_FILE_VALIDITY_DEFAULTS,
  evalEmptyPopulationRateSchema,
  evalGradingCaseOverrideSchema,
  evalGradingPolicySchema,
  evalGradingPolicyStructuralSchema,
  evalGradingValiditySchema,
  evalIterationRuleSchema,
  evalPassCriterionFraction,
  evalPassCriterionSchema,
  hostedGradingStorageFromDto,
  planEvalGradingPolicyEdit,
  resolveEvalGradingIterations,
  resolveEvalGradingValidityPolicy,
  resolveGradingPolicyFromHostedSuite,
  resolveGradingPolicyFromRunReporting,
  resolveGradingPolicyFromSuiteFile,
} from "./grading-policy.js";

// ── user-facing words for the closed vocabularies ────────────────────────────
export {
  SWARM_FINDING_DISPOSITION_LABELS,
  SWARM_FINDING_COVERAGE_NOTE_LABELS,
  SWARM_FINDING_SUMMARY_KIND_LABELS,
  SWARM_FINDING_BASIS_LABELS,
  SWARM_FINDING_SIGNAL_LABELS,
  DECISION_LABEL_VOCABULARIES,
  DECISION_SUMMARY_FALLBACK_NEXT_ACTION,
  DECISION_SUMMARY_LEFT_RECORDING_NEXT_ACTION,
  DECISION_SUMMARY_PLATFORM_AUTH_NEXT_ACTION,
  DECISION_SUMMARY_SEND_AMBIGUOUS_NEXT_ACTION,
  DECISION_SUMMARY_STALE_ANALYZER_DISAGREEMENT_NEXT_ACTION,
  DECISION_SUMMARY_VERDICT_CHAIN_DISAGREEMENT_NEXT_ACTION,
  EVAL_VERDICT_DECISION_REASON_LABELS,
  EXCLUDED_TRIAL_DETAIL_LABELS,
  FAILURE_CATEGORY_LABELS,
  FRICTION_NOT_MEASURED_REASON_LABELS,
  FRICTION_SIGNAL_LABELS,
  SUSPECTED_CONDITION_CONFIDENCE_LABELS,
  SUSPECTED_CONDITION_LABELS,
  NEXT_ACTION_BY_FAILURE_CATEGORY,
  NEXT_ACTION_BY_INFRA_CLASS,
  STAGE_REASONS_WITHOUT_REMEDY,
  STAGE_REASON_LABELS,
  STAGE_REASON_REMEDIES,
  STAGE_STATE_LABELS,
  USER_VALUE_STAGE_LABELS,
  USER_VALUE_STAGE_OUTCOMES,
  USER_VALUE_STAGE_QUESTIONS,
  describeExcludedTrialDetail,
} from "./decision-labels.js";
export type { EvalStageCoverageDetailKey } from "./decision-labels.js";

// ── the next step on a credit refusal ───────────────────────────────────────
export {
  CREDIT_RECOVERY_ACTIONS,
  CREDIT_RECOVERY_ACTORS,
  creditRecoveryOfIterations,
  creditRecoveryOfRefusal,
  creditRecoverySchema,
  formatCreditRecovery,
  parseCreditRecovery,
} from "./credit-recovery.js";
export type {
  CreditRecovery,
  CreditRecoveryAction,
  CreditRecoveryActor,
} from "./credit-recovery.js";

// ── the words for ONE grading policy ─────────────────────────────────────────
/**
 * The authoring and rendering vocabulary for `./grading-policy.ts`, exported
 * next to `decision-labels` rather than merged into it: that module renders
 * what a run DECIDED, this renders what a suite is CONFIGURED with, and the
 * second audience is about to edit what it reads. No label here names a policy
 * version or offers a scope conversion.
 */
export {
  EVAL_EMPTY_POPULATION_RATE_LABELS,
  EVAL_GRADING_POLICY_ORIGIN_LABELS,
  EVAL_GRADING_POLICY_READ_REFUSAL_LABELS,
  EVAL_GRADING_POLICY_REFUSAL_LABELS,
  EVAL_GRADING_VALIDITY_FIELD_HINTS,
  EVAL_GRADING_VALIDITY_FIELD_LABELS,
  EVAL_GRADING_VALIDITY_HINTS,
  EVAL_GRADING_VALIDITY_LABELS,
  EVAL_ITERATION_RULE_HINTS,
  EVAL_ITERATION_RULE_LABELS,
  EVAL_PASS_CRITERION_SCOPE_HINTS,
  EVAL_PASS_CRITERION_SCOPE_LABELS,
  EVAL_PASS_CRITERION_SCOPE_UNITS,
  EVAL_RUN_REPORTING_PRODUCER_LABELS,
  EVAL_SUITE_WIDE_POPULATION_HINTS,
  EVAL_SUITE_WIDE_POPULATION_LABELS,
  SUITE_GRADING_LABEL_VOCABULARIES,
  describeEvalIterationRule,
  describeEvalPassCriterion,
} from "./suite-grading-labels.js";

// ── the canonical run decision summary ───────────────────────────────────────
export type {
  EvalRunDecisionAssemblyInput,
  EvalRunDecisionChain,
  EvalRunDecisionCounts,
  EvalRunDecisionDiagnostic,
  EvalRunDecisionDiagnostics,
  EvalRunDecisionEvidence,
  EvalRunDecisionIterationInput,
  EvalRunDecisionRunInput,
  EvalRunDecisionSummary,
  EvalRunDecisionSummarySchemaVersion,
  EvalRunDecisionUndecided,
  EvalRunDecisionUndecidedReason,
  EvalRunDecisionVerdict,
  EvalRunDecisionVerdictSource,
  EvalRunMeasurementUnit,
} from "./decision-summary.js";
export {
  EVAL_RUN_DECISION_SUMMARY_SCHEMA_ID,
  EVAL_RUN_DECISION_SUMMARY_SCHEMA_VERSION,
  EVAL_RUN_DECISION_UNDECIDED_REASONS,
  EVAL_RUN_DECISION_VERDICTS,
  EVAL_RUN_DECISION_VERDICT_SOURCES,
  EVAL_RUN_DECISION_UNDECIDED_REASON_LABELS,
  EVAL_RUN_DECISION_VERDICT_LABELS,
  EVAL_RUN_DECISION_VERDICT_SOURCE_LABELS,
  EVAL_RUN_MEASUREMENT_UNITS,
  EVAL_RUN_MEASUREMENT_UNIT_LABELS,
  assembleEvalRunDecisionChain,
  assembleEvalRunDecisionSummary,
  decisionDiagnosticFailureCategory,
  decisionDiagnosticFirstFailedStage,
  evalIterationTracePath,
  evalRunDecisionChainSchema,
  evalRunDecisionCountsSchema,
  evalRunDecisionDiagnosticSchema,
  evalRunDecisionDiagnosticsSchema,
  evalRunDecisionEvidenceSchema,
  evalRunDecisionSummarySchema,
  evalRunDecisionSummaryStructuralSchema,
  evalRunDecisionUndecidedReasonSchema,
  evalRunDecisionUndecidedSchema,
  evalRunDecisionVerdictSchema,
  evalRunDecisionVerdictSourceSchema,
  evalRunMeasurementUnitSchema,
  measurementUnitLabel,
} from "./decision-summary.js";

// ── route facts (report-only; never a verdict input) ─────────────────────────
export type {
  CaseRouteRollup,
  DerivedTrialRoute,
  EvalCaseRoutes,
  EvalExpectedMismatchRow,
  EvalOtherRoutes,
  EvalRouteCaseTruncation,
  EvalRouteCatalogState,
  EvalRouteFrictionSignals,
  EvalRouteLoopedOn,
  EvalRouteMismatchFacts,
  EvalRouteMismatchState,
  EvalRouteRow,
  EvalRouteTag,
  EvalRunRouteFacts,
  EvalRunRouteFactsCase,
  EvalRunRouteFactsSchemaVersion,
  EvalSubstitutionRow,
  EvalToolCatalogMembership,
  EvalUnexpectedMismatchRow,
  RouteFactsCatalog,
  RouteFactsInput,
  RouteFactsRunInput,
  RouteFactsTrialInput,
  RouteFactsVersion,
} from "./route-facts.js";
export {
  EVAL_ROUTE_CATALOG_STATES,
  EVAL_ROUTE_MISMATCH_STATES,
  EVAL_ROUTE_TAGS,
  EVAL_RUN_ROUTE_FACTS_SCHEMA_ID,
  EVAL_RUN_ROUTE_FACTS_SCHEMA_VERSION,
  EVAL_TOOL_CATALOG_MEMBERSHIPS,
  MAX_MISMATCH_TOOLS,
  MAX_ROUTES_PER_CASE,
  MAX_ROUTE_TOOL_CALLS,
  ROUTE_FACTS_VERSION,
  ROUTE_LOOPING_THRESHOLD,
  buildEvalRunRouteFacts,
  classifyRouteTrial,
  deriveTrialRoute,
  evalRouteCatalogStateSchema,
  evalRouteMismatchFactsSchema,
  evalRouteMismatchStateSchema,
  evalRouteTagSchema,
  evalRunRouteFactsSchema,
  evalRunRouteFactsStructuralSchema,
  evalToolCatalogMembershipSchema,
  evalTrialRate,
  isEvalRouteCatalogState,
  isEvalRouteTag,
  isEvalToolCatalogMembership,
  mismatchFacts,
  readToolName,
  rollupCaseRoutes,
} from "./route-facts.js";

// ── friction signals (observable patterns; never a verdict) ──────────────────
export type {
  ChangedRetrySignal,
  EvalTrialFrictionSignals,
  FrictionCallRecord,
  FrictionCallResult,
  FrictionIdentifierSignals,
  FrictionNotMeasuredReason,
  FrictionOrdering,
  FrictionResultEntry,
  FrictionSignal,
  FrictionSignalKind,
  FrictionSignalsVersion,
  IdenticalRetrySignal,
  IdentifierSurfacedUnusedSignal,
  PaginationArgKey,
  PaginationContinuationSignal,
  SearchRepeatedAfterIdentifierSignal,
  SuspectedCondition,
  SuspectedConditionConfidence,
  SuspectedConditionEvidence,
  SuspectedConditionSkipReason,
  SuspectedConditionVerdict,
} from "./friction-signals.js";
export {
  FRICTION_NOT_MEASURED_REASONS,
  FRICTION_ORDERINGS,
  FRICTION_SIGNAL_KINDS,
  FRICTION_SIGNALS_VERSION,
  IDENTIFIER_WALK_ARRAY_ITEMS,
  IDENTIFIER_WALK_DEPTH,
  MAX_FRICTION_CALLS,
  MAX_FRICTION_SIGNALS,
  MAX_IDENTIFIER_CANDIDATES,
  MAX_IDENTIFIER_KEY_PATHS,
  MAX_PAGINATION_KEYS,
  MAX_REPEAT_CALL_INDEXES,
  MIN_IDENTIFIER_LENGTH,
  PAGINATION_ARG_KEYS,
  availableBefore,
  buildFrictionCallRecords,
  buildResultsByToolCallIdFromMessages,
  deriveTrialFrictionSignals,
  deriveTrialFrictionSignalsFromCalls,
  evalTrialFrictionSignalsSchema,
  evalTrialFrictionSignalsStructuralSchema,
  extractResultIdentifiers,
  frictionIdentifierSignalsSchema,
  frictionNotMeasuredReasonSchema,
  frictionResultIsError,
  frictionSignalKindSchema,
  frictionSignalObservationIndex,
  frictionSignalSchema,
  isFrictionNotMeasuredReason,
  isFrictionSignalKind,
  MAX_SUSPECTED_CONDITION_FIELD_PATH_CHARS,
  MAX_SUSPECTED_CONDITION_REMEDIATION_CHARS,
  SUSPECTED_CONDITIONS,
  SUSPECTED_CONDITION_CONFIDENCES,
  SUSPECTED_CONDITION_SKIP_REASONS,
  isSuspectedCondition,
  normalizeFrictionResult,
  projectFrictionSignals,
  projectSuspectedConditionVerdict,
  suspectedConditionConfidenceSchema,
  suspectedConditionSchema,
  suspectedConditionVerdictSchema,
} from "./friction-signals.js";

// ── description-experiment report (report-only; never a verdict input) ───────
export type {
  DescriptionExperimentArm,
  DescriptionExperimentArmFrozen,
  DescriptionExperimentArmInput,
  DescriptionExperimentFrozenField,
  DescriptionExperimentArmSample,
  DescriptionExperimentAssignment,
  DescriptionExperimentAssignmentMethod,
  DescriptionExperimentCaseFlip,
  DescriptionExperimentEnvironmentReset,
  DescriptionExperimentEvidenceLabel,
  DescriptionExperimentExclusionReason,
  DescriptionExperimentExclusions,
  DescriptionExperimentFrozen,
  DescriptionExperimentInterval,
  DescriptionExperimentOutcomeSource,
  DescriptionExperimentPerCase,
  DescriptionExperimentPooled,
  DescriptionExperimentRegression,
  DescriptionExperimentRegressionStatus,
  DescriptionExperimentReport,
  DescriptionExperimentReportInput,
  DescriptionExperimentSchemaVersion,
  DescriptionExperimentSecondary,
  DescriptionExperimentTrialInput,
  DescriptionExperimentVerdict,
  DescriptionWordDiff,
  DescriptionWordDiffToken,
} from "./description-experiment.js";
export {
  DESCRIPTION_EXPERIMENT_ARMS,
  DESCRIPTION_EXPERIMENT_ASSIGNMENT_METHODS,
  DESCRIPTION_EXPERIMENT_ENVIRONMENT_RESETS,
  DESCRIPTION_EXPERIMENT_EVIDENCE_LABELS,
  DESCRIPTION_EXPERIMENT_EXCLUSION_REASONS,
  DESCRIPTION_EXPERIMENT_OUTCOME_SOURCES,
  DESCRIPTION_EXPERIMENT_REGRESSION_STATUSES,
  DESCRIPTION_EXPERIMENT_SCHEMA_ID,
  DESCRIPTION_EXPERIMENT_SCHEMA_VERSION,
  DESCRIPTION_EXPERIMENT_VERDICTS,
  buildDescriptionExperimentReport,
  classifyDescriptionExperimentTrial,
  descriptionExperimentArmSampleSchema,
  descriptionExperimentArmSchema,
  descriptionExperimentAssignmentSchema,
  descriptionExperimentEvidenceLabelSchema,
  descriptionExperimentExclusionReasonSchema,
  DESCRIPTION_EXPERIMENT_FROZEN_FIELDS,
  descriptionExperimentFrozenFieldSchema,
  descriptionExperimentFrozenSchema,
  descriptionExperimentIntervalSchema,
  descriptionExperimentReportSchema,
  descriptionExperimentReportStructuralSchema,
  descriptionExperimentVerdictSchema,
  diffDescriptionWords,
  isDescriptionExperimentArm,
  isDescriptionExperimentEvidenceLabel,
  isDescriptionExperimentExclusionReason,
} from "./description-experiment.js";
export {
  NO_TOOL_PATH_KEY,
  PATH_SEPARATOR,
  buildPathKey,
  collapseImmediateRepeats,
  toolNamesFromPathKey,
} from "./tool-path.js";

// ── suite quality-gate contract (B0) ─────────────────────────────────────────
export type {
  SuiteGateBaselineEvidenceV1,
  SuiteGateBaselineKind,
  SuiteGateBaselineSelectorV1,
  SuiteGateBaseReportInput,
  SuiteGateComposedOutcome,
  SuiteGateComposedReportV1,
  SuiteGateConditionName,
  SuiteGateConditionStatus,
  SuiteGateConditionVerdictV1,
  SuiteGateDeterministicRegressionV1,
  SuiteGateEvaluationConfigV1,
  SuiteGateEvaluatorVersion,
  SuiteGateEvidenceV1,
  SuiteGateNonGateableReason,
  SuiteGateOutcomeV1,
  SuiteGatePolicyParseResult,
  SuiteGatePolicyV1,
  SuiteGatePopulationWeightV1,
  SuiteGateReportV1,
  SuiteGateRunEvidenceV1,
  SuiteGateSchemaVersion,
  SuiteGateScoreRowV1,
  SuiteGateScorerSummaryV1,
  SuiteGateWaiverInput,
} from "./suite-gate.js";
export {
  SUITE_GATE_BASELINE_KINDS,
  SUITE_GATE_COMPARATIVE_CONDITIONS,
  SUITE_GATE_COMPOSED_OUTCOMES,
  SUITE_GATE_CONDITION_NAMES,
  SUITE_GATE_CONDITION_REQUIRED_FIELDS,
  SUITE_GATE_CONDITION_STATUSES,
  SUITE_GATE_EVALUATOR_VERSION,
  SUITE_GATE_NON_GATEABLE_REASONS,
  SUITE_GATE_OUTCOMES,
  SUITE_GATE_SCHEMA_ID,
  SUITE_GATE_SCHEMA_VERSION,
  composeSuiteGateWithBaseReport,
  evaluateSuiteGateEvidence,
  hasComparativeSuiteGateConditions,
  isSuiteGateConditionName,
  isSuiteGateNonGateableReason,
  normalizeSuiteGatePolicy,
  parseSuiteGatePolicyForAuthoring,
  parseSuiteGatePolicyForRead,
  suiteGateActiveConditions,
  suiteGateBaselineEvidenceSchema,
  suiteGateBaselineSelectorSchema,
  suiteGateConditionVerdictSchema,
  suiteGateDeterministicRegressionSchema,
  suiteGateEvaluatorVersionSchema,
  suiteGateEvaluationConfigSchema,
  suiteGateEvidenceSchema,
  suiteGateNonGateableReasonSchema,
  suiteGatePolicyHash,
  suiteGatePolicySchema,
  suiteGatePopulationWeightSchema,
  suiteGateReportSchema,
  suiteGateRunEvidenceSchema,
  suiteGateSchemaVersionSchema,
  suiteGateScoreRowSchema,
  suiteGateScorerSummarySchema,
} from "./suite-gate.js";

// ── per-run scorer rollup (R2-B0 / D4 + D10) ─────────────────────────────────
/**
 * Contract and pure comparability helpers for a per-run scorer rollup.
 *
 * R2-B0 is contract-only: no Convex table, no UI, no CLI. R2-B1 mirrors
 * these shapes; R2-B2 consumes the deployed document. Every digest is the
 * full normalized snapshot — never an undocumented approximation.
 */
export type {
  EvalScorerRollupV1,
  ScorerRollupConfiguredTrialV1,
  ScorerRollupEffectiveModelIdentityV1,
  ScorerRollupEntryV1,
  ScorerRollupExecutionIdentityV1,
  ScorerRollupFrozenExecutionDimension,
  ScorerRollupHostHarnessIdentityV1,
  ScorerRollupMaterializationState,
  ScorerRollupObservedWeightV1,
  ScorerRollupParityBlocker,
  ScorerRollupParityKey,
  ScorerRollupSchemaVersion,
  ScorerRollupScoreIntegrity,
  ScorerRollupServerEnvironmentIdentityV1,
  ScorerRollupSourceVersion,
  ScorerRollupTruncationV1,
} from "./scorer-rollup.js";
export {
  MAX_SCORER_ROLLUP_ENTRIES,
  SCORER_ROLLUP_FROZEN_EXECUTION_DIMENSIONS,
  SCORER_ROLLUP_PARITY_BLOCKERS,
  SCORER_ROLLUP_SCHEMA_ID,
  SCORER_ROLLUP_SCHEMA_VERSION,
  SCORER_ROLLUP_SOURCE_VERSION,
  countableOf,
  evalScorerRollupSchema,
  evalScorerRollupStructuralSchema,
  isScorerRollupParityBlocker,
  meanValueOf,
  normalizeScorerRollupConfiguredTrials,
  normalizeScorerRollupExecutionIdentity,
  normalizeScorerRollupObservedPopulation,
  passRateOf,
  scorerRollupConfiguredTrialFingerprint,
  scorerRollupConfiguredTrialIdentity,
  scorerRollupConfiguredTrialSchema,
  scorerRollupEffectiveModelIdentitySchema,
  scorerRollupEntryKey,
  scorerRollupEntryStructuralSchema,
  scorerRollupExecutionFingerprint,
  scorerRollupExecutionIdentity,
  scorerRollupExecutionIdentitySchema,
  scorerRollupFrozenExecutionBlockers,
  scorerRollupHostHarnessIdentitySchema,
  scorerRollupObservedPopulationFingerprint,
  scorerRollupObservedPopulationIdentity,
  scorerRollupObservedWeightSchema,
  scorerRollupParityBlockers,
  scorerRollupSchemaVersionSchema,
  scorerRollupServerEnvironmentIdentitySchema,
  scorerRollupSourceVersionSchema,
  scorerRollupTruncationSchema,
  scorerRollupsComparable,
  stampScorerRollupIdentities,
} from "./scorer-rollup.js";

export {
  caseCreateSourceSchema,
  caseSourceSchema,
  sessionCaseSourceSchema,
  type CaseCreateSource,
  type CaseSource,
  type SessionCaseSource,
} from "./case-source.js";
export {
  buildStageAuthoredCase,
  type StageCaseSource,
  type StageTurnSource,
} from "./stage-authored-case.js";

export {
  EXECUTION_BUDGET_CEILINGS,
  EXECUTION_BUDGET_DEFAULTS,
  EXECUTION_BUDGET_EXCEEDS_CEILING,
  RESOLVED_EXECUTION_BUDGET_FIELDS,
  UNIT_TIMEOUT_FIELD,
  evalExecutionBudgetsSchema,
  executionBudgetCoreShape,
  lowerExecutionBudgetCeilings,
  platformExecutionBudgetCeilings,
  platformExecutionBudgetDefaults,
  resolveExecutionBudgets,
  resolveExecutionBudgetsForSurface,
  resolvedExecutionBudgetsSchema,
  swarmExecutionBudgetsSchema,
} from "./execution-budgets.js";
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
} from "./execution-budgets.js";

export {
  evalBacktestDraftSchema,
  evalBacktestRequestSchema,
  evalBacktestContinuationSchema,
  type EvalBacktestDraft,
  type EvalBacktestContinuation,
  type EvalBacktestDifference,
  type EvalBacktestReport,
} from "./eval-backtest.js";
export {
  judgeBacktestRequestSchema,
  type JudgeBacktestRequest,
  type JudgeBacktestReport,
} from "./judge-backtest.js";
export * from "./standard-check-ids.js";
export * from "./standard-checks.js";
export * from "./goal-completion.js";
export * from "./judge-settings.js";
export * from "./code-evaluators.js";
export * from "./swarm-session-verdict.js";
export * from "./goal-judge-result.js";
export {
  ITERATION_ERROR_SCORER_ID,
  TOOL_EXECUTION_SCORER_ID,
  WIDGET_CHECK_SCORER_ID,
  iterationErrorScoreDefinition,
  iterationErrorScoreResult,
  toolExecutionScoreDefinition,
  toolExecutionScoreResult,
  widgetCheckScoreDefinition,
  widgetCheckScoreResult,
} from "./platform-gates.js";
export * from "./swarm-report.js";
export * from "./evaluation-report-vocabulary.js";
export * from "./evaluation-report.js";
export {
  evaluationReportFeatureTested,
  evaluationReportPublishBlockers,
  evaluationReportRevisionChanged,
  type EvaluationReportPublishBlocker,
} from "./evaluation-report-rules.js";
export * from "./eval-authoring.js";
export * from "./eval-authoring-review.js";
export * from "./swarm-finding.js";
export * from "./eval-lifecycle.js";

export * from "./recorded-app-case.js";
export * from "./session-case.js";
export type {
  FrozenGoalBlock,
  FrozenGoalCriterion,
  ProposedRunCase,
  ProposedRunCaseBody,
  ProposedRunSkip,
  RunCaseNote,
  RunCaseNoteCode,
} from "./run-cases.js";
export * from "./recorded-app-trace.js";
export * from "./input-answers.js";
export * from "./tool-approvals.js";
