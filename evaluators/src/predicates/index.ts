/**
 * `@mcpjam/sdk/predicates` — state-based predicate library for deterministic
 * eval gating. Browser-safe (reuses the `../matchers` argument engine), shared
 * by the inspector GUI runner and the `mcpjam cloud eval` CLI.
 */

export {
  evaluatePredicate,
  evaluatePredicates,
  allPredicatesPassed,
  evaluateTurnChecks,
  finalMessageEndsWithQuestion,
  sanitizePredicate,
  type TurnChecksInput,
} from "./evaluate.js";
export { argMatch } from "./argMatcher.js";
export {
  buildIterationTranscript,
  buildTurnTranscript,
  extractFinalAssistantMessage,
  MAX_TOOL_RESULT_TEXT_CHARS,
  MAX_TOOL_RESULT_ROWS,
  MAX_TOOL_CALL_TIMING_ROWS,
  type BuildTranscriptInput,
  type TurnTranscriptInput,
} from "./transcript.js";
export {
  validateAgainstSchema,
  type SchemaValidation,
  type SchemaViolation,
  type SchemaViolationClass,
} from "./schema-validation.js";
export { extractToolErrors } from "../eval-tool-execution.js";
export type {
  Predicate,
  PredicateType,
  PredicateResult,
  PredicateScope,
  ArgMatcher,
  ArgMatchMode,
  IterationTranscript,
  TranscriptToolCall,
  TranscriptToolResult,
  TranscriptToolResultSize,
  ToolResultSizeBasis,
  TranscriptToolCallTiming,
  TranscriptToolInventoryEntry,
  TranscriptToolAnnotations,
  TranscriptClientDecision,
  TranscriptViewContext,
  TranscriptCapture,
  TranscriptCaptureState,
  TranscriptUsage,
  ToolErrorRecord,
  ToolErrorKind,
  RenderObservationStatus,
  RenderObservationSummary,
  CasePredicates,
  PredicatePlaceholder,
  CheckPolicy,
  CheckEvaluatorOrigin,
} from "./types.js";
export {
  predicateSchema,
  predicateUnion,
  predicateArraySchema,
  argMatcherSchema,
  casePredicatesSchema,
  predicateScopeSchema,
  MAX_NEEDLE_CHARS,
  MAX_SCHEMA_BYTES,
  PREDICATE_PLACEHOLDER_STRINGS,
  TURN_SCOPABLE_PREDICATE_KINDS,
  isTurnScopablePredicateKind,
  OBSERVATION_PREDICATE_KINDS,
  isObservationPredicateKind,
  CLIENT_DECISION_PREDICATE_KINDS,
  FINAL_MESSAGE_PREDICATE_KINDS,
} from "./types.js";
export {
  MAX_MATCH_PATTERNS,
  MAX_MATCH_PATTERN_CHARS,
  MIN_MATCH_PATH_CHARS,
  MAX_MATCH_PATH_CHARS,
  MAX_MATCH_SUBJECT_CHARS,
  MATCH_PATH_PATTERN,
  MATCH_PATTERN_FLAGS,
  matchPatternError,
  matchBoundsError,
  matchPathError,
  parseMatchPath,
  matchPathFromKey,
  describeMatchExpectation,
  type MatchPatternFlags,
  type MatchUnit,
} from "./pattern-match.js";
export {
  CHECK_POLICY_KEYS,
  stripCheckPolicy,
  checkRole,
  checkSeverity,
  isRequiredRole,
  canonicalizeCheckRole,
  canonicalizeCheckRoles,
  type AuthoredCheckRole,
  type CheckRole,
  type CheckSeverity,
} from "./policy.js";
export { DECLARED_OUTPUT_SCHEMA } from "./declared-schema.js";

export type {
  AuthoredResultSchema,
  TranscriptToolDeclaration,
} from "./types.js";
export type { ServerAskedAnswer } from "./client-decisions.js";
export { describeAnswer } from "./client-decisions.js";
